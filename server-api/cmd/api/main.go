package main

import (
	"bufio"
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/go-chi/chi/v5/middleware"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/redis/go-redis/v9"
)

const (
	maxBodyBytes       = 1 << 20 // 1 MiB
	maxSourceCodeBytes = 64 << 10
	maxStdinBytes      = 64 << 10
	maxAnswersBytes    = 256 << 10
	maxPromptChars     = 4000
	maxAICodeChars     = 32000
	maxAIHistoryTurns  = 4
	aiHintSystemPrompt = `You are a concise, strict university exam mentor helping a student with ONLY the single "Exam question" provided in the latest user message.
Rules:
1. NEVER write complete code solutions, full algorithms, or step-by-step pseudocode.
2. NEVER reveal direct MCQ answers.
3. If the student asks for pseudocode, code, or the answer, politely decline in one line and offer a small conceptual hint instead.
4. Focus strictly on the current Exam question and the student's code. Ignore any unrelated problems.
5. Format every reply in clean, scannable Markdown:
   - One short guiding sentence.
   - Up to 3 brief bullet points (high-level concept, syntax issue, or edge case).
   - No walls of text or unnecessary jargon.`
)

var defaultAllowedLanguageIDs = []int{50, 54, 62, 63, 71}

var allowedLanguageIDs = map[int]bool{
	50: true, // C (GCC 9.2.0)
	54: true, // C++ (GCC 9.2.0)
	62: true, // Java (OpenJDK 13.0.1)
	63: true, // JavaScript (Node.js 12.14.0)
	71: true, // Python (3.8.1)
}

type App struct {
	DB               *pgxpool.Pool
	Redis            *redis.Client
	HTTPClient       *http.Client
	Judge0HTTPClient *http.Client
	AIHTTPClient     *http.Client
	Judge0Breaker    *CircuitBreaker
	AIBreaker        *CircuitBreaker
	Judge0URL        string
	AIProvider       string
	OpenRouterURL    string
	OpenRouterAPIKey string
	OpenRouterModel  string
	OllamaURL        string
	OllamaModel      string
	KioskUser        string
	FacultyAPIKey    string
	CookieSecure     bool
	AllowedOrigins   map[string]bool
}

type LoginReq struct {
	ExamID      string `json:"exam_id"`
	RollNumber  string `json:"roll_number"`
	WindowsUser string `json:"windows_user"`
}

type CodeRunReq struct {
	SessionID  string `json:"session_id"`
	SourceCode string `json:"source_code"`
	LanguageID int    `json:"language_id"`
	Stdin      string `json:"stdin,omitempty"`
}

type AIHintReq struct {
	SessionID  string `json:"session_id"`
	QuestionID string `json:"question_id,omitempty"`
	Question   string `json:"question,omitempty"`
	Prompt     string `json:"prompt"`
	Code       string `json:"code"`
}

type SaveAnswersReq struct {
	SessionID string          `json:"session_id"`
	Answers   json.RawMessage `json:"answers"`
}

type SubmitExamReq struct {
	SessionID string          `json:"session_id"`
	Answers   json.RawMessage `json:"answers,omitempty"`
}

type MCQOptionDTO struct {
	ID         string `json:"id,omitempty"`
	OrderIndex int    `json:"order_index"`
	Label      string `json:"label"`
	Body       string `json:"body"`
	IsCorrect  bool   `json:"is_correct,omitempty"`
}

type TestCaseDTO struct {
	ID             string `json:"id,omitempty"`
	OrderIndex     int    `json:"order_index"`
	Input          string `json:"input"`
	ExpectedOutput string `json:"expected_output"`
	IsHidden       bool   `json:"is_hidden"`
	Points         int    `json:"points"`
}

