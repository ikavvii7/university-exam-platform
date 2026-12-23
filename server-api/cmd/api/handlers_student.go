package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

type judge0Result struct {
	Stdout        *string `json:"stdout"`
	Stderr        *string `json:"stderr"`
	CompileOutput *string `json:"compile_output"`
	Message       *string `json:"message"`
	Time          *string `json:"time"`
	Memory        *int    `json:"memory"`
	Status        struct {
		ID          int    `json:"id"`
		Description string `json:"description"`
	} `json:"status"`
}

func (a *App) executeOnJudge0(ctx context.Context, sourceCode string, languageID int, stdin string) (*judge0Result, int, error) {
	payload, err := json.Marshal(map[string]any{
		"source_code":    sourceCode,
		"language_id":    languageID,
		"stdin":          stdin,
		"enable_network": false,
	})
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}

	outReq, err := http.NewRequestWithContext(
		ctx,
		http.MethodPost,
		a.Judge0URL+"/submissions?base64_encoded=false&wait=true",
		bytes.NewReader(payload),
	)
	if err != nil {
		return nil, http.StatusInternalServerError, err
	}
	outReq.Header.Set("Content-Type", "application/json")

	resp, err := a.HTTPClient.Do(outReq)
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		return nil, http.StatusBadGateway, err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, resp.StatusCode, errors.New(string(body))
	}

	var res judge0Result
	if err := json.Unmarshal(body, &res); err != nil {
		return nil, http.StatusBadGateway, err
	}
	return &res, http.StatusOK, nil
}

func normalizeOutput(s string) string {
	lines := strings.Split(strings.ReplaceAll(s, "\r\n", "\n"), "\n")
	for i := range lines {
		lines[i] = strings.TrimRight(lines[i], " \t")
	}
	return strings.TrimSpace(strings.Join(lines, "\n"))
}

func ptrStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

