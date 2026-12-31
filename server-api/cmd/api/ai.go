package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"strings"
	"time"
)

func (a *App) aiClient() *http.Client {
	if a.AIHTTPClient != nil {
		return a.AIHTTPClient
	}
	return a.HTTPClient
}

func (a *App) doAIHTTP(ctx context.Context, buildReq func(context.Context) (*http.Request, error), provider string) ([]byte, int, string, error) {
	var respBytes []byte
	var statusCode = http.StatusBadGateway
	var clientMsg = "AI engine offline"

	run := func(callCtx context.Context) error {
		const maxAttempts = 2
		for attempt := 0; attempt < maxAttempts; attempt++ {
			outReq, err := buildReq(callCtx)
			if err != nil {
				statusCode = http.StatusInternalServerError
				clientMsg = "failed to create AI request"
				return err
			}
			resp, err := a.aiClient().Do(outReq)
			if err != nil {
				if attempt+1 < maxAttempts && !errors.Is(err, context.Canceled) {
					if sleepErr := sleepWithContext(callCtx, jitterDuration(250*time.Millisecond, attempt)); sleepErr != nil {
						return sleepErr
					}
					continue
				}
				statusCode = http.StatusBadGateway
				clientMsg = "AI engine offline"
				return err
			}
			body, readErr := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
			_ = resp.Body.Close()
			if readErr != nil {
				statusCode = http.StatusBadGateway
				clientMsg = "failed to read AI response"
				return readErr
			}
			if resp.StatusCode >= 200 && resp.StatusCode < 300 {
				respBytes = body
				statusCode = http.StatusOK
				clientMsg = ""
				return nil
			}
			if isTransientStatus(resp.StatusCode) && attempt+1 < maxAttempts {
				slog.Warn("ai transient non-2xx; retrying", "provider", provider, "status", resp.StatusCode, "attempt", attempt+1)
				if sleepErr := sleepWithContext(callCtx, jitterDuration(300*time.Millisecond, attempt)); sleepErr != nil {
					return sleepErr
				}
				continue
			}
			slog.Error("ai provider returned non-2xx", "provider", provider, "status", resp.StatusCode, "body", string(body))
			statusCode = http.StatusBadGateway
			clientMsg = "AI engine error"
			return errors.New(provider + " non-2xx response")
		}
		return errors.New("ai request exhausted retries")
	}

	var err error
	if a.AIBreaker != nil {
		err = a.AIBreaker.Execute(ctx, run)
		if errors.Is(err, errCircuitOpen) {
			return nil, http.StatusServiceUnavailable, "AI assistant temporarily unavailable; please try again shortly.", err
		}
		if errors.Is(err, errBulkheadFull) {
			return nil, http.StatusTooManyRequests, "AI assistant is busy; please retry in a moment.", err
		}
	} else {
		err = run(ctx)
	}
	return respBytes, statusCode, clientMsg, err
}

func (a *App) callLLM(ctx context.Context, messages []map[string]string) (string, string, int, string, error) {
	switch a.AIProvider {
	case "openrouter":
		return a.callOpenRouter(ctx, messages)
	case "ollama":
		return a.callOllama(ctx, messages)
	default:
		return "", "", http.StatusServiceUnavailable, "AI provider misconfigured", errors.New("unsupported ai provider")
	}
}

func (a *App) callAIHint(ctx context.Context, question, code, prompt string, history []AIHistoryItem) (string, string, int, string, error) {
	messages := make([]map[string]string, 0, 2+len(history)*2)
	messages = append(messages, map[string]string{
		"role":    "system",
		"content": aiHintSystemPrompt,
	})

	for _, turn := range history {
		messages = append(messages,
			map[string]string{"role": "user", "content": turn.Prompt},
			map[string]string{"role": "assistant", "content": turn.Response},
		)
	}

	var userContent strings.Builder
	if q := strings.TrimSpace(question); q != "" {
		userContent.WriteString("Exam question:\n")
		userContent.WriteString(q)
		userContent.WriteString("\n\n")
	}
	userContent.WriteString("Student code:\n")
	userContent.WriteString(code)
	userContent.WriteString("\n\nStudent ask: ")
	userContent.WriteString(prompt)

	messages = append(messages, map[string]string{
		"role":    "user",
		"content": userContent.String(),
	})

	return a.callLLM(ctx, messages)
}