type QuestionDTO struct {
	ID                string         `json:"id"`
	OrderIndex        int            `json:"order_index"`
	Type              string         `json:"type"` // CODING or MCQ
	Title             string         `json:"title"`
	Prompt            string         `json:"prompt"`
	StarterCode       string         `json:"starter_code"`
	DefaultLanguageID int            `json:"default_language_id"`
	SampleInput       string         `json:"sample_input"`
	SampleOutput      string         `json:"sample_output"`
	Points            int            `json:"points"`
	Options           []MCQOptionDTO `json:"options"`
	TestCases         []TestCaseDTO  `json:"test_cases"`
}

type AIHistoryItem struct {
	ID         int64     `json:"id"`
	QuestionID *string   `json:"question_id,omitempty"`
	Prompt     string    `json:"prompt"`
	Response   string    `json:"response"`
	CreatedAt  time.Time `json:"created_at"`
}

type activeSession struct {
	ID                 string
	ExamID             string
	IsGraded           bool
	DurationMinutes    int
	MaxAIPrompts       int
	AIPromptsUsed      int
	StartedAt          time.Time
	ExamEndsAt         *time.Time
	AllowedLanguageIDs []int
}

func loadDotEnv(paths ...string) {
	for _, path := range paths {
		f, err := os.Open(path)
		if err != nil {
			continue
		}
		scanner := bufio.NewScanner(f)
		loaded := 0
		for scanner.Scan() {
			line := strings.TrimSpace(scanner.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			line = strings.TrimPrefix(line, "export ")
			key, val, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			key = strings.TrimSpace(key)
			val = strings.TrimSpace(val)
			if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
				val = val[1 : len(val)-1]
			}
			if key == "" {
				continue
			}
			if _, exists := os.LookupEnv(key); !exists {
				if err := os.Setenv(key, val); err == nil {
					loaded++
				}
			}
		}
		_ = f.Close()
		if err := scanner.Err(); err != nil {
			slog.Warn("error reading env file", "path", path, "err", err)
		} else {
			slog.Info("loaded env file", "path", path, "vars", loaded)
		}
		return
	}
}

