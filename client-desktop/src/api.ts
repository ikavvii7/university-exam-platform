import type { AnswersMap, ExamPreviewResponse, LoginResponse, RunResult, RunTestsResponse } from "./types";

const API_BASE = "http://localhost:8080/api/v1";

async function parseError(res: Response): Promise<string> {
  const text = await res.text();
  return text.trim() || `Request failed (${res.status})`;
}

export async function previewExam(payload: {
  exam_id: string;
  roll_number: string;
  windows_user: string;
}): Promise<ExamPreviewResponse> {
  const res = await fetch(`${API_BASE}/exam/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function studentLogin(payload: {
  exam_id: string;
  roll_number: string;
  windows_user: string;
}): Promise<LoginResponse> {
  const res = await fetch(`${API_BASE}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function saveStudentAnswers(session_id: string, answers: AnswersMap): Promise<{ saved_at: string }> {
  const res = await fetch(`${API_BASE}/answers/save`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id, answers }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function submitStudentExam(
  session_id: string,
  answers: AnswersMap,
): Promise<{ status: string; submitted_at: string }> {
  const res = await fetch(`${API_BASE}/exam/submit`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ session_id, answers }),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function runStudentCode(payload: {
  session_id: string;
  source_code: string;
  language_id: number;
  stdin: string;
}): Promise<RunResult> {
  const res = await fetch(`${API_BASE}/code/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Server error (${res.status}): ${text}`);
  return JSON.parse(text) as RunResult;
}

export async function runPublicTests(payload: {
  session_id: string;
  question_id: string;
  source_code: string;
  language_id: number;
}): Promise<RunTestsResponse> {
  const res = await fetch(`${API_BASE}/code/run-tests`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function askAIHint(payload: {
  session_id: string;
  question_id?: string;
  question?: string;
  prompt: string;
  code: string;
}): Promise<{
  id?: number;
  question_id?: string | null;
  model?: string;
  message?: { content: string };
  created_at?: string;
  ai_prompts_used?: number;
  max_ai_prompts?: number;
}> {
  const res = await fetch(`${API_BASE}/ai/hint`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}