func (a *App) loadQuestionsForStudent(ctx context.Context, examID string) ([]QuestionDTO, error) {
	rows, err := a.DB.Query(ctx, `
		select id, order_index, type, title, prompt, starter_code, default_language_id, sample_input, sample_output, points
		from questions
		where exam_id = $1::uuid
		order by order_index asc, created_at asc
	`, examID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	questions := make([]QuestionDTO, 0)
	for rows.Next() {
		var q QuestionDTO
		if err := rows.Scan(
			&q.ID, &q.OrderIndex, &q.Type, &q.Title, &q.Prompt, &q.StarterCode,
			&q.DefaultLanguageID, &q.SampleInput, &q.SampleOutput, &q.Points,
		); err != nil {
			return nil, err
		}
		q.Options = []MCQOptionDTO{}
		q.TestCases = []TestCaseDTO{}
		questions = append(questions, q)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}

	for i := range questions {
		q := &questions[i]
		if q.Type == "MCQ" {
			// NEVER expose is_correct to student clients.
			oRows, err := a.DB.Query(ctx, `
				select id, order_index, label, body
				from mcq_options
				where question_id = $1::uuid
				order by order_index asc, id asc
			`, q.ID)
			if err != nil {
				return nil, err
			}
			for oRows.Next() {
				var opt MCQOptionDTO
				if err := oRows.Scan(&opt.ID, &opt.OrderIndex, &opt.Label, &opt.Body); err != nil {
					oRows.Close()
					return nil, err
				}
				q.Options = append(q.Options, opt)
			}
			oRows.Close()
		} else {
			// Only expose public (non-hidden) test cases to students.
			tRows, err := a.DB.Query(ctx, `
				select id, order_index, input, expected_output, is_hidden, points
				from test_cases
				where question_id = $1::uuid and is_hidden = false
				order by order_index asc, id asc
			`, q.ID)
			if err != nil {
				return nil, err
			}
			for tRows.Next() {
				var tc TestCaseDTO
				if err := tRows.Scan(&tc.ID, &tc.OrderIndex, &tc.Input, &tc.ExpectedOutput, &tc.IsHidden, &tc.Points); err != nil {
					tRows.Close()
					return nil, err
				}
				q.TestCases = append(q.TestCases, tc)
			}
			tRows.Close()
		}
	}

	return questions, nil
}

func (a *App) loadAIHistory(ctx context.Context, sessionID string) ([]AIHistoryItem, error) {
	rows, err := a.DB.Query(ctx, `
		select id, question_id::text, prompt, response, created_at
		from ai_audit_logs
		where session_id = $1::uuid
		order by id asc
	`, sessionID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	history := make([]AIHistoryItem, 0)
	for rows.Next() {
		var item AIHistoryItem
		if err := rows.Scan(&item.ID, &item.QuestionID, &item.Prompt, &item.Response, &item.CreatedAt); err != nil {
			return nil, err
		}
		history = append(history, item)
	}
	return history, rows.Err()
}

type resolvedExam struct {
	ID                 string
	Code               string
	Title              string
	Description        string
	Status             string
	IsGraded           bool
	DurationMinutes    int
	MaxAIPrompts       int
	AllowedLanguageIDs []int
	StartsAt           *time.Time
	EndsAt             *time.Time
}

func (a *App) resolveExam(ctx context.Context, identifier string) (*resolvedExam, error) {
	ident := strings.TrimSpace(identifier)
	var e resolvedExam
	// Match by exact UUID or case-insensitive short code (with or without hyphen).
	err := a.DB.QueryRow(ctx, `
		select id, coalesce(code, ''), title, description, status, is_graded, duration_minutes, max_ai_prompts, allowed_language_ids, starts_at, ends_at
		from exams
		where id::text = $1
		   or upper(coalesce(code, '')) = upper($1)
		   or replace(upper(coalesce(code, '')), '-', '') = replace(upper($1), '-', '')
		limit 1
	`, ident).Scan(
		&e.ID, &e.Code, &e.Title, &e.Description, &e.Status, &e.IsGraded,
		&e.DurationMinutes, &e.MaxAIPrompts, &e.AllowedLanguageIDs, &e.StartsAt, &e.EndsAt,
	)
	if err != nil {
		return nil, err
	}
	e.AllowedLanguageIDs = normalizeAllowedLanguages(e.AllowedLanguageIDs)
	return &e, nil
}

func computeScheduleState(e *resolvedExam, now time.Time) string {
	if e.Status == "CLOSED" {
		return "CLOSED"
	}
	if e.IsGraded && e.Status == "DRAFT" {
		return "DRAFT"
	}
	if e.StartsAt != nil && now.Before(*e.StartsAt) {
		return "UPCOMING"
	}
	if e.EndsAt != nil && now.After(*e.EndsAt) {
		return "ENDED"
	}
	return "OPEN"
}

func (a *App) handleExamPreview(w http.ResponseWriter, r *http.Request) {
	var req LoginReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.ExamID = strings.TrimSpace(req.ExamID)
	req.RollNumber = strings.TrimSpace(req.RollNumber)
	req.WindowsUser = strings.TrimSpace(req.WindowsUser)
	if req.ExamID == "" || req.RollNumber == "" {
		http.Error(w, "exam code and roll number are required", http.StatusBadRequest)
		return
	}
	if len(req.RollNumber) > 32 {
		http.Error(w, "roll_number must be at most 32 characters", http.StatusBadRequest)
		return
	}

	exam, err := a.resolveExam(r.Context(), req.ExamID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "Assessment not found. Check your exam code.", http.StatusNotFound)
			return
		}
		slog.Error("exam preview lookup error", "err", err)
		http.Error(w, "failed to load assessment", http.StatusInternalServerError)
		return
	}

	now := time.Now()
	scheduleState := computeScheduleState(exam, now)
	kioskOK := !exam.IsGraded || strings.EqualFold(req.WindowsUser, a.KioskUser)

	var codingCount, mcqCount, totalPoints int
	_ = a.DB.QueryRow(r.Context(), `
		select
			coalesce(count(*) filter (where type = 'CODING'), 0)::int,
			coalesce(count(*) filter (where type = 'MCQ'), 0)::int,
			coalesce(sum(points), 0)::int
		from questions
		where exam_id = $1::uuid
	`, exam.ID).Scan(&codingCount, &mcqCount, &totalPoints)

	var existing map[string]any
	clientIP := extractClientIP(r)
	var sStatus, sIP string
	var sStarted time.Time
	var sHints int
	sErr := a.DB.QueryRow(r.Context(), `
		select status, host(client_ip), started_at, ai_prompts_used
		from exam_sessions
		where exam_id = $1::uuid and roll_number = $2
	`, exam.ID, req.RollNumber).Scan(&sStatus, &sIP, &sStarted, &sHints)
	if sErr == nil {
		deadline := computeSessionDeadline(sStarted, exam.DurationMinutes, exam.EndsAt)
		expired := (exam.EndsAt != nil && now.After(*exam.EndsAt)) || (exam.IsGraded && exam.DurationMinutes > 0 && now.After(deadline))
		existing = map[string]any{
			"status":          sStatus,
			"started_at":      sStarted,
			"deadline_at":     deadline,
			"ai_prompts_used": sHints,
			"same_terminal":   sIP == clientIP,
			"expired":         expired,
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"exam_id":          exam.ID,
		"exam_code":        exam.Code,
		"exam_title":       exam.Title,
		"exam_description": exam.Description,
		"is_graded":        exam.IsGraded,
		"status":           exam.Status,
		"schedule_state":   scheduleState,
		"kiosk_ok":         kioskOK,
		"required_kiosk":   a.KioskUser,
		"duration_minutes":     exam.DurationMinutes,
		"max_ai_prompts":       exam.MaxAIPrompts,
		"allowed_language_ids": exam.AllowedLanguageIDs,
		"starts_at":            exam.StartsAt,
		"ends_at":          exam.EndsAt,
		"server_now":       now,
		"coding_count":     codingCount,
		"mcq_count":        mcqCount,
		"total_points":     totalPoints,
		"existing_session": existing,
	})
}

