package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math/big"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// ---------- RFC 9457 Problem Details ----------

type ProblemDetails struct {
	Type      string `json:"type"`
	Title     string `json:"title"`
	Status    int    `json:"status"`
	Detail    string `json:"detail"`
	Code      string `json:"code"`
	RequestID string `json:"request_id,omitempty"`
}

func requestIDFromContext(ctx context.Context) string {
	if ctx == nil {
		return ""
	}
	if v, ok := ctx.Value(requestIDContextKey).(string); ok {
		return v
	}
	return ""
}

func writeProblem(w http.ResponseWriter, r *http.Request, status int, code, detail string) {
	if code == "" {
		code = strings.ToLower(strings.ReplaceAll(http.StatusText(status), " ", "_"))
	}
	title := http.StatusText(status)
	if title == "" {
		title = "Error"
	}
	prob := ProblemDetails{
		Type:      "about:blank",
		Title:     title,
		Status:    status,
		Detail:    detail,
		Code:      code,
		RequestID: requestIDFromContext(r.Context()),
	}
	w.Header().Set("Content-Type", "application/problem+json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(prob); err != nil {
		slog.Error("failed to encode problem details", "err", err)
	}
}

// ---------- URL Validation (SSRF guard for configured upstream endpoints) ----------

func validateUpstreamURL(raw, name string) error {
	u, err := url.Parse(strings.TrimSpace(raw))
	if err != nil {
		return fmt.Errorf("%s is not a valid URL: %w", name, err)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return fmt.Errorf("%s scheme must be http or https, got %q", name, u.Scheme)
	}
	if u.Host == "" {
		return fmt.Errorf("%s must include a host", name)
	}
	if u.User != nil {
		return fmt.Errorf("%s must not embed credentials in URL", name)
	}
	return nil
}

// ---------- Circuit Breaker + Bulkhead ----------

var errCircuitOpen = errors.New("upstream circuit breaker is open")
var errBulkheadFull = errors.New("upstream concurrency limit reached")

type cbState int

const (
	cbClosed cbState = iota
	cbOpen
	cbHalfOpen
)

type CircuitBreaker struct {
	name             string
	mu               sync.Mutex
	state            cbState
	failures         int
	failureThreshold int
	resetTimeout     time.Duration
	openUntil        time.Time
	sem              chan struct{}
}

func NewCircuitBreaker(name string, failureThreshold int, resetTimeout time.Duration, maxConcurrent int) *CircuitBreaker {
	if failureThreshold <= 0 {
		failureThreshold = 5
	}
	if resetTimeout <= 0 {
		resetTimeout = 20 * time.Second
	}
	if maxConcurrent <= 0 {
		maxConcurrent = 16
	}
	return &CircuitBreaker{
		name:             name,
		state:            cbClosed,
		failureThreshold: failureThreshold,
		resetTimeout:     resetTimeout,
		sem:              make(chan struct{}, maxConcurrent),
	}
}

func (cb *CircuitBreaker) State() string {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	switch cb.state {
	case cbOpen:
		return "open"
	case cbHalfOpen:
		return "half_open"
	default:
		return "closed"
	}
}

func (cb *CircuitBreaker) allow() error {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	if cb.state == cbOpen {
		if time.Now().After(cb.openUntil) {
			cb.state = cbHalfOpen
			return nil
		}
		return errCircuitOpen
	}
	return nil
}

func (cb *CircuitBreaker) recordSuccess() {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	cb.failures = 0
	if cb.state != cbClosed {
		slog.Info("circuit breaker closed", "breaker", cb.name)
	}
	cb.state = cbClosed
}

func (cb *CircuitBreaker) recordFailure() {
	cb.mu.Lock()
	defer cb.mu.Unlock()
	cb.failures++
	if cb.state == cbHalfOpen || cb.failures >= cb.failureThreshold {
		cb.state = cbOpen
		cb.openUntil = time.Now().Add(cb.resetTimeout)
		slog.Warn("circuit breaker opened", "breaker", cb.name, "failures", cb.failures, "open_until", cb.openUntil)
	}
}

// Execute guards fn with both the circuit breaker and bounded concurrency bulkhead.
func (cb *CircuitBreaker) Execute(ctx context.Context, fn func(context.Context) error) error {
	if err := cb.allow(); err != nil {
		return err
	}
	select {
	case cb.sem <- struct{}{}:
		defer func() { <-cb.sem }()
	case <-ctx.Done():
		return ctx.Err()
	default:
		return errBulkheadFull
	}

	err := fn(ctx)
	if err != nil {
		// Context cancellation by the caller is not an upstream health failure.
		if !errors.Is(err, context.Canceled) {
			cb.recordFailure()
		}
		return err
	}
	cb.recordSuccess()
	return nil
}

// ---------- Exponential Backoff with Jitter ----------

func jitterDuration(base time.Duration, attempt int) time.Duration {
	if attempt < 0 {
		attempt = 0
	}
	backoff := base << uint(attempt)
	if backoff > 5*time.Second {
		backoff = 5 * time.Second
	}
	maxJitter := int64(backoff / 2)
	if maxJitter <= 0 {
		return backoff
	}
	n, err := rand.Int(rand.Reader, big.NewInt(maxJitter))
	if err != nil {
		return backoff
	}
	return backoff + time.Duration(n.Int64())
}

func isTransientStatus(code int) bool {
	return code == http.StatusBadGateway || code == http.StatusServiceUnavailable || code == http.StatusGatewayTimeout || code == http.StatusTooManyRequests
}

func sleepWithContext(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}
