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
)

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

	outReq, err := http.NewRequestWithContext(ctx, http.MethodPost, a.OpenRouterURL, bytes.NewReader(reqBody))
	if err != nil {
		return "", "", http.StatusInternalServerError, "failed to create AI request", err
	}
	outReq.Header.Set("Content-Type", "application/json")
	outReq.Header.Set("Authorization", "Bearer "+a.OpenRouterAPIKey)
	outReq.Header.Set("X-Title", "University Assessment Portal")

	resp, err := a.HTTPClient.Do(outReq)
	if err != nil {
		return "", "", http.StatusBadGateway, "AI engine offline", err
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", http.StatusBadGateway, "failed to read AI response", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		slog.Error("openrouter returned non-2xx", "status", resp.StatusCode, "body", string(respBytes))
		return "", "", http.StatusBadGateway, "AI engine error", errors.New("openrouter non-2xx response")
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

	outReq, err := http.NewRequestWithContext(ctx, http.MethodPost, a.OllamaURL, bytes.NewReader(reqBody))
	if err != nil {
		return "", "", http.StatusInternalServerError, "failed to create AI request", err
	}
	outReq.Header.Set("Content-Type", "application/json")

	resp, err := a.HTTPClient.Do(outReq)
	if err != nil {
		return "", "", http.StatusBadGateway, "AI engine offline", err
	}
	defer resp.Body.Close()

	respBytes, err := io.ReadAll(resp.Body)
	if err != nil {
		return "", "", http.StatusBadGateway, "failed to read AI response", err
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		slog.Error("ollama returned non-2xx", "status", resp.StatusCode, "body", string(respBytes))
		return "", "", http.StatusBadGateway, "AI engine error", errors.New("ollama non-2xx response")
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
	Topic             string `json:"topic"`
	Type              string `json:"type"`       // CODING, MCQ, MIXED
	Difficulty        string `json:"difficulty"` // EASY, MEDIUM, HARD
	Count             int    `json:"count"`
	DefaultLanguageID int    `json:"default_language_id"`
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

func (a *App) generateQuestionsWithAI(ctx context.Context, req GenerateQuestionsReq) ([]GeneratedQuestion, string, error) {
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
      "title": "Short title",
      "prompt": "Clear problem statement with input/output format and constraints for CODING",
      "starter_code": "Minimal starter comment/skeleton for CODING, empty string for MCQ",
      "default_language_id": 71,
      "sample_input": "Example stdin for CODING, empty for MCQ",
      "sample_output": "Exact expected stdout for sample_input, empty for MCQ",
      "points": 10,
      "options": [{"label": "A", "body": "...", "is_correct": false}, ...],
      "test_cases": [{"input": "...", "expected_output": "...", "is_hidden": false, "points": 5}, ...]
    }
  ]
}
Rules:
- For MCQ: include exactly 4 options labeled A, B, C, D with EXACTLY ONE option having "is_correct": true. Leave test_cases empty.
- For CODING: include 3 accurate test_cases (1st with is_hidden: false matching sample_input/sample_output, 2nd and 3rd with is_hidden: true covering edge cases). Ensure test case points sum to question points. Leave options empty.
- Never include extra keys or trailing commas.`

	userPrompt := fmt.Sprintf(
		"Generate %d university exam question(s).\nTopic: %s\nType: %s\nDifficulty: %s\nPreferred coding language: %s (language_id=%d).\nDouble-check every expected_output and correct MCQ answer before responding.",
		req.Count, req.Topic, req.Type, req.Difficulty, langName, req.DefaultLanguageID,
	)

	raw, model, _, _, err := a.callLLM(ctx, []map[string]string{
		{"role": "system", "content": sysPrompt},
		{"role": "user", "content": userPrompt},
	})
	if err != nil {
		return nil, model, err
	}

	cleaned := extractJSONPayload(raw)
	var parsed struct {
		Questions []GeneratedQuestion `json:"questions"`
	}
	if err := json.Unmarshal([]byte(cleaned), &parsed); err != nil {
		return nil, model, fmt.Errorf("failed to parse generated JSON: %w", err)
	}

	labels := []string{"A", "B", "C", "D", "E", "F"}
	for i := range parsed.Questions {
		q := &parsed.Questions[i]
		q.Type = strings.ToUpper(strings.TrimSpace(q.Type))
		if q.Type != "MCQ" {
			q.Type = "CODING"
		}
		if q.Points <= 0 {
			if q.Type == "MCQ" {
				q.Points = 5
			} else {
				q.Points = 10
			}
		}
		if !allowedLanguageIDs[q.DefaultLanguageID] {
			q.DefaultLanguageID = req.DefaultLanguageID
		}
		if q.Type == "MCQ" {
			for j := range q.Options {
				q.Options[j].OrderIndex = j + 1
				if q.Options[j].Label == "" && j < len(labels) {
					q.Options[j].Label = labels[j]
				}
			}
			q.TestCases = []TestCaseDTO{}
		} else {
			for j := range q.TestCases {
				q.TestCases[j].OrderIndex = j + 1
			}
			q.Options = []MCQOptionDTO{}
		}
	}

	return parsed.Questions, model, nil
}