func (a *App) handleLogin(w http.ResponseWriter, r *http.Request) {
	var req LoginReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	req.ExamID = strings.TrimSpace(req.ExamID)
	req.RollNumber = strings.TrimSpace(req.RollNumber)
	req.WindowsUser = strings.TrimSpace(req.WindowsUser)

	if req.ExamID == "" || req.RollNumber == "" {
		http.Error(w, "exam code and roll number are required", http.StatusBadRequest)
		return
	}
	if len(req.RollNumber) > 32 {
		http.Error(w, "roll_number must be at most 32 characters", http.StatusBadRequest)
		return
	}
	if len(req.WindowsUser) > 64 {
		http.Error(w, "windows_user must be at most 64 characters", http.StatusBadRequest)
		return
	}

	exam, err := a.resolveExam(r.Context(), req.ExamID)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "Assessment not found. Check your exam code.", http.StatusNotFound)
			return
		}
		slog.Error("exam lookup error", "err", err)
		http.Error(w, "failed to load exam", http.StatusInternalServerError)
		return
	}

	now := time.Now()
	switch computeScheduleState(exam, now) {
	case "CLOSED":
		http.Error(w, "This assessment is closed", http.StatusForbidden)
		return
	case "DRAFT":
		http.Error(w, "This assessment is not published yet", http.StatusForbidden)
		return
	case "UPCOMING":
		http.Error(w, "This assessment has not started yet", http.StatusForbidden)
		return
	case "ENDED":
		http.Error(w, "The assessment window has ended", http.StatusForbidden)
		return
	}

	if exam.IsGraded && !strings.EqualFold(req.WindowsUser, a.KioskUser) {
		http.Error(w, "Graded assessments must be launched from the "+a.KioskUser+" account", http.StatusForbidden)
		return
	}

	clientIP := extractClientIP(r)
	var sessionID string
	var aiPromptsUsed int
	var startedAt time.Time
	var rawAnswers []byte
	err = a.DB.QueryRow(r.Context(), `
		insert into exam_sessions (exam_id, roll_number, client_ip, windows_user)
		values ($1::uuid, $2, $3::inet, $4)
		on conflict (exam_id, roll_number)
		do update set updated_at = now()
		where exam_sessions.client_ip = $3::inet and exam_sessions.status = 'IN_PROGRESS'
		returning id, ai_prompts_used, started_at, answers_json
	`, exam.ID, req.RollNumber, clientIP, req.WindowsUser).Scan(&sessionID, &aiPromptsUsed, &startedAt, &rawAnswers)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "Session locked to another terminal or already submitted", http.StatusConflict)
			return
		}
		slog.Error("login db error", "err", err, "client_ip", clientIP)
		http.Error(w, "failed to create exam session", http.StatusInternalServerError)
		return
	}

	deadlineAt := computeSessionDeadline(startedAt, exam.DurationMinutes, exam.EndsAt)
	if exam.IsGraded && exam.DurationMinutes > 0 && now.After(deadlineAt) {
		http.Error(w, "Exam time has expired for this session", http.StatusForbidden)
		return
	}

	questions, err := a.loadQuestionsForStudent(r.Context(), exam.ID)
	if err != nil {
		slog.Error("failed to load questions", "err", err, "exam_id", exam.ID)
		http.Error(w, "failed to load exam questions", http.StatusInternalServerError)
		return
	}

	aiHistory, err := a.loadAIHistory(r.Context(), sessionID)
	if err != nil {
		slog.Warn("failed to load ai history", "err", err, "session_id", sessionID)
		aiHistory = []AIHistoryItem{}
	}

	answersJSON := json.RawMessage(`{}`)
	if len(rawAnswers) > 0 && json.Valid(rawAnswers) {
		answersJSON = rawAnswers
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"session_id":       sessionID,
		"exam_id":          exam.ID,
		"exam_code":        exam.Code,
		"exam_title":       exam.Title,
		"exam_description": exam.Description,
		"is_graded":        exam.IsGraded,
		"duration_minutes": exam.DurationMinutes,
		"starts_at":        exam.StartsAt,
		"ends_at":          exam.EndsAt,
		"started_at":       startedAt,
		"deadline_at":      deadlineAt,
		"server_now":       now,
		"max_ai_prompts":       exam.MaxAIPrompts,
		"ai_prompts_used":      aiPromptsUsed,
		"allowed_language_ids": exam.AllowedLanguageIDs,
		"answers":              answersJSON,
		"questions":        questions,
		"ai_history":       aiHistory,
	})
}

