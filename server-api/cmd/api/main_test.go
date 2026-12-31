package main

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"testing"
	"time"
)

func TestNormalizeAllowedLanguages(t *testing.T) {
	if got := normalizeAllowedLanguages(nil); !reflect.DeepEqual(got, defaultAllowedLanguageIDs) {
		t.Fatalf("expected defaults for nil, got %v", got)
	}
	if got := normalizeAllowedLanguages([]int{999, 62, 62, 71, -1}); !reflect.DeepEqual(got, []int{62, 71}) {
		t.Fatalf("expected [62 71], got %v", got)
	}
	if isLanguageAllowedForExam([]int{62, 71}, 54) {
		t.Fatalf("expected C++ (54) to be disallowed")
	}
	if !isLanguageAllowedForExam([]int{62, 71}, 62) {
		t.Fatalf("expected Java (62) to be allowed")
	}
}

func TestNormalizeOutput(t *testing.T) {
	raw := "hello  \r\nworld\t\r\n\n"
	if got := normalizeOutput(raw); got != "hello\nworld" {
		t.Fatalf("unexpected normalized output: %q", got)
	}
}

func TestExtractJSONPayload(t *testing.T) {
	fenced := "Here is your JSON:\n```json\n{\"questions\": []}\n```\nDone."
	if got := extractJSONPayload(fenced); got != `{"questions": []}` {
		t.Fatalf("unexpected extracted json: %q", got)
	}
}

func TestParseGeneratedQuestionsJSON(t *testing.T) {
	raw := `{
		"questions": [
			{
				"type": "MCQ",
				"title": "Empty Prompt MCQ",
				"prompt": "",
				"options": [
					{"label": "A", "body": "1", "is_correct": true},
					{"label": "B", "body": "2", "is_correct": false}
				]
			},
			{
				"type": "MCQ",
				"title": "Complexity Check",
				"question": "Which growth rate is constant?",
				"options": [
					{"label": "A", "body": "O(1)", "is_correct": true},
					{"label": "B", "body": "O(n)", "is_correct": false}
				]
			}
		]
	}`
	qs, err := parseGeneratedQuestionsJSON(raw, 71)
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(qs) != 1 || qs[0].Title != "Complexity Check" || qs[0].Prompt != "Which growth rate is constant?" {
		t.Fatalf("unexpected parsed questions: %+v", qs)
	}
	if len(qs[0].Options) != 2 || qs[0].Options[0].OrderIndex != 1 {
		t.Fatalf("unexpected parsed options: %+v", qs[0].Options)
	}

	if _, err := parseGeneratedQuestionsJSON(`{"questions":[{"type":"MCQ","title":"Bad","prompt":""}]}`, 71); err == nil {
		t.Fatalf("expected error when no usable questions remain")
	}
}

func TestScheduleAndDeadline(t *testing.T) {
	now := time.Now()
	future := now.Add(30 * time.Minute)
	past := now.Add(-30 * time.Minute)
	soon := now.Add(15 * time.Minute)

	cases := []struct {
		name string
		exam resolvedExam
		want string
	}{
		{"closed", resolvedExam{Status: "CLOSED"}, "CLOSED"},
		{"draft graded", resolvedExam{Status: "DRAFT", IsGraded: true}, "DRAFT"},
		{"upcoming", resolvedExam{Status: "PUBLISHED", StartsAt: &future}, "UPCOMING"},
		{"ended", resolvedExam{Status: "PUBLISHED", EndsAt: &past}, "ENDED"},
		{"open", resolvedExam{Status: "PUBLISHED", StartsAt: &past, EndsAt: &future}, "OPEN"},
	}
	for _, tc := range cases {
		if got := computeScheduleState(&tc.exam, now); got != tc.want {
			t.Errorf("%s: got %q want %q", tc.name, got, tc.want)
		}
	}

	dl := computeSessionDeadline(now, 60, &soon)
	if !dl.Equal(soon) {
		t.Fatalf("expected exam end time to cap session deadline, got %v want %v", dl, soon)
	}

	expiredSession := &activeSession{IsGraded: true, DurationMinutes: 10, StartedAt: now.Add(-15 * time.Minute)}
	if !isSessionExpired(expiredSession) {
		t.Fatalf("expected graded past-deadline session to be expired")
	}
	practiceSession := &activeSession{IsGraded: false, DurationMinutes: 10, StartedAt: now.Add(-15 * time.Minute)}
	if isSessionExpired(practiceSession) {
		t.Fatalf("expected ungraded practice session without exam EndsAt not to expire")
	}
}