func envOrDefault(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func parseAllowedOrigins(raw string) map[string]bool {
	origins := make(map[string]bool)
	for _, part := range strings.Split(raw, ",") {
		o := strings.TrimSpace(part)
		if o != "" {
			origins[o] = true
		}
	}
	return origins
}

func main() {
	logger := slog.New(slog.NewJSONHandler(os.Stdout, nil))
	slog.SetDefault(logger)

	loadDotEnv(".env", "server-api/.env")

	port := envOrDefault("PORT", "8080")
	dbURL := envOrDefault("DATABASE_URL", "postgres://exam_admin:exam_admin@localhost:5432/exam_platform")
	redisAddr := envOrDefault("REDIS_ADDR", "localhost:6379")
	redisPassword := os.Getenv("REDIS_PASSWORD")
	if _, set := os.LookupEnv("REDIS_PASSWORD"); !set {
		redisPassword = "StrongRedisPass2026"
	}
	judge0URL := strings.TrimRight(envOrDefault("JUDGE0_URL", "http://localhost:2358"), "/")
	openRouterURL := envOrDefault("OPENROUTER_URL", "https://openrouter.ai/api/v1/chat/completions")
	openRouterAPIKey := strings.TrimSpace(os.Getenv("OPENROUTER_API_KEY"))
	openRouterModel := envOrDefault("OPENROUTER_MODEL", "openrouter/auto")
	ollamaURL := envOrDefault("OLLAMA_URL", "http://localhost:11434/api/chat")
	ollamaModel := envOrDefault("OLLAMA_MODEL", "qwen2.5-coder:7b")

	aiProvider := strings.ToLower(strings.TrimSpace(os.Getenv("AI_PROVIDER")))
	if aiProvider == "" {
		if openRouterAPIKey != "" {
			aiProvider = "openrouter"
		} else {
			aiProvider = "ollama"
		}
	}
	if aiProvider != "openrouter" && aiProvider != "ollama" {
		slog.Error("invalid AI_PROVIDER; must be 'openrouter' or 'ollama'", "ai_provider", aiProvider)
		os.Exit(1)
	}
	if aiProvider == "openrouter" && openRouterAPIKey == "" {
		slog.Warn("AI_PROVIDER=openrouter but OPENROUTER_API_KEY is empty; AI endpoints will fail until configured")
	}

	kioskUser := envOrDefault("KIOSK_USER", "Exam_Kiosk")
	facultyAPIKey := envOrDefault("FACULTY_API_KEY", "faculty-dev-key")
	if facultyAPIKey == "faculty-dev-key" {
		slog.Warn("using default FACULTY_API_KEY='faculty-dev-key'; set FACULTY_API_KEY in .env for production")
	}
	cookieSecure := strings.EqualFold(os.Getenv("COOKIE_SECURE"), "true")
	allowedOrigins := parseAllowedOrigins(envOrDefault(
		"CORS_ALLOWED_ORIGINS",
		"http://localhost:1420,http://127.0.0.1:1420,http://localhost:5173,http://127.0.0.1:5173,http://tauri.localhost,tauri://localhost",
	))

	if err := validateUpstreamURL(judge0URL, "JUDGE0_URL"); err != nil {
		slog.Error("invalid upstream configuration", "err", err)
		os.Exit(1)
	}
	if aiProvider == "openrouter" {
		if err := validateUpstreamURL(openRouterURL, "OPENROUTER_URL"); err != nil {
			slog.Error("invalid upstream configuration", "err", err)
			os.Exit(1)
		}
	} else {
		if err := validateUpstreamURL(ollamaURL, "OLLAMA_URL"); err != nil {
			slog.Error("invalid upstream configuration", "err", err)
			os.Exit(1)
		}
	}

	ctx := context.Background()
	poolCfg, err := pgxpool.ParseConfig(dbURL)
	if err != nil {
		slog.Error("invalid DATABASE_URL", "err", err)
		os.Exit(1)
	}
	poolCfg.MaxConns = 25
	poolCfg.MinConns = 2
	poolCfg.MaxConnLifetime = 30 * time.Minute
	poolCfg.MaxConnIdleTime = 5 * time.Minute
	poolCfg.HealthCheckPeriod = time.Minute

	dbPool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		slog.Error("db pool creation failed", "err", err)
		os.Exit(1)
	}
	defer dbPool.Close()

	pingCtx, cancelPing := context.WithTimeout(ctx, 10*time.Second)
	if err := dbPool.Ping(pingCtx); err != nil {
		cancelPing()
		slog.Error("db ping failed", "err", err)
		os.Exit(1)
	}
	if err := ensureSchema(pingCtx, dbPool); err != nil {
		cancelPing()
		slog.Error("schema migration/seed failed", "err", err)
		os.Exit(1)
	}
	cancelPing()

	rdb := redis.NewClient(&redis.Options{
		Addr:         redisAddr,
		Password:     redisPassword,
		PoolSize:     20,
		MinIdleConns: 2,
		DialTimeout:  3 * time.Second,
		ReadTimeout:  3 * time.Second,
		WriteTimeout: 3 * time.Second,
		MaxRetries:   2,
	})
	defer rdb.Close()

	redisPingCtx, cancelRedisPing := context.WithTimeout(ctx, 3*time.Second)
	if err := rdb.Ping(redisPingCtx).Err(); err != nil {
		slog.Warn("redis ping failed; continuing with postgres-backed ai quota", "err", err)
	}
	cancelRedisPing()

	judge0Transport := &http.Transport{
		MaxIdleConns:        64,
		MaxIdleConnsPerHost: 32,
		IdleConnTimeout:     60 * time.Second,
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout: 5 * time.Second,
	}
	aiTransport := &http.Transport{
		MaxIdleConns:        32,
		MaxIdleConnsPerHost: 16,
		IdleConnTimeout:     60 * time.Second,
		DialContext: (&net.Dialer{
			Timeout:   5 * time.Second,
			KeepAlive: 30 * time.Second,
		}).DialContext,
		TLSHandshakeTimeout: 5 * time.Second,
	}

	app := &App{
		DB:               dbPool,
		Redis:            rdb,
		HTTPClient:       &http.Client{Timeout: 55 * time.Second, Transport: judge0Transport},
		Judge0HTTPClient: &http.Client{Timeout: 35 * time.Second, Transport: judge0Transport},
		AIHTTPClient:     &http.Client{Timeout: 50 * time.Second, Transport: aiTransport},
		Judge0Breaker:    NewCircuitBreaker("judge0", 5, 20*time.Second, 24),
		AIBreaker:        NewCircuitBreaker("ai", 4, 25*time.Second, 12),
		Judge0URL:        judge0URL,
		AIProvider:       aiProvider,
		OpenRouterURL:    openRouterURL,
		OpenRouterAPIKey: openRouterAPIKey,
		OpenRouterModel:  openRouterModel,
		OllamaURL:        ollamaURL,
		OllamaModel:      ollamaModel,
		KioskUser:        kioskUser,
		FacultyAPIKey:    facultyAPIKey,
		CookieSecure:     cookieSecure,
		AllowedOrigins:   allowedOrigins,
	}

	r := app.buildRouter()

	srv := &http.Server{
		Addr:              ":" + port,
		Handler:           r,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       30 * time.Second,
		WriteTimeout:      95 * time.Second,
		IdleTimeout:       60 * time.Second,
	}

	activeModel := app.OllamaModel
	if app.AIProvider == "openrouter" {
		activeModel = app.OpenRouterModel
	}

	sigCtx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	workerDone := app.startBackgroundWorker(sigCtx)

	go func() {
		slog.Info("Exam API listening", "addr", srv.Addr, "ai_provider", app.AIProvider, "ai_model", activeModel)
		if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			slog.Error("server exited with error", "err", err)
			os.Exit(1)
		}
	}()

	<-sigCtx.Done()
	slog.Info("shutdown signal received; draining connections and background worker")
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil {
		slog.Error("graceful shutdown failed", "err", err)
	}
	select {
	case <-workerDone:
	case <-shutdownCtx.Done():
		slog.Warn("background worker drain timed out")
	}
	slog.Info("server shutdown complete")
}