func (a *App) handleSaveAnswers(w http.ResponseWriter, r *http.Request) {
	var req SaveAnswersReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	req.SessionID = strings.TrimSpace(req.SessionID)
	if req.SessionID == "" {
		http.Error(w, "session_id is required", http.StatusUnauthorized)
		return
	}
	if len(req.Answers) == 0 || !json.Valid(req.Answers) {
		http.Error(w, "answers must be valid JSON", http.StatusBadRequest)
		return
	}
	if len(req.Answers) > maxAnswersBytes {
		http.Error(w, "answers payload too large", http.StatusRequestEntityTooLarge)
		return
	}

	clientIP := extractClientIP(r)
	session, err := a.loadActiveSession(r.Context(), req.SessionID, clientIP)
	if err != nil {
		if isInvalidUUID(err) {
			http.Error(w, "invalid session_id", http.StatusBadRequest)
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "invalid, expired, or unauthorized session", http.StatusUnauthorized)
			return
		}
		slog.Error("session lookup error in answers/save", "err", err)
		http.Error(w, "session verification failed", http.StatusInternalServerError)
		return
	}
	if isSessionExpired(session) {
		http.Error(w, "exam time has expired", http.StatusForbidden)
		return
	}

	var savedAt time.Time
	err = a.DB.QueryRow(r.Context(), `
		update exam_sessions
		set answers_json = $2::jsonb,
		    updated_at = now()
		where id = $1::uuid
		  and client_ip = $3::inet
		  and status = 'IN_PROGRESS'
		returning updated_at
	`, req.SessionID, req.Answers, clientIP).Scan(&savedAt)
	if err != nil {
		slog.Error("failed to save answers", "err", err, "session_id", req.SessionID)
		http.Error(w, "failed to save answers", http.StatusInternalServerError)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{"saved_at": savedAt})
}

