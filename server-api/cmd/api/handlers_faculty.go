package main

import (
	"context"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"time"

	"github.com/go-chi/chi/v5"
	"github.com/jackc/pgx/v5"
)

type ExamDTO struct {
	ID                 string     `json:"id"`
	Code               string     `json:"code"`
	Title              string     `json:"title"`
	Description        string     `json:"description"`
	IsGraded           bool       `json:"is_graded"`
	Status             string     `json:"status"`
	DurationMinutes    int        `json:"duration_minutes"`
	MaxAIPrompts       int        `json:"max_ai_prompts"`
	AllowedLanguageIDs []int      `json:"allowed_language_ids"`
	StartsAt           *time.Time `json:"starts_at"`
	EndsAt             *time.Time `json:"ends_at"`
	QuestionCount      int        `json:"question_count"`
	SessionCount       int        `json:"session_count"`
	ActiveCount        int        `json:"active_count"`
	SubmittedCount     int        `json:"submitted_count"`
	TotalAIPrompts     int        `json:"total_ai_prompts"`
	AvgScore           *float64   `json:"avg_score"`
	TotalPoints        int        `json:"total_points"`
	CreatedAt          time.Time  `json:"created_at"`
	UpdatedAt          time.Time  `json:"updated_at"`
}

type ExamWriteReq struct {
	Code               string     `json:"code"`
	Title              string     `json:"title"`
	Description        string     `json:"description"`
	IsGraded           bool       `json:"is_graded"`
	Status             string     `json:"status"`
	DurationMinutes    int        `json:"duration_minutes"`
	MaxAIPrompts       int        `json:"max_ai_prompts"`
	AllowedLanguageIDs []int      `json:"allowed_language_ids"`
	StartsAt           *time.Time `json:"starts_at"`
	EndsAt             *time.Time `json:"ends_at"`
}