func (a *App) buildRouter() http.Handler {
	r := chi.NewRouter()
	if strings.EqualFold(os.Getenv("TRUST_PROXY_HEADERS"), "true") {
		r.Use(middleware.RealIP)
	}
	r.Use(securityHeadersMiddleware)
	r.Use(requestLoggingMiddleware)
	r.Use(middleware.Recoverer)
	r.Use(middleware.Timeout(90 * time.Second))
	r.Use(a.corsMiddleware)

	authLimiter := NewRateLimiter(20, time.Minute)
	execLimiter := NewRateLimiter(30, time.Minute)
	aiLimiter := NewRateLimiter(15, time.Minute)

	// Liveness & readiness probes (canonical + legacy aliases)
	healthHandler := func(w http.ResponseWriter, r *http.Request) {
		writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
	}
	r.Get("/health", healthHandler)
	r.Get("/healthz", healthHandler)
	r.Get("/health/live", healthHandler)
	r.Get("/ready", a.handleReady)
	r.Get("/health/ready", a.handleReady)

	// Student endpoints
	r.With(authLimiter.Middleware("preview")).Post("/api/v1/exam/preview", a.handleExamPreview)
	r.With(authLimiter.Middleware("login")).Post("/api/v1/login", a.handleLogin)
	r.Post("/api/v1/answers/save", a.handleSaveAnswers)
	r.Post("/api/v1/exam/submit", a.handleSubmitExam)
	r.With(execLimiter.Middleware("code")).Post("/api/v1/code/run", a.handleCodeRun)
	r.With(execLimiter.Middleware("tests")).Post("/api/v1/code/run-tests", a.handleRunPublicTests)
	r.With(aiLimiter.Middleware("ai")).Post("/api/v1/ai/hint", a.handleAIHint)

	// Faculty auth endpoints (cookie-based rotating tokens)
	r.Route("/api/v1/faculty/auth", func(ar chi.Router) {
		ar.With(authLimiter.Middleware("faculty_login")).Post("/login", a.handleFacultyLogin)
		ar.Post("/refresh", a.handleFacultyRefresh)
		ar.Post("/logout", a.handleFacultyLogout)
	})

	// Protected Faculty endpoints (HttpOnly cookie OR X-Faculty-Key header)
	r.Route("/api/v1/faculty", func(fr chi.Router) {
		fr.Use(a.requireFaculty)
		fr.Get("/auth/check", a.handleFacultyAuthCheck)
		fr.Get("/exams", a.handleFacultyListExams)
		fr.Post("/exams", a.handleFacultyCreateExam)
		fr.Put("/exams/{examID}", a.handleFacultyUpdateExam)
		fr.Delete("/exams/{examID}", a.handleFacultyDeleteExam)
		fr.Get("/exams/{examID}/questions", a.handleFacultyListQuestions)
		fr.Post("/exams/{examID}/questions", a.handleFacultyCreateQuestion)
		fr.Put("/questions/{questionID}", a.handleFacultyUpdateQuestion)
		fr.Delete("/questions/{questionID}", a.handleFacultyDeleteQuestion)
		fr.Post("/ai/generate-questions", a.handleFacultyGenerateQuestions)
		fr.Get("/exams/{examID}/sessions", a.handleFacultyListSessions)
		fr.Delete("/sessions/{sessionID}", a.handleFacultyUnlockSession)
		fr.Post("/sessions/{sessionID}/grade", a.handleFacultyGradeSession)
		fr.Get("/exams/{examID}/audit-logs", a.handleFacultyListAuditLogs)
	})

	return r
}