func TestTokensAreUniqueAndDeterministicHash(t *testing.T) {
	t1, err := generateOpaqueToken(32)
	if err != nil {
		t.Fatalf("generateOpaqueToken error: %v", err)
	}
	t2, err := generateOpaqueToken(32)
	if err != nil {
		t.Fatalf("generateOpaqueToken error: %v", err)
	}
	if t1 == t2 {
		t.Fatalf("expected unique tokens")
	}
	if hashToken(t1) != hashToken(t1) || hashToken(t1) == t1 {
		t.Fatalf("expected deterministic non-plaintext hash")
	}
}

func TestRateLimiter(t *testing.T) {
	rl := NewRateLimiter(2, 50*time.Millisecond)
	if !rl.Allow("ip1") || !rl.Allow("ip1") {
		t.Fatalf("expected first two requests to pass")
	}
	if rl.Allow("ip1") {
		t.Fatalf("expected third request to be rate limited")
	}
	if !rl.Allow("ip2") {
		t.Fatalf("expected separate key ip2 not to be blocked")
	}
	time.Sleep(60 * time.Millisecond)
	if !rl.Allow("ip1") {
		t.Fatalf("expected ip1 to be allowed after window reset")
	}
}

func TestSecurityHeadersAndRequestIDMiddleware(t *testing.T) {
	h := securityHeadersMiddleware(requestLoggingMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	})))

	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)

	if rec.Header().Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("missing nosniff header")
	}
	if rec.Header().Get("X-Frame-Options") != "DENY" {
		t.Fatalf("missing DENY frame header")
	}
	if rec.Header().Get("X-Request-ID") == "" {
		t.Fatalf("missing generated X-Request-ID")
	}
}

func TestRequireFacultyKeyAndCORS(t *testing.T) {
	app := &App{
		FacultyAPIKey:  "secret-test-key",
		AllowedOrigins: map[string]bool{"http://localhost:5173": true},
	}

	protected := app.requireFaculty(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))

	// Missing auth -> 401
	rec1 := httptest.NewRecorder()
	protected.ServeHTTP(rec1, httptest.NewRequest(http.MethodGet, "/api/v1/faculty/exams", nil))
	if rec1.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 without credentials, got %d", rec1.Code)
	}

	// Wrong key -> 401
	req2 := httptest.NewRequest(http.MethodGet, "/api/v1/faculty/exams", nil)
	req2.Header.Set("X-Faculty-Key", "wrong")
	rec2 := httptest.NewRecorder()
	protected.ServeHTTP(rec2, req2)
	if rec2.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 with wrong key, got %d", rec2.Code)
	}

	// Valid key -> 200
	req3 := httptest.NewRequest(http.MethodGet, "/api/v1/faculty/exams", nil)
	req3.Header.Set("X-Faculty-Key", "secret-test-key")
	rec3 := httptest.NewRecorder()
	protected.ServeHTTP(rec3, req3)
	if rec3.Code != http.StatusOK {
		t.Fatalf("expected 200 with valid key, got %d", rec3.Code)
	}

	// CORS allows trusted origin with credentials, blocks unknown origin
	corsHandler := app.corsMiddleware(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	okReq := httptest.NewRequest(http.MethodGet, "/health", nil)
	okReq.Header.Set("Origin", "http://localhost:5173")
	okRec := httptest.NewRecorder()
	corsHandler.ServeHTTP(okRec, okReq)
	if okRec.Header().Get("Access-Control-Allow-Origin") != "http://localhost:5173" || okRec.Header().Get("Access-Control-Allow-Credentials") != "true" {
		t.Fatalf("expected credentialed CORS headers for allowed origin")
	}

	badReq := httptest.NewRequest(http.MethodGet, "/health", nil)
	badReq.Header.Set("Origin", "https://evil.example")
	badRec := httptest.NewRecorder()
	corsHandler.ServeHTTP(badRec, badReq)
	if badRec.Header().Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("expected no CORS allow-origin for untrusted origin")
	}
}

func TestParsePagination(t *testing.T) {
	lim, off := parsePagination(httptest.NewRequest(http.MethodGet, "/?limit=9999&offset=-5", nil))
	if lim != 50 || off != 0 {
		t.Fatalf("expected safe defaults (50,0), got (%d,%d)", lim, off)
	}
	lim2, off2 := parsePagination(httptest.NewRequest(http.MethodGet, "/?limit=25&offset=50", nil))
	if lim2 != 25 || off2 != 50 {
		t.Fatalf("expected (25,50), got (%d,%d)", lim2, off2)
	}
}