type QuestionWriteReq struct {
	OrderIndex        int            `json:"order_index"`
	Type              string         `json:"type"`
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

type answerPayloadEntry struct {
	Code             string `json:"code"`
	LanguageID       int    `json:"language_id"`
	SelectedOptionID string `json:"selected_option_id"`
}

func (a *App) requireFaculty(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		provided := strings.TrimSpace(r.Header.Get("X-Faculty-Key"))
		if provided == "" || subtle.ConstantTimeCompare([]byte(provided), []byte(a.FacultyAPIKey)) != 1 {
			http.Error(w, "Invalid faculty access key", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (a *App) handleFacultyAuthCheck(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"authorized": true})
}

func (a *App) handleFacultyListExams(w http.ResponseWriter, r *http.Request) {
	rows, err := a.DB.Query(r.Context(), `
		select
			e.id, coalesce(e.code, ''), e.title, e.description, e.is_graded, e.status,
			e.duration_minutes, e.max_ai_prompts, e.allowed_language_ids, e.starts_at, e.ends_at,
			coalesce((select count(*) from questions q where q.exam_id = e.id), 0)::int as question_count,
			coalesce((select count(*) from exam_sessions s where s.exam_id = e.id), 0)::int as session_count,
			coalesce((select count(*) from exam_sessions s where s.exam_id = e.id and s.status = 'IN_PROGRESS'), 0)::int as active_count,
			coalesce((select count(*) from exam_sessions s where s.exam_id = e.id and s.status = 'SUBMITTED'), 0)::int as submitted_count,
			coalesce((select sum(s.ai_prompts_used) from exam_sessions s where s.exam_id = e.id), 0)::int as total_ai_prompts,
			(select avg(s.score)::float8 from exam_sessions s where s.exam_id = e.id and s.score is not null) as avg_score,
			coalesce((select sum(q.points) from questions q where q.exam_id = e.id), 0)::int as total_points,
			e.created_at, e.updated_at
		from exams e
		order by e.created_at desc
	`)
	if err != nil {
		slog.Error("list exams failed", "err", err)
		http.Error(w, "failed to list exams", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	exams := make([]ExamDTO, 0)
	for rows.Next() {
		var e ExamDTO
		if err := rows.Scan(
			&e.ID, &e.Code, &e.Title, &e.Description, &e.IsGraded, &e.Status,
			&e.DurationMinutes, &e.MaxAIPrompts, &e.AllowedLanguageIDs, &e.StartsAt, &e.EndsAt,
			&e.QuestionCount, &e.SessionCount, &e.ActiveCount, &e.SubmittedCount,
			&e.TotalAIPrompts, &e.AvgScore, &e.TotalPoints, &e.CreatedAt, &e.UpdatedAt,
		); err != nil {
			http.Error(w, "failed to scan exam", http.StatusInternalServerError)
			return
		}
		e.AllowedLanguageIDs = normalizeAllowedLanguages(e.AllowedLanguageIDs)
		exams = append(exams, e)
	}
	writeJSON(w, http.StatusOK, exams)
}

func normalizeExamStatus(status string) string {
	s := strings.ToUpper(strings.TrimSpace(status))
	switch s {
	case "DRAFT", "PUBLISHED", "CLOSED":
		return s
	default:
		return "DRAFT"
	}
}

func normalizeExamCode(raw string) string {
	s := strings.ToUpper(strings.TrimSpace(raw))
	if s == "" {
		return generateExamCode()
	}
	if len(s) > 16 {
		s = s[:16]
	}
	return s
}

func (a *App) handleFacultyCreateExam(w http.ResponseWriter, r *http.Request) {
	var req ExamWriteReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		http.Error(w, "title is required", http.StatusBadRequest)
		return
	}
	if req.DurationMinutes <= 0 {
		req.DurationMinutes = 60
	}
	if req.MaxAIPrompts < 0 {
		req.MaxAIPrompts = 0
	}
	if req.StartsAt != nil && req.EndsAt != nil && !req.EndsAt.After(*req.StartsAt) {
		http.Error(w, "ends_at must be after starts_at", http.StatusBadRequest)
		return
	}
	req.Status = normalizeExamStatus(req.Status)
	req.Code = normalizeExamCode(req.Code)
	req.AllowedLanguageIDs = normalizeAllowedLanguages(req.AllowedLanguageIDs)

	var e ExamDTO
	err := a.DB.QueryRow(r.Context(), `
		insert into exams (code, title, description, is_graded, status, duration_minutes, max_ai_prompts, allowed_language_ids, starts_at, ends_at)
		values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		returning id, coalesce(code, ''), title, description, is_graded, status, duration_minutes, max_ai_prompts, allowed_language_ids, starts_at, ends_at, created_at, updated_at
	`, req.Code, req.Title, req.Description, req.IsGraded, req.Status, req.DurationMinutes, req.MaxAIPrompts, req.AllowedLanguageIDs, req.StartsAt, req.EndsAt).Scan(
		&e.ID, &e.Code, &e.Title, &e.Description, &e.IsGraded, &e.Status, &e.DurationMinutes, &e.MaxAIPrompts, &e.AllowedLanguageIDs, &e.StartsAt, &e.EndsAt, &e.CreatedAt, &e.UpdatedAt,
	)
	if err != nil {
		slog.Error("create exam failed", "err", err)
		http.Error(w, "failed to create exam (code may already be in use)", http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusCreated, e)
}

func (a *App) handleFacultyUpdateExam(w http.ResponseWriter, r *http.Request) {
	examID := chi.URLParam(r, "examID")
	var req ExamWriteReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	if req.Title == "" {
		http.Error(w, "title is required", http.StatusBadRequest)
		return
	}
	if req.DurationMinutes <= 0 {
		req.DurationMinutes = 60
	}
	if req.MaxAIPrompts < 0 {
		req.MaxAIPrompts = 0
	}
	if req.StartsAt != nil && req.EndsAt != nil && !req.EndsAt.After(*req.StartsAt) {
		http.Error(w, "ends_at must be after starts_at", http.StatusBadRequest)
		return
	}
	req.Status = normalizeExamStatus(req.Status)
	req.Code = normalizeExamCode(req.Code)
	req.AllowedLanguageIDs = normalizeAllowedLanguages(req.AllowedLanguageIDs)

	var e ExamDTO
	err := a.DB.QueryRow(r.Context(), `
		update exams
		set code = $2, title = $3, description = $4, is_graded = $5, status = $6,
		    duration_minutes = $7, max_ai_prompts = $8, allowed_language_ids = $9, starts_at = $10, ends_at = $11, updated_at = now()
		where id = $1::uuid
		returning id, coalesce(code, ''), title, description, is_graded, status, duration_minutes, max_ai_prompts, allowed_language_ids, starts_at, ends_at, created_at, updated_at
	`, examID, req.Code, req.Title, req.Description, req.IsGraded, req.Status, req.DurationMinutes, req.MaxAIPrompts, req.AllowedLanguageIDs, req.StartsAt, req.EndsAt).Scan(
		&e.ID, &e.Code, &e.Title, &e.Description, &e.IsGraded, &e.Status, &e.DurationMinutes, &e.MaxAIPrompts, &e.AllowedLanguageIDs, &e.StartsAt, &e.EndsAt, &e.CreatedAt, &e.UpdatedAt,
	)
	if err != nil {
		if isInvalidUUID(err) || errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "exam not found", http.StatusNotFound)
			return
		}
		slog.Error("update exam failed", "err", err)
		http.Error(w, "failed to update exam (code may already be in use)", http.StatusConflict)
		return
	}
	writeJSON(w, http.StatusOK, e)
}

func (a *App) handleFacultyDeleteExam(w http.ResponseWriter, r *http.Request) {
	examID := chi.URLParam(r, "examID")
	tag, err := a.DB.Exec(r.Context(), `delete from exams where id = $1::uuid`, examID)
	if err != nil {
		if isInvalidUUID(err) {
			http.Error(w, "invalid exam_id", http.StatusBadRequest)
			return
		}
		http.Error(w, "failed to delete exam", http.StatusInternalServerError)
		return
	}
	if tag.RowsAffected() == 0 {
		http.Error(w, "exam not found", http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) loadQuestionsForFaculty(ctx context.Context, examID string) ([]QuestionDTO, error) {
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
		oRows, err := a.DB.Query(ctx, `
			select id, order_index, label, body, is_correct
			from mcq_options
			where question_id = $1::uuid
			order by order_index asc, id asc
		`, q.ID)
		if err != nil {
			return nil, err
		}
		for oRows.Next() {
			var opt MCQOptionDTO
			if err := oRows.Scan(&opt.ID, &opt.OrderIndex, &opt.Label, &opt.Body, &opt.IsCorrect); err != nil {
				oRows.Close()
				return nil, err
			}
			q.Options = append(q.Options, opt)
		}
		oRows.Close()

		tRows, err := a.DB.Query(ctx, `
			select id, order_index, input, expected_output, is_hidden, points
			from test_cases
			where question_id = $1::uuid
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

	return questions, nil
}

func (a *App) handleFacultyListQuestions(w http.ResponseWriter, r *http.Request) {
	examID := chi.URLParam(r, "examID")
	questions, err := a.loadQuestionsForFaculty(r.Context(), examID)
	if err != nil {
		if isInvalidUUID(err) {
			http.Error(w, "invalid exam_id", http.StatusBadRequest)
			return
		}
		slog.Error("faculty list questions failed", "err", err)
		http.Error(w, "failed to load questions", http.StatusInternalServerError)
		return
	}
	writeJSON(w, http.StatusOK, questions)
}

func (a *App) handleFacultyCreateQuestion(w http.ResponseWriter, r *http.Request) {
	examID := chi.URLParam(r, "examID")
	var req QuestionWriteReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Prompt = strings.TrimSpace(req.Prompt)
	req.Type = strings.ToUpper(strings.TrimSpace(req.Type))
	if req.Type != "MCQ" {
		req.Type = "CODING"
	}
	if req.Title == "" || req.Prompt == "" {
		http.Error(w, "title and prompt are required", http.StatusBadRequest)
		return
	}
	if !allowedLanguageIDs[req.DefaultLanguageID] {
		req.DefaultLanguageID = 71
	}
	if req.Points < 0 {
		req.Points = 0
	}

	// Sync sample_input/sample_output from first public test case if omitted.
	if req.Type == "CODING" && req.SampleInput == "" && req.SampleOutput == "" {
		for _, tc := range req.TestCases {
			if !tc.IsHidden {
				req.SampleInput = tc.Input
				req.SampleOutput = tc.ExpectedOutput
				break
			}
		}
	}

	tx, err := a.DB.Begin(r.Context())
	if err != nil {
		http.Error(w, "database error", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())

	if req.OrderIndex <= 0 {
		_ = tx.QueryRow(r.Context(), `select coalesce(max(order_index), 0) + 1 from questions where exam_id = $1::uuid`, examID).Scan(&req.OrderIndex)
	}

	var qID string
	err = tx.QueryRow(r.Context(), `
		insert into questions (exam_id, order_index, type, title, prompt, starter_code, default_language_id, sample_input, sample_output, points)
		values ($1::uuid, $2, $3, $4, $5, $6, $7, $8, $9, $10)
		returning id
	`, examID, req.OrderIndex, req.Type, req.Title, req.Prompt, req.StarterCode, req.DefaultLanguageID, req.SampleInput, req.SampleOutput, req.Points).Scan(&qID)
	if err != nil {
		slog.Error("create question failed", "err", err)
		http.Error(w, "failed to create question", http.StatusInternalServerError)
		return
	}

	if err := replaceQuestionChildren(r.Context(), tx, qID, req); err != nil {
		slog.Error("insert question children failed", "err", err)
		http.Error(w, "failed to save options/test cases", http.StatusInternalServerError)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		http.Error(w, "failed to commit question", http.StatusInternalServerError)
		return
	}

	questions, err := a.loadQuestionsForFaculty(r.Context(), examID)
	if err == nil {
		for _, q := range questions {
			if q.ID == qID {
				writeJSON(w, http.StatusCreated, q)
				return
			}
		}
	}
	writeJSON(w, http.StatusCreated, map[string]string{"id": qID})
}

func (a *App) handleFacultyUpdateQuestion(w http.ResponseWriter, r *http.Request) {
	questionID := chi.URLParam(r, "questionID")
	var req QuestionWriteReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.Title = strings.TrimSpace(req.Title)
	req.Prompt = strings.TrimSpace(req.Prompt)
	req.Type = strings.ToUpper(strings.TrimSpace(req.Type))
	if req.Type != "MCQ" {
		req.Type = "CODING"
	}
	if req.Title == "" || req.Prompt == "" {
		http.Error(w, "title and prompt are required", http.StatusBadRequest)
		return
	}
	if !allowedLanguageIDs[req.DefaultLanguageID] {
		req.DefaultLanguageID = 71
	}
	if req.Type == "CODING" {
		for _, tc := range req.TestCases {
			if !tc.IsHidden {
				req.SampleInput = tc.Input
				req.SampleOutput = tc.ExpectedOutput
				break
			}
		}
	}

	tx, err := a.DB.Begin(r.Context())
	if err != nil {
		http.Error(w, "database error", http.StatusInternalServerError)
		return
	}
	defer tx.Rollback(r.Context())

	var examID string
	err = tx.QueryRow(r.Context(), `
		update questions
		set order_index = $2, type = $3, title = $4, prompt = $5, starter_code = $6,
		    default_language_id = $7, sample_input = $8, sample_output = $9, points = $10, updated_at = now()
		where id = $1::uuid
		returning exam_id
	`, questionID, req.OrderIndex, req.Type, req.Title, req.Prompt, req.StarterCode, req.DefaultLanguageID, req.SampleInput, req.SampleOutput, req.Points).Scan(&examID)
	if err != nil {
		if isInvalidUUID(err) || errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "question not found", http.StatusNotFound)
			return
		}
		slog.Error("update question failed", "err", err)
		http.Error(w, "failed to update question", http.StatusInternalServerError)
		return
	}

	if err := replaceQuestionChildren(r.Context(), tx, questionID, req); err != nil {
		slog.Error("replace question children failed", "err", err)
		http.Error(w, "failed to update options/test cases", http.StatusInternalServerError)
		return
	}

	if err := tx.Commit(r.Context()); err != nil {
		http.Error(w, "failed to commit question", http.StatusInternalServerError)
		return
	}

	questions, err := a.loadQuestionsForFaculty(r.Context(), examID)
	if err == nil {
		for _, q := range questions {
			if q.ID == questionID {
				writeJSON(w, http.StatusOK, q)
				return
			}
		}
	}
	writeJSON(w, http.StatusOK, map[string]string{"id": questionID})
}

func replaceQuestionChildren(ctx context.Context, tx pgx.Tx, questionID string, req QuestionWriteReq) error {
	if _, err := tx.Exec(ctx, `delete from mcq_options where question_id = $1::uuid`, questionID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `delete from test_cases where question_id = $1::uuid`, questionID); err != nil {
		return err
	}

	labels := []string{"A", "B", "C", "D", "E", "F", "G", "H"}
	if req.Type == "MCQ" {
		for i, opt := range req.Options {
			body := strings.TrimSpace(opt.Body)
			if body == "" {
				continue
			}
			label := strings.TrimSpace(opt.Label)
			if label == "" && i < len(labels) {
				label = labels[i]
			}
			if _, err := tx.Exec(ctx, `
				insert into mcq_options (question_id, order_index, label, body, is_correct)
				values ($1::uuid, $2, $3, $4, $5)
			`, questionID, i+1, label, body, opt.IsCorrect); err != nil {
				return err
			}
		}
	} else {
		for i, tc := range req.TestCases {
			pts := tc.Points
			if pts < 0 {
				pts = 0
			}
			if _, err := tx.Exec(ctx, `
				insert into test_cases (question_id, order_index, input, expected_output, is_hidden, points)
				values ($1::uuid, $2, $3, $4, $5, $6)
			`, questionID, i+1, tc.Input, tc.ExpectedOutput, tc.IsHidden, pts); err != nil {
				return err
			}
		}
	}
	return nil
}

func (a *App) handleFacultyDeleteQuestion(w http.ResponseWriter, r *http.Request) {
	questionID := chi.URLParam(r, "questionID")
	tag, err := a.DB.Exec(r.Context(), `delete from questions where id = $1::uuid`, questionID)
	if err != nil {
		http.Error(w, "failed to delete question", http.StatusInternalServerError)
		return
	}
	if tag.RowsAffected() == 0 {
		http.Error(w, "question not found", http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) handleFacultyGenerateQuestions(w http.ResponseWriter, r *http.Request) {
	var req GenerateQuestionsReq
	if err := decodeJSON(w, r, &req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}
	req.Topic = strings.TrimSpace(req.Topic)
	if req.Topic == "" {
		http.Error(w, "topic is required", http.StatusBadRequest)
		return
	}
	req.Type = strings.ToUpper(strings.TrimSpace(req.Type))
	if req.Type != "CODING" && req.Type != "MCQ" && req.Type != "MIXED" {
		req.Type = "MIXED"
	}
	req.Difficulty = strings.ToUpper(strings.TrimSpace(req.Difficulty))
	if req.Difficulty != "EASY" && req.Difficulty != "MEDIUM" && req.Difficulty != "HARD" {
		req.Difficulty = "MEDIUM"
	}
	if req.Count < 1 {
		req.Count = 1
	}
	if req.Count > 5 {
		req.Count = 5
	}
	if !allowedLanguageIDs[req.DefaultLanguageID] {
		req.DefaultLanguageID = 71
	}

	questions, model, err := a.generateQuestionsWithAI(r.Context(), req)
	if err != nil {
		slog.Error("ai question generation failed", "err", err, "model", model)
		http.Error(w, "Failed to generate questions: "+err.Error(), http.StatusBadGateway)
		return
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"model":     model,
		"questions": questions,
	})
}

func (a *App) handleFacultyListSessions(w http.ResponseWriter, r *http.Request) {
	examID := chi.URLParam(r, "examID")
	rows, err := a.DB.Query(r.Context(), `
		select id, roll_number, host(client_ip), windows_user, status, ai_prompts_used,
		       score, max_score, started_at, submitted_at, updated_at, answers_json
		from exam_sessions
		where exam_id = $1::uuid
		order by updated_at desc
	`, examID)
	if err != nil {
		http.Error(w, "failed to load sessions", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	type sessionRow struct {
		ID            string          `json:"id"`
		RollNumber    string          `json:"roll_number"`
		ClientIP      string          `json:"client_ip"`
		WindowsUser   string          `json:"windows_user"`
		Status        string          `json:"status"`
		AIPromptsUsed int             `json:"ai_prompts_used"`
		Score         *float64        `json:"score"`
		MaxScore      *float64        `json:"max_score"`
		StartedAt     time.Time       `json:"started_at"`
		SubmittedAt   *time.Time      `json:"submitted_at"`
		UpdatedAt     time.Time       `json:"updated_at"`
		Answers       json.RawMessage `json:"answers"`
	}

	sessions := make([]sessionRow, 0)
	for rows.Next() {
		var s sessionRow
		var raw []byte
		if err := rows.Scan(
			&s.ID, &s.RollNumber, &s.ClientIP, &s.WindowsUser, &s.Status, &s.AIPromptsUsed,
			&s.Score, &s.MaxScore, &s.StartedAt, &s.SubmittedAt, &s.UpdatedAt, &raw,
		); err != nil {
			http.Error(w, "failed to scan session", http.StatusInternalServerError)
			return
		}
		if len(raw) > 0 && json.Valid(raw) {
			s.Answers = raw
		} else {
			s.Answers = json.RawMessage(`{}`)
		}
		sessions = append(sessions, s)
	}
	writeJSON(w, http.StatusOK, sessions)
}

func (a *App) handleFacultyUnlockSession(w http.ResponseWriter, r *http.Request) {
	sessionID := chi.URLParam(r, "sessionID")
	tag, err := a.DB.Exec(r.Context(), `delete from exam_sessions where id = $1::uuid`, sessionID)
	if err != nil {
		http.Error(w, "failed to reset session", http.StatusInternalServerError)
		return
	}
	if tag.RowsAffected() == 0 {
		http.Error(w, "session not found", http.StatusNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (a *App) gradeMCQsForSession(ctx context.Context, sessionID, examID string, rawAnswers []byte) error {
	var answers map[string]answerPayloadEntry
	_ = json.Unmarshal(rawAnswers, &answers)

	questions, err := a.loadQuestionsForFaculty(ctx, examID)
	if err != nil {
		return err
	}

	for _, q := range questions {
		if q.Type != "MCQ" {
			continue
		}
		entry := answers[q.ID]
		selected := strings.TrimSpace(entry.SelectedOptionID)
		var correctID string
		for _, opt := range q.Options {
			if opt.IsCorrect {
				correctID = opt.ID
				break
			}
		}

		passed := 0
		awarded := 0.0
		status := "UNANSWERED"
		if selected != "" {
			if selected == correctID {
				passed = 1
				awarded = float64(q.Points)
				status = "CORRECT"
			} else {
				status = "INCORRECT"
			}
		}
		var selPtr *string
		if selected != "" {
			selPtr = &selected
		}
		_, err = a.DB.Exec(ctx, `
			insert into submission_results (session_id, question_id, selected_option_id, passed_tests, total_tests, score_awarded, status, evaluated_at)
			values ($1::uuid, $2::uuid, $3::uuid, $4, 1, $5, $6, now())
			on conflict (session_id, question_id) do update
			set selected_option_id = excluded.selected_option_id,
			    passed_tests = excluded.passed_tests,
			    total_tests = excluded.total_tests,
			    score_awarded = excluded.score_awarded,
			    status = excluded.status,
			    evaluated_at = now()
		`, sessionID, q.ID, selPtr, passed, awarded, status)
		if err != nil {
			return err
		}
	}
	return nil
}

func (a *App) handleFacultyGradeSession(w http.ResponseWriter, r *http.Request) {
	sessionID := chi.URLParam(r, "sessionID")
	var examID string
	var rawAnswers []byte
	err := a.DB.QueryRow(r.Context(), `
		select exam_id, answers_json from exam_sessions where id = $1::uuid
	`, sessionID).Scan(&examID, &rawAnswers)
	if err != nil {
		if isInvalidUUID(err) || errors.Is(err, pgx.ErrNoRows) {
			http.Error(w, "session not found", http.StatusNotFound)
			return
		}
		http.Error(w, "failed to load session", http.StatusInternalServerError)
		return
	}

	var answers map[string]answerPayloadEntry
	_ = json.Unmarshal(rawAnswers, &answers)

	questions, err := a.loadQuestionsForFaculty(r.Context(), examID)
	if err != nil {
		http.Error(w, "failed to load exam questions", http.StatusInternalServerError)
		return
	}

	type resultDTO struct {
		QuestionID   string  `json:"question_id"`
		Title        string  `json:"title"`
		Type         string  `json:"type"`
		PassedTests  int     `json:"passed_tests"`
		TotalTests   int     `json:"total_tests"`
		ScoreAwarded float64 `json:"score_awarded"`
		MaxPoints    int     `json:"max_points"`
		Status       string  `json:"status"`
	}

	totalScore := 0.0
	maxScore := 0.0
	results := make([]resultDTO, 0, len(questions))

	for _, q := range questions {
		maxScore += float64(q.Points)
		entry := answers[q.ID]

		if q.Type == "MCQ" {
			selected := strings.TrimSpace(entry.SelectedOptionID)
			var correctID string
			for _, opt := range q.Options {
				if opt.IsCorrect {
					correctID = opt.ID
					break
				}
			}
			passed := 0
			awarded := 0.0
			status := "UNANSWERED"
			if selected != "" {
				if selected == correctID {
					passed = 1
					awarded = float64(q.Points)
					status = "CORRECT"
				} else {
					status = "INCORRECT"
				}
			}
			var selPtr *string
			if selected != "" {
				selPtr = &selected
			}
			_, _ = a.DB.Exec(r.Context(), `
				insert into submission_results (session_id, question_id, selected_option_id, passed_tests, total_tests, score_awarded, status, evaluated_at)
				values ($1::uuid, $2::uuid, $3::uuid, $4, 1, $5, $6, now())
				on conflict (session_id, question_id) do update
				set selected_option_id = excluded.selected_option_id,
				    passed_tests = excluded.passed_tests,
				    total_tests = excluded.total_tests,
				    score_awarded = excluded.score_awarded,
				    status = excluded.status,
				    evaluated_at = now()
			`, sessionID, q.ID, selPtr, passed, awarded, status)

			totalScore += awarded
			results = append(results, resultDTO{
				QuestionID: q.ID, Title: q.Title, Type: q.Type,
				PassedTests: passed, TotalTests: 1, ScoreAwarded: awarded, MaxPoints: q.Points, Status: status,
			})
			continue
		}

		// CODING question evaluation against ALL test cases (public + hidden)
		langID := entry.LanguageID
		if !allowedLanguageIDs[langID] {
			langID = q.DefaultLanguageID
		}
		code := entry.Code
		if strings.TrimSpace(code) == "" || len(q.TestCases) == 0 {
			status := "UNANSWERED"
			if len(q.TestCases) == 0 {
				status = "NO_TESTS"
			}
			results = append(results, resultDTO{
				QuestionID: q.ID, Title: q.Title, Type: q.Type,
				PassedTests: 0, TotalTests: len(q.TestCases), ScoreAwarded: 0, MaxPoints: q.Points, Status: status,
			})
			continue
		}

		passedCount := 0
		awarded := 0.0
		totalCasePts := 0
		for _, tc := range q.TestCases {
			totalCasePts += tc.Points
		}

		type detailItem struct {
			TestCaseID string `json:"test_case_id"`
			IsHidden   bool   `json:"is_hidden"`
			Passed     bool   `json:"passed"`
			Status     string `json:"status"`
			Actual     string `json:"actual"`
			Expected   string `json:"expected"`
		}
		details := make([]detailItem, 0, len(q.TestCases))

		for _, tc := range q.TestCases {
			res, _, runErr := a.executeOnJudge0(r.Context(), code, langID, tc.Input)
			if runErr != nil {
				details = append(details, detailItem{TestCaseID: tc.ID, IsHidden: tc.IsHidden, Status: "ERROR", Expected: tc.ExpectedOutput})
				continue
			}
			actual := normalizeOutput(ptrStr(res.Stdout))
			expected := normalizeOutput(tc.ExpectedOutput)
			ok := res.Status.ID == 3 && actual == expected
			statusLabel := res.Status.Description
			if ok {
				passedCount++
				statusLabel = "Passed"
				if totalCasePts > 0 {
					awarded += float64(tc.Points) * (float64(q.Points) / float64(totalCasePts))
				}
			} else if res.Status.ID == 3 {
				statusLabel = "Wrong Answer"
			}
			details = append(details, detailItem{
				TestCaseID: tc.ID, IsHidden: tc.IsHidden, Passed: ok,
				Status: statusLabel, Actual: actual, Expected: tc.ExpectedOutput,
			})
		}
		if totalCasePts == 0 && len(q.TestCases) > 0 {
			awarded = float64(q.Points) * (float64(passedCount) / float64(len(q.TestCases)))
		}

		status := "WRONG_ANSWER"
		if passedCount == len(q.TestCases) {
			status = "ACCEPTED"
		} else if passedCount > 0 {
			status = "PARTIAL"
		}
		detailsBytes, _ := json.Marshal(details)

		_, _ = a.DB.Exec(r.Context(), `
			insert into submission_results (session_id, question_id, language_id, submitted_code, passed_tests, total_tests, score_awarded, status, details_json, evaluated_at)
			values ($1::uuid, $2::uuid, $3, $4, $5, $6, $7, $8, $9::jsonb, now())
			on conflict (session_id, question_id) do update
			set language_id = excluded.language_id,
			    submitted_code = excluded.submitted_code,
			    passed_tests = excluded.passed_tests,
			    total_tests = excluded.total_tests,
			    score_awarded = excluded.score_awarded,
			    status = excluded.status,
			    details_json = excluded.details_json,
			    evaluated_at = now()
		`, sessionID, q.ID, langID, code, passedCount, len(q.TestCases), awarded, status, detailsBytes)

		totalScore += awarded
		results = append(results, resultDTO{
			QuestionID: q.ID, Title: q.Title, Type: q.Type,
			PassedTests: passedCount, TotalTests: len(q.TestCases), ScoreAwarded: awarded, MaxPoints: q.Points, Status: status,
		})
	}

	_, _ = a.DB.Exec(r.Context(), `
		update exam_sessions set score = $2, max_score = $3, updated_at = now() where id = $1::uuid
	`, sessionID, totalScore, maxScore)

	writeJSON(w, http.StatusOK, map[string]any{
		"session_id": sessionID,
		"score":      totalScore,
		"max_score":  maxScore,
		"results":    results,
	})
}

func (a *App) handleFacultyListAuditLogs(w http.ResponseWriter, r *http.Request) {
	examID := chi.URLParam(r, "examID")
	rows, err := a.DB.Query(r.Context(), `
		select l.id, s.roll_number, coalesce(q.title, ''), l.prompt, l.response, l.created_at
		from ai_audit_logs l
		join exam_sessions s on s.id = l.session_id
		left join questions q on q.id = l.question_id
		where s.exam_id = $1::uuid
		order by l.id desc
		limit 200
	`, examID)
	if err != nil {
		http.Error(w, "failed to load audit logs", http.StatusInternalServerError)
		return
	}
	defer rows.Close()

	type auditRow struct {
		ID            int64     `json:"id"`
		RollNumber    string    `json:"roll_number"`
		QuestionTitle string    `json:"question_title"`
		Prompt        string    `json:"prompt"`
		Response      string    `json:"response"`
		CreatedAt     time.Time `json:"created_at"`
	}

	logs := make([]auditRow, 0)
	for rows.Next() {
		var l auditRow
		if err := rows.Scan(&l.ID, &l.RollNumber, &l.QuestionTitle, &l.Prompt, &l.Response, &l.CreatedAt); err != nil {
			http.Error(w, "failed to scan audit log", http.StatusInternalServerError)
			return
		}
		logs = append(logs, l)
	}
	writeJSON(w, http.StatusOK, logs)
}