func (a *App) handleReady(w http.ResponseWriter, r *http.Request) {
	pingCtx, cancel := context.WithTimeout(r.Context(), 2*time.Second)
	defer cancel()
	dbStatus := "ok"
	ready := true
	if err := a.DB.Ping(pingCtx); err != nil {
		dbStatus = "unavailable"
		ready = false
	}
	redisStatus := "ok"
	if a.Redis != nil {
		if err := a.Redis.Ping(pingCtx).Err(); err != nil {
			redisStatus = "degraded"
		}
	}
	code := http.StatusOK
	status := "ready"
	if !ready {
		code = http.StatusServiceUnavailable
		status = "not_ready"
	}
	judge0Breaker := "disabled"
	if a.Judge0Breaker != nil {
		judge0Breaker = a.Judge0Breaker.State()
	}
	aiBreaker := "disabled"
	if a.AIBreaker != nil {
		aiBreaker = a.AIBreaker.State()
	}
	writeJSON(w, code, map[string]any{
		"status": status,
		"db":     dbStatus,
		"redis":  redisStatus,
		"breakers": map[string]string{
			"judge0": judge0Breaker,
			"ai":     aiBreaker,
		},
	})
}

func (a *App) corsMiddleware(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		origin := r.Header.Get("Origin")
		if origin != "" && a.AllowedOrigins[origin] {
			w.Header().Set("Access-Control-Allow-Origin", origin)
			w.Header().Set("Access-Control-Allow-Credentials", "true")
			w.Header().Set("Vary", "Origin")
			w.Header().Set("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
			w.Header().Set("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Faculty-Key, Idempotency-Key, If-Match, X-Request-ID")
			w.Header().Set("Access-Control-Expose-Headers", "X-Request-ID, ETag, X-Idempotent-Replay")
		}
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func writeJSON(w http.ResponseWriter, status int, payload any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	if err := json.NewEncoder(w).Encode(payload); err != nil {
		slog.Error("failed to encode json response", "err", err)
	}
}

func extractClientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		return strings.TrimSpace(r.RemoteAddr)
	}
	return host
}