func (a *App) handleSubmitExam(w http.ResponseWriter, r *http.Request) {
	var req SubmitExamReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	req.SessionID = strings.TrimSpace(req.SessionID)
	if req.SessionID == "" {
		http.Error(w, "session_id is required", http.StatusUnauthorized)
		return
	}
	if len(req.Answers) > 0 {
		if !json.Valid(req.Answers) {
			http.Error(w, "answers must be valid JSON", http.StatusBadRequest)
			return
		}
		if len(req.Answers) > maxAnswersBytes {
			http.Error(w, "answers payload too large", http.StatusRequestEntityTooLarge)
			return
		}
	}

	clientIP := extractClientIP(r)
	var submittedAt time.Time
	var examID string
	var storedAnswers []byte
	var err error
	if len(req.Answers) > 0 {
		err = a.DB.QueryRow(r.Context(), `
			update exam_sessions
			set answers_json = $2::jsonb,
			    status = 'SUBMITTED',
			    submitted_at = now(),
			    updated_at = now()
			where id = $1::uuid
			  and client_ip = $3::inet
			  and status = 'IN_PROGRESS'
			returning exam_id, answers_json, submitted_at
		`, req.SessionID, req.Answers, clientIP).Scan(&examID, &storedAnswers, &submittedAt)
	} else {
		err = a.DB.QueryRow(r.Context(), `
			update exam_sessions
			set status = 'SUBMITTED',
			    submitted_at = now(),
			    updated_at = now()
			where id = $1::uuid
			  and client_ip = $2::inet
			  and status = 'IN_PROGRESS'
			returning exam_id, answers_json, submitted_at
		`, req.SessionID, clientIP).Scan(&examID, &storedAnswers, &submittedAt)
	}
	if err != nil {
		if isInvalidUUID(err) {
			http.Error(w, "invalid session_id", http.StatusBadRequest)
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "session not found, unauthorized, or already submitted", http.StatusConflict)
			return
		}
		slog.Error("failed to submit exam", "err", err, "session_id", req.SessionID)
		http.Error(w, "failed to submit exam", http.StatusInternalServerError)
		return
	}

	// Immediately auto-grade MCQs (fast, zero Judge0 latency); faculty can run full hidden coding grading.
	if err := a.gradeMCQsForSession(r.Context(), req.SessionID, examID, storedAnswers); err != nil {
		slog.Warn("mcq auto-grade on submit failed", "err", err, "session_id", req.SessionID)
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"status":       "SUBMITTED",
		"submitted_at": submittedAt,
	})
}

func (a *App) handleCodeRun(w http.ResponseWriter, r *http.Request) {
	var req CodeRunReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	req.SessionID = strings.TrimSpace(req.SessionID)
	if req.SessionID == "" {
		http.Error(w, "session_id is required", http.StatusUnauthorized)
		return
	}
	if !allowedLanguageIDs[req.LanguageID] {
		http.Error(w, "unsupported language_id", http.StatusBadRequest)
		return
	}
	if len(req.SourceCode) > maxSourceCodeBytes || len(req.Stdin) > maxStdinBytes {
		http.Error(w, "code or stdin exceeds maximum allowed size", http.StatusRequestEntityTooLarge)
		return
	}

	clientIP := extractClientIP(r)
	session, err := a.loadActiveSession(r.Context(), req.SessionID, clientIP)
	if err != nil {
		if isInvalidUUID(err) {
			http.Error(w, "invalid session_id", http.StatusBadRequest)
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "invalid, expired, or unauthorized session", http.StatusUnauthorized)
			return
		}
		slog.Error("session lookup error in code/run", "err", err)
		http.Error(w, "session verification failed", http.StatusInternalServerError)
		return
	}
	if isSessionExpired(session) {
		http.Error(w, "exam time has expired", http.StatusForbidden)
		return
	}
	if !isLanguageAllowedForExam(session.AllowedLanguageIDs, req.LanguageID) {
		http.Error(w, "selected language is not allowed for this assessment", http.StatusBadRequest)
		return
	}

	judgePayload, err := json.Marshal(map[string]any{
		"source_code":    req.SourceCode,
		"language_id":    req.LanguageID,
		"stdin":          req.Stdin,
		"enable_network": false,
	})
	if err != nil {
		http.Error(w, "failed to encode execution request", http.StatusInternalServerError)
		return
	}

	outReq, err := http.NewRequestWithContext(
		r.Context(),
		http.MethodPost,
		a.Judge0URL+"/submissions?base64_encoded=false&wait=true",
		bytes.NewReader(judgePayload),
	)
	if err != nil {
		http.Error(w, "failed to create execution request", http.StatusInternalServerError)
		return
	}
	outReq.Header.Set("Content-Type", "application/json")

	resp, err := a.HTTPClient.Do(outReq)
	if err != nil {
		slog.Error("judge0 request failed", "err", err)
		http.Error(w, "Judge0 execution engine unavailable", http.StatusBadGateway)
		return
	}
	defer resp.Body.Close()

	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(resp.StatusCode)
	if _, err := io.Copy(w, resp.Body); err != nil {
		slog.Error("failed to stream judge0 response", "err", err)
	}
}