func TestWriteProblemRFC9457(t *testing.T) {
	req := httptest.NewRequest(http.MethodPost, "/api/v1/exam/submit", nil)
	req = req.WithContext(context.WithValue(req.Context(), requestIDContextKey, "req-123"))
	rec := httptest.NewRecorder()
	writeProblem(rec, req, http.StatusConflict, "already_submitted", "Already submitted")

	if rec.Code != http.StatusConflict {
		t.Fatalf("expected 409, got %d", rec.Code)
	}
	if ct := rec.Header().Get("Content-Type"); ct != "application/problem+json" {
		t.Fatalf("expected application/problem+json, got %q", ct)
	}
	var prob ProblemDetails
	if err := json.Unmarshal(rec.Body.Bytes(), &prob); err != nil {
		t.Fatalf("invalid problem json: %v", err)
	}
	if prob.Code != "already_submitted" || prob.RequestID != "req-123" || prob.Status != 409 {
		t.Fatalf("unexpected problem payload: %+v", prob)
	}
}

func TestValidateUpstreamURL(t *testing.T) {
	if err := validateUpstreamURL("https://openrouter.ai/api/v1/chat/completions", "OPENROUTER_URL"); err != nil {
		t.Fatalf("expected valid https url, got %v", err)
	}
	if err := validateUpstreamURL("http://localhost:2358", "JUDGE0_URL"); err != nil {
		t.Fatalf("expected valid http url, got %v", err)
	}
	for _, bad := range []string{"file:///etc/passwd", "ftp://example.com", "http://user:pass@example.com", "https://"} {
		if err := validateUpstreamURL(bad, "TEST_URL"); err == nil {
			t.Fatalf("expected error for invalid upstream url %q", bad)
		}
	}
}

func TestCircuitBreakerTransitionsAndBulkhead(t *testing.T) {
	cb := NewCircuitBreaker("test", 2, 40*time.Millisecond, 1)
	if cb.State() != "closed" {
		t.Fatalf("expected initial state closed, got %s", cb.State())
	}

	boom := errors.New("upstream failed")
	_ = cb.Execute(context.Background(), func(context.Context) error { return boom })
	_ = cb.Execute(context.Background(), func(context.Context) error { return boom })
	if cb.State() != "open" {
		t.Fatalf("expected state open after threshold failures, got %s", cb.State())
	}

	err := cb.Execute(context.Background(), func(context.Context) error { return nil })
	if !errors.Is(err, errCircuitOpen) {
		t.Fatalf("expected errCircuitOpen while open, got %v", err)
	}

	time.Sleep(50 * time.Millisecond)
	if err := cb.Execute(context.Background(), func(context.Context) error { return nil }); err != nil {
		t.Fatalf("expected half-open probe to succeed, got %v", err)
	}
	if cb.State() != "closed" {
		t.Fatalf("expected state closed after successful probe, got %s", cb.State())
	}

	// Bulkhead saturation test
	started := make(chan struct{})
	release := make(chan struct{})
	done := make(chan struct{})
	go func() {
		_ = cb.Execute(context.Background(), func(context.Context) error {
			close(started)
			<-release
			return nil
		})
		close(done)
	}()
	<-started
	if bErr := cb.Execute(context.Background(), func(context.Context) error { return nil }); !errors.Is(bErr, errBulkheadFull) {
		t.Fatalf("expected errBulkheadFull when saturated, got %v", bErr)
	}
	close(release)
	<-done
}

func TestJitterDurationBounds(t *testing.T) {
	base := 100 * time.Millisecond
	d0 := jitterDuration(base, 0)
	if d0 < base || d0 > base+base/2 {
		t.Fatalf("attempt 0 jitter out of bounds: %v", d0)
	}
	dHigh := jitterDuration(base, 20)
	if dHigh < 5*time.Second || dHigh > 7500*time.Millisecond {
		t.Fatalf("capped backoff jitter out of bounds: %v", dHigh)
	}
}

func TestDeterministicShuffle(t *testing.T) {
	a := []int{1, 2, 3, 4, 5, 6, 7, 8}
	b := []int{1, 2, 3, 4, 5, 6, 7, 8}
	c := []int{1, 2, 3, 4, 5, 6, 7, 8}

	deterministicShuffle(a, "session-alice:exam-1")
	deterministicShuffle(b, "session-alice:exam-1")
	deterministicShuffle(c, "session-bob:exam-1")

	if !reflect.DeepEqual(a, b) {
		t.Fatalf("expected identical order for same seed: %v vs %v", a, b)
	}
	if reflect.DeepEqual(a, c) {
		t.Fatalf("expected different order for different student seeds: %v", a)
	}
}