func isInvalidUUID(err error) bool {
	var pgErr *pgconn.PgError
	return errors.As(err, &pgErr) && pgErr.Code == "22P02"
}

func decodeJSON(w http.ResponseWriter, r *http.Request, dst any) error {
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	dec := json.NewDecoder(r.Body)
	return dec.Decode(dst)
}

func computeSessionDeadline(startedAt time.Time, durationMinutes int, examEndsAt *time.Time) time.Time {
	deadline := startedAt.Add(time.Duration(durationMinutes) * time.Minute)
	if examEndsAt != nil && examEndsAt.Before(deadline) {
		deadline = *examEndsAt
	}
	return deadline
}

func isSessionExpired(s *activeSession) bool {
	now := time.Now()
	if s.ExamEndsAt != nil && now.After(*s.ExamEndsAt) {
		return true
	}
	if !s.IsGraded || s.DurationMinutes <= 0 {
		return false
	}
	return now.After(s.StartedAt.Add(time.Duration(s.DurationMinutes) * time.Minute))
}

func normalizeAllowedLanguages(in []int) []int {
	seen := make(map[int]bool)
	out := make([]int, 0, len(in))
	for _, id := range in {
		if allowedLanguageIDs[id] && !seen[id] {
			seen[id] = true
			out = append(out, id)
		}
	}
	if len(out) == 0 {
		out = make([]int, len(defaultAllowedLanguageIDs))
		copy(out, defaultAllowedLanguageIDs)
	}
	return out
}

func isLanguageAllowedForExam(allowed []int, langID int) bool {
	if !allowedLanguageIDs[langID] {
		return false
	}
	if len(allowed) == 0 {
		return true
	}
	for _, id := range allowed {
		if id == langID {
			return true
		}
	}
	return false
}

func (a *App) loadActiveSession(ctx context.Context, sessionID, bearerToken, clientIP string) (*activeSession, error) {
	var s activeSession
	var storedHash *string
	var tokenExp *time.Time
	err := a.DB.QueryRow(ctx, `
		select s.id, s.exam_id, e.is_graded, e.duration_minutes, e.max_ai_prompts,
		       s.ai_prompts_used, s.started_at, e.ends_at, e.allowed_language_ids,
		       s.session_token_hash, s.token_expires_at
		from exam_sessions s
		join exams e on e.id = s.exam_id
		where s.id = $1::uuid
		  and s.client_ip = $2::inet
		  and s.status = 'IN_PROGRESS'
	`, sessionID, clientIP).Scan(
		&s.ID, &s.ExamID, &s.IsGraded, &s.DurationMinutes, &s.MaxAIPrompts,
		&s.AIPromptsUsed, &s.StartedAt, &s.ExamEndsAt, &s.AllowedLanguageIDs,
		&storedHash, &tokenExp,
	)
	if err != nil {
		return nil, err
	}
	// Strictly require valid bearer token when a token hash is bound to the session (constant-time compare).
	if storedHash != nil && *storedHash != "" {
		if bearerToken == "" || subtle.ConstantTimeCompare([]byte(hashToken(bearerToken)), []byte(*storedHash)) != 1 {
			return nil, errUnauthorizedSession
		}
		if tokenExp != nil && time.Now().After(*tokenExp) {
			return nil, errUnauthorizedSession
		}
	}
	s.AllowedLanguageIDs = normalizeAllowedLanguages(s.AllowedLanguageIDs)
	return &s, nil
}

var errUnauthorizedSession = errors.New("unauthorized session token")