func (a *App) handleRunPublicTests(w http.ResponseWriter, r *http.Request) {
	var req struct {
		SessionID  string `json:"session_id"`
		QuestionID string `json:"question_id"`
		SourceCode string `json:"source_code"`
		LanguageID int    `json:"language_id"`
	}
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.SessionID = strings.TrimSpace(req.SessionID)
	req.QuestionID = strings.TrimSpace(req.QuestionID)
	if req.SessionID == "" || req.QuestionID == "" {
		http.Error(w, "session_id and question_id are required", http.StatusBadRequest)
		return
	}
	if !allowedLanguageIDs[req.LanguageID] {
		http.Error(w, "unsupported language_id", http.StatusBadRequest)
		return
	}
	if len(req.SourceCode) > maxSourceCodeBytes {
		http.Error(w, "code exceeds maximum allowed size", http.StatusRequestEntityTooLarge)
		return
	}

	clientIP := extractClientIP(r)
	session, err := a.loadActiveSession(r.Context(), req.SessionID, clientIP)
	if err != nil {
		http.Error(w, "invalid, expired, or unauthorized session", http.StatusUnauthorized)
		return
	}
	if isSessionExpired(session) {
		http.Error(w, "exam time has expired", http.StatusForbidden)
		return
	}
	if !isLanguageAllowedForExam(session.AllowedLanguageIDs, req.LanguageID) {
		http.Error(w, "selected language is not allowed for this assessment", http.StatusBadRequest)
		return
	}

	rows, err := a.DB.Query(r.Context(), `
		select tc.id, tc.input, tc.expected_output
		from test_cases tc
		join questions q on q.id = tc.question_id
		where tc.question_id = $1::uuid and q.exam_id = $2::uuid and tc.is_hidden = false
		order by tc.order_index asc, tc.id asc
	`, req.QuestionID, session.ExamID)
	if err != nil {
		http.Error(w, "failed to load test cases", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	type caseRow struct {
		ID       string
		Input    string
		Expected string
	}
	var cases []caseRow
	for rows.Next() {
		var c caseRow
		if err := rows.Scan(&c.ID, &c.Input, &c.Expected); err != nil {
			http.Error(w, "failed to read test case", http.StatusInternalServerError)
			return
		}
		cases = append(cases, c)
	}

	type testOutcome struct {
		TestCaseID string `json:"test_case_id"`
		Passed     bool   `json:"passed"`
		Input      string `json:"input"`
		Expected   string `json:"expected"`
		Actual     string `json:"actual"`
		Error      string `json:"error,omitempty"`
		Status     string `json:"status"`
		Time       string `json:"time,omitempty"`
	}

	outcomes := make([]testOutcome, 0, len(cases))
	passed := 0
	for _, tc := range cases {
		res, _, err := a.executeOnJudge0(r.Context(), req.SourceCode, req.LanguageID, tc.Input)
		if err != nil {
			outcomes = append(outcomes, testOutcome{
				TestCaseID: tc.ID,
				Input:      tc.Input,
				Expected:   tc.Expected,
				Error:      "Execution engine error",
				Status:     "Error",
			})
			continue
		}
		actual := normalizeOutput(ptrStr(res.Stdout))
		expected := normalizeOutput(tc.Expected)
		errText := strings.TrimSpace(ptrStr(res.CompileOutput) + "\n" + ptrStr(res.Stderr))
		ok := res.Status.ID == 3 && actual == expected
		statusLabel := res.Status.Description
		if ok {
			passed++
			statusLabel = "Passed"
		} else if res.Status.ID == 3 {
			statusLabel = "Wrong Answer"
		}
		outcomes = append(outcomes, testOutcome{
			TestCaseID: tc.ID,
			Passed:     ok,
			Input:      tc.Input,
			Expected:   tc.Expected,
			Actual:     actual,
			Error:      errText,
			Status:     statusLabel,
			Time:       ptrStr(res.Time),
		})
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"passed":  passed,
		"total":   len(outcomes),
		"results": outcomes,
	})
}

func (a *App) handleAIHint(w http.ResponseWriter, r *http.Request) {
	var req AIHintReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	req.SessionID = strings.TrimSpace(req.SessionID)
	req.QuestionID = strings.TrimSpace(req.QuestionID)
	req.Prompt = strings.TrimSpace(req.Prompt)
	if req.SessionID == "" {
		http.Error(w, "session_id is required", http.StatusUnauthorized)
		return
	}
	if req.Prompt == "" {
		http.Error(w, "prompt is required", http.StatusBadRequest)
		return
	}
	if len(req.Prompt) > maxPromptChars || len(req.Code) > maxAICodeChars || len(req.Question) > maxPromptChars {
		http.Error(w, "prompt, question, or code exceeds maximum allowed size", http.StatusRequestEntityTooLarge)
		return
	}

	clientIP := extractClientIP(r)
	session, err := a.loadActiveSession(r.Context(), req.SessionID, clientIP)
	if err != nil {
		if isInvalidUUID(err) {
			http.Error(w, "invalid session_id", http.StatusBadRequest)
			return
		}
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "invalid, expired, or unauthorized session", http.StatusUnauthorized)
			return
		}
		slog.Error("session lookup error in ai/hint", "err", err)
		http.Error(w, "session verification failed", http.StatusInternalServerError)
		return
	}
	if isSessionExpired(session) {
		http.Error(w, "exam time has expired", http.StatusForbidden)
		return
	}

	// Prefer authoritative question text from Postgres when question_id is provided.
	questionContext := strings.TrimSpace(req.Question)
	var validQuestionID *string
	if req.QuestionID != "" {
		var qType, qTitle, qPrompt, qSampleIn, qSampleOut string
		qErr := a.DB.QueryRow(r.Context(), `
			select type, title, prompt, sample_input, sample_output
			from questions
			where id = $1::uuid and exam_id = $2::uuid
		`, req.QuestionID, session.ExamID).Scan(&qType, &qTitle, &qPrompt, &qSampleIn, &qSampleOut)
		if qErr != nil {
			if isInvalidUUID(qErr) {
				http.Error(w, "invalid question_id", http.StatusBadRequest)
				return
			}
			if !errors.Is(qErr, pgx.ErrNoRows) {
				slog.Error("failed to lookup question for ai hint", "err", qErr)
			}
		} else {
			qid := req.QuestionID
			validQuestionID = &qid
			var qb strings.Builder
			qb.WriteString("[" + qType + "] " + qTitle + "\n" + qPrompt)
			if qType == "CODING" && (qSampleIn != "" || qSampleOut != "") {
				qb.WriteString("\nSample Input:\n" + qSampleIn + "\nSample Output:\n" + qSampleOut)
			}
			questionContext = qb.String()
		}
	}

	// Scope conversation history strictly to the current question so prior problems never leak into AI context.
	var recentTurns []AIHistoryItem
	var hRows pgx.Rows
	var hErr error
	if validQuestionID != nil {
		hRows, hErr = a.DB.Query(r.Context(), `
			select id, question_id::text, prompt, response, created_at
			from (
				select id, question_id, prompt, response, created_at
				from ai_audit_logs
				where session_id = $1::uuid and question_id = $2::uuid
				order by id desc
				limit $3
			) t
			order by id asc
		`, req.SessionID, *validQuestionID, maxAIHistoryTurns)
	} else {
		hRows, hErr = a.DB.Query(r.Context(), `
			select id, question_id::text, prompt, response, created_at
			from (
				select id, question_id, prompt, response, created_at
				from ai_audit_logs
				where session_id = $1::uuid and question_id is null
				order by id desc
				limit $2
			) t
			order by id asc
		`, req.SessionID, maxAIHistoryTurns)
	}
	if hErr == nil {
		for hRows.Next() {
			var item AIHistoryItem
			if scanErr := hRows.Scan(&item.ID, &item.QuestionID, &item.Prompt, &item.Response, &item.CreatedAt); scanErr == nil {
				recentTurns = append(recentTurns, item)
			}
		}
		hRows.Close()
	}

	var promptsUsed int
	err = a.DB.QueryRow(r.Context(), `
		update exam_sessions s
		set ai_prompts_used = s.ai_prompts_used + 1,
		    updated_at = now()
		from exams e
		where s.id = $1::uuid
		  and s.exam_id = e.id
		  and s.client_ip = $2::inet
		  and s.status = 'IN_PROGRESS'
		  and s.ai_prompts_used < e.max_ai_prompts
		returning s.ai_prompts_used
	`, req.SessionID, clientIP).Scan(&promptsUsed)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "AI hint quota exceeded for this exam", http.StatusTooManyRequests)
			return
		}
		slog.Error("failed to increment ai_prompts_used", "err", err)
		http.Error(w, "failed to verify AI hint quota", http.StatusInternalServerError)
		return
	}

	redisKey := "ai_limit:" + req.SessionID
	redisIncremented := false
	if count, rerr := a.Redis.Incr(r.Context(), redisKey).Result(); rerr != nil {
		slog.Warn("redis incr failed for ai hint", "err", rerr, "session_id", req.SessionID)
	} else {
		redisIncremented = true
		if count == 1 {
			if expErr := a.Redis.Expire(r.Context(), redisKey, 4*time.Hour).Err(); expErr != nil {
				slog.Warn("redis expire failed for ai hint", "err", expErr, "session_id", req.SessionID)
			}
		}
	}

	rollbackQuota := func() {
		rbCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if _, rbErr := a.DB.Exec(rbCtx, `
			update exam_sessions
			set ai_prompts_used = greatest(ai_prompts_used - 1, 0),
			    updated_at = now()
			where id = $1::uuid
		`, req.SessionID); rbErr != nil {
			slog.Error("failed to rollback ai_prompts_used", "err", rbErr, "session_id", req.SessionID)
		}
		if redisIncremented {
			if rbErr := a.Redis.Decr(rbCtx, redisKey).Err(); rbErr != nil {
				slog.Warn("failed to rollback redis ai counter", "err", rbErr, "session_id", req.SessionID)
			}
		}
	}

	replyText, chosenModel, statusCode, clientMsg, err := a.callAIHint(r.Context(), questionContext, req.Code, req.Prompt, recentTurns)
	if err != nil {
		rollbackQuota()
		slog.Error("ai request failed", "provider", a.AIProvider, "err", err)
		http.Error(w, clientMsg, statusCode)
		return
	}

	var logID int64
	var createdAt time.Time
	if logErr := a.DB.QueryRow(r.Context(), `
		insert into ai_audit_logs (session_id, question_id, prompt, response)
		values ($1::uuid, $2::uuid, $3, $4)
		returning id, created_at
	`, req.SessionID, validQuestionID, req.Prompt, replyText).Scan(&logID, &createdAt); logErr != nil {
		slog.Error("failed to insert ai_audit_logs", "err", logErr, "session_id", req.SessionID)
		createdAt = time.Now()
	}

	slog.Info("ai hint served", "provider", a.AIProvider, "model", chosenModel, "session_id", req.SessionID, "ai_prompts_used", promptsUsed)

	writeJSON(w, http.StatusOK, map[string]any{
		"id":          logID,
		"question_id": validQuestionID,
		"provider":    a.AIProvider,
		"model":       chosenModel,
		"message": map[string]string{
			"role":    "assistant",
			"content": replyText,
		},
		"created_at":      createdAt,
		"ai_prompts_used": promptsUsed,
		"max_ai_prompts":  session.MaxAIPrompts,
	})
}