func (a *App) callOpenRouter(ctx context.Context, messages []map[string]string) (string, string, int, string, error) {
	if a.OpenRouterAPIKey == "" {
		return "", "", http.StatusServiceUnavailable, "OpenRouter API key not configured", errors.New("missing OPENROUTER_API_KEY")
	}

	reqBody, err := json.Marshal(map[string]any{
		"model":    a.OpenRouterModel,
		"messages": messages,
	})
	if err != nil {
		return "", "", http.StatusInternalServerError, "failed to encode AI request", err
	}

	respBytes, statusCode, clientMsg, err := a.doAIHTTP(ctx, func(callCtx context.Context) (*http.Request, error) {
		outReq, reqErr := http.NewRequestWithContext(callCtx, http.MethodPost, a.OpenRouterURL, bytes.NewReader(reqBody))
		if reqErr != nil {
			return nil, reqErr
		}
		outReq.Header.Set("Content-Type", "application/json")
		outReq.Header.Set("Authorization", "Bearer "+a.OpenRouterAPIKey)
		outReq.Header.Set("X-Title", "University Assessment Portal")
		return outReq, nil
	}, "openrouter")
	if err != nil {
		return "", "", statusCode, clientMsg, err
	}

	var orResp struct {
		Model   string `json:"model"`
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(respBytes, &orResp); err != nil {
		return "", "", http.StatusBadGateway, "invalid response from AI engine", err
	}
	if len(orResp.Choices) == 0 || strings.TrimSpace(orResp.Choices[0].Message.Content) == "" {
		return "", "", http.StatusBadGateway, "empty response from AI engine", errors.New("openrouter returned empty content")
	}

	chosenModel := orResp.Model
	if chosenModel == "" {
		chosenModel = a.OpenRouterModel
	}
	return orResp.Choices[0].Message.Content, chosenModel, http.StatusOK, "", nil
}

func (a *App) callOllama(ctx context.Context, messages []map[string]string) (string, string, int, string, error) {
	reqBody, err := json.Marshal(map[string]any{
		"model":    a.OllamaModel,
		"stream":   false,
		"messages": messages,
	})
	if err != nil {
		return "", "", http.StatusInternalServerError, "failed to encode AI request", err
	}

	respBytes, statusCode, clientMsg, err := a.doAIHTTP(ctx, func(callCtx context.Context) (*http.Request, error) {
		outReq, reqErr := http.NewRequestWithContext(callCtx, http.MethodPost, a.OllamaURL, bytes.NewReader(reqBody))
		if reqErr != nil {
			return nil, reqErr
		}
		outReq.Header.Set("Content-Type", "application/json")
		return outReq, nil
	}, "ollama")
	if err != nil {
		return "", "", statusCode, clientMsg, err
	}

	var ollamaResp struct {
		Model   string `json:"model"`
		Message struct {
			Content string `json:"content"`
		} `json:"message"`
	}
	if err := json.Unmarshal(respBytes, &ollamaResp); err != nil {
		return "", "", http.StatusBadGateway, "invalid response from AI engine", err
	}
	if strings.TrimSpace(ollamaResp.Message.Content) == "" {
		return "", "", http.StatusBadGateway, "empty response from AI engine", errors.New("ollama returned empty content")
	}

	chosenModel := ollamaResp.Model
	if chosenModel == "" {
		chosenModel = a.OllamaModel
	}
	return ollamaResp.Message.Content, chosenModel, http.StatusOK, "", nil
}

type GenerateQuestionsReq struct {
	ExamID            string   `json:"exam_id,omitempty"`
	Topic             string   `json:"topic"`
	Type              string   `json:"type"`       // CODING, MCQ, MIXED
	Difficulty        string   `json:"difficulty"` // EASY, MEDIUM, HARD
	Count             int      `json:"count"`
	TestCasesCount    int      `json:"test_cases_count"`
	DefaultLanguageID int      `json:"default_language_id"`
	ExistingQuestions []string `json:"-"`
}

type GeneratedQuestion struct {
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

func extractJSONPayload(raw string) string {
	s := strings.TrimSpace(raw)
	if idx := strings.Index(s, "```"); idx != -1 {
		s = s[idx+3:]
		if nl := strings.Index(s, "\n"); nl != -1 {
			s = s[nl+1:]
		}
		if end := strings.LastIndex(s, "```"); end != -1 {
			s = s[:end]
		}
		s = strings.TrimSpace(s)
	}
	start := strings.Index(s, "{")
	end := strings.LastIndex(s, "}")
	if start != -1 && end > start {
		return s[start : end+1]
	}
	return s
}

type rawGeneratedQuestion struct {
	Type              string         `json:"type"`
	Title             string         `json:"title"`
	Prompt            string         `json:"prompt"`
	Question          string         `json:"question"`
	Statement         string         `json:"statement"`
	StarterCode       string         `json:"starter_code"`
	DefaultLanguageID int            `json:"default_language_id"`
	SampleInput       string         `json:"sample_input"`
	SampleOutput      string         `json:"sample_output"`
	Points            int            `json:"points"`
	Options           []MCQOptionDTO `json:"options"`
	TestCases         []TestCaseDTO  `json:"test_cases"`
}

func parseGeneratedQuestionsJSON(raw string, defaultLangID int) ([]GeneratedQuestion, error) {
	cleaned := extractJSONPayload(raw)
	var parsed struct {
		Questions []rawGeneratedQuestion `json:"questions"`
	}
	if err := json.Unmarshal([]byte(cleaned), &parsed); err != nil {
		return nil, fmt.Errorf("failed to parse generated JSON: %w", err)
	}

	labels := []string{"A", "B", "C", "D", "E", "F"}
	out := make([]GeneratedQuestion, 0, len(parsed.Questions))
	for _, rq := range parsed.Questions {
		qType := strings.ToUpper(strings.TrimSpace(rq.Type))
		if qType != "MCQ" {
			qType = "CODING"
		}
		prompt := strings.TrimSpace(rq.Prompt)
		if prompt == "" {
			prompt = strings.TrimSpace(rq.Question)
		}
		if prompt == "" {
			prompt = strings.TrimSpace(rq.Statement)
		}
		title := strings.TrimSpace(rq.Title)
		if title == "" || prompt == "" {
			continue
		}

		q := GeneratedQuestion{
			Type:              qType,
			Title:             title,
			Prompt:            prompt,
			StarterCode:       rq.StarterCode,
			DefaultLanguageID: rq.DefaultLanguageID,
			SampleInput:       rq.SampleInput,
			SampleOutput:      rq.SampleOutput,
			Points:            rq.Points,
			Options:           rq.Options,
			TestCases:         rq.TestCases,
		}
		if q.Points <= 0 {
			if q.Type == "MCQ" {
				q.Points = 5
			} else {
				q.Points = 10
			}
		}
		if !allowedLanguageIDs[q.DefaultLanguageID] {
			q.DefaultLanguageID = defaultLangID
		}
		if q.Type == "MCQ" {
			opts := make([]MCQOptionDTO, 0, len(q.Options))
			for j := range q.Options {
				body := strings.TrimSpace(q.Options[j].Body)
				if body == "" {
					continue
				}
				lbl := strings.TrimSpace(q.Options[j].Label)
				if lbl == "" && len(opts) < len(labels) {
					lbl = labels[len(opts)]
				}
				opts = append(opts, MCQOptionDTO{
					OrderIndex: len(opts) + 1,
					Label:      lbl,
					Body:       body,
					IsCorrect:  q.Options[j].IsCorrect,
				})
			}
			if len(opts) < 2 {
				continue
			}
			q.Options = opts
			q.TestCases = []TestCaseDTO{}
		} else {
			for j := range q.TestCases {
				q.TestCases[j].OrderIndex = j + 1
			}
			q.Options = []MCQOptionDTO{}
		}
		out = append(out, q)
	}
	if len(out) == 0 {
		return nil, errors.New("AI returned no usable questions (missing title, prompt, or MCQ options)")
	}
	return out, nil
}

func (a *App) generateQuestionsWithAI(ctx context.Context, req GenerateQuestionsReq) ([]GeneratedQuestion, string, error) {
	if req.TestCasesCount < 1 {
		req.TestCasesCount = 3
	}
	if req.TestCasesCount > 10 {
		req.TestCasesCount = 10
	}

	langName := "Python 3"
	switch req.DefaultLanguageID {
	case 50:
		langName = "C"
	case 54:
		langName = "C++"
	case 62:
		langName = "Java"
	case 63:
		langName = "JavaScript (Node.js)"
	}

	sysPrompt := `You are a university computer science exam author.
Return STRICT JSON only (no prose, no markdown fences) matching this schema:
{
  "questions": [
    {
      "type": "CODING" | "MCQ",
      "title": "REQUIRED short neutral title for BOTH MCQ and CODING",
      "prompt": "REQUIRED non-empty question text in Markdown for BOTH MCQ and CODING. For MCQ: write the complete question being asked. For CODING: write the problem statement with ## Task, ## Input Format, ## Output Format, and ## Constraints.",
      "starter_code": "Minimal starter comment/skeleton for CODING, empty string for MCQ",
      "default_language_id": 71,
      "sample_input": "Example stdin for CODING, empty string for MCQ",
      "sample_output": "Exact expected stdout for sample_input, empty string for MCQ",
      "points": 10,
      "options": [{"label": "A", "body": "...", "is_correct": false}, ...],
      "test_cases": [{"input": "...", "expected_output": "...", "is_hidden": false, "points": 5}, ...]
    }
  ]
}
Critical rules:
1. NEVER reveal the solution technique, algorithm, or data structure in the question "title" or in Markdown headings inside "prompt". Use neutral, scenario-based titles and generic headings like "## Task", "## Input Format", "## Output Format", "## Constraints".
   - Bad: "Balanced Parentheses using Stack", "Graph BFS Traversal", "Binary Search Lookup"
   - Good: "Bracket Validator", "Shortest Hop Order", "Sorted Inventory Query"
2. For MCQ: BOTH "title" and "prompt" MUST be non-empty! NEVER leave "prompt" empty on an MCQ. Put ONLY the question stem in "prompt" (do NOT repeat A/B/C/D choices inside "prompt" — options are shuffled at exam time and rendered from "options"). Include exactly 4 options labeled A, B, C, D with EXACTLY ONE option having "is_correct": true. Leave test_cases empty. Do NOT state the answer or underlying trick in the title or headings.
3. For CODING: include EXACTLY the requested number of accurate test_cases (1st with is_hidden: false matching sample_input/sample_output; remaining mostly is_hidden: true covering boundary and edge cases). Ensure test case points sum to question points. Leave options empty.
4. When existing exam questions are provided, DO NOT duplicate or closely paraphrase them — cover fresh, complementary scenarios and concepts.
5. Never include extra keys or trailing commas.`

	var existingBlock string
	if len(req.ExistingQuestions) > 0 {
		var sb strings.Builder
		sb.WriteString("\nExisting questions already in this assessment (do NOT duplicate or paraphrase):\n")
		for i, eq := range req.ExistingQuestions {
			sb.WriteString(fmt.Sprintf("%d. %s\n", i+1, eq))
		}
		existingBlock = sb.String()
	}

	var langLine string
	if req.Type == "MCQ" {
		langLine = ""
	} else {
		langLine = fmt.Sprintf(
			"Preferred coding language: %s (language_id=%d).\nTest cases per CODING question: %d.\n",
			langName, req.DefaultLanguageID, req.TestCasesCount,
		)
	}

	userPrompt := fmt.Sprintf(
		"Generate %d distinct university exam question(s).\nTopic / Syllabus: %s\nType: %s\nDifficulty: %s\n%s%sDouble-check every expected_output and correct MCQ answer before responding.",
		req.Count, req.Topic, req.Type, req.Difficulty, langLine, existingBlock,
	)

	raw, model, _, _, err := a.callLLM(ctx, []map[string]string{
		{"role": "system", "content": sysPrompt},
		{"role": "user", "content": userPrompt},
	})
	if err != nil {
		return nil, model, err
	}

	questions, err := parseGeneratedQuestionsJSON(raw, req.DefaultLanguageID)
	if err != nil {
		return nil, model, err
	}
	return questions, model, nil
}
