import type {
  AuditLog,
  ExamStatus,
  ExamSummary,
  FacultySession,
  GeneratedQuestionDraft,
  GradeResult,
  MCQOption,
  Question,
  QuestionType,
  TestCase,
} from "./types";

const API_BASE = (import.meta.env.VITE_API_BASE as string | undefined) || "http://localhost:8080/api/v1";

async function parseError(res: Response): Promise<string> {
  const text = await res.text();
  return text.trim() || `Request failed (${res.status})`;
}

function facultyHeaders(key: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-Faculty-Key": key,
  };
}

export async function verifyFacultyKey(key: string): Promise<boolean> {
  const res = await fetch(`${API_BASE}/faculty/auth/check`, {
    headers: facultyHeaders(key),
  });
  return res.ok;
}

export async function facultyListExams(key: string): Promise<ExamSummary[]> {
  const res = await fetch(`${API_BASE}/faculty/exams`, { headers: facultyHeaders(key) });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export interface ExamPayload {
  code: string;
  title: string;
  description: string;
  is_graded: boolean;
  status: ExamStatus;
  duration_minutes: number;
  max_ai_prompts: number;
  allowed_language_ids: number[];
  starts_at: string | null;
  ends_at: string | null;
}

export async function facultyCreateExam(key: string, payload: ExamPayload): Promise<ExamSummary> {
  const res = await fetch(`${API_BASE}/faculty/exams`, {
    method: "POST",
    headers: facultyHeaders(key),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyUpdateExam(key: string, examId: string, payload: ExamPayload): Promise<ExamSummary> {
  const res = await fetch(`${API_BASE}/faculty/exams/${examId}`, {
    method: "PUT",
    headers: facultyHeaders(key),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyDeleteExam(key: string, examId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/faculty/exams/${examId}`, {
    method: "DELETE",
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyListQuestions(key: string, examId: string): Promise<Question[]> {
  const res = await fetch(`${API_BASE}/faculty/exams/${examId}/questions`, {
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export interface QuestionPayload {
  order_index: number;
  type: QuestionType;
  title: string;
  prompt: string;
  starter_code: string;
  default_language_id: number;
  sample_input: string;
  sample_output: string;
  points: number;
  options: MCQOption[];
  test_cases: TestCase[];
}

export async function facultyCreateQuestion(key: string, examId: string, payload: QuestionPayload): Promise<Question> {
  const res = await fetch(`${API_BASE}/faculty/exams/${examId}/questions`, {
    method: "POST",
    headers: facultyHeaders(key),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyUpdateQuestion(
  key: string,
  questionId: string,
  payload: QuestionPayload,
): Promise<Question> {
  const res = await fetch(`${API_BASE}/faculty/questions/${questionId}`, {
    method: "PUT",
    headers: facultyHeaders(key),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyDeleteQuestion(key: string, questionId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/faculty/questions/${questionId}`, {
    method: "DELETE",
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyGenerateQuestions(
  key: string,
  payload: {
    topic: string;
    type: "CODING" | "MCQ" | "MIXED";
    difficulty: "EASY" | "MEDIUM" | "HARD";
    count: number;
    default_language_id: number;
  },
): Promise<{ model: string; questions: GeneratedQuestionDraft[] }> {
  const res = await fetch(`${API_BASE}/faculty/ai/generate-questions`, {
    method: "POST",
    headers: facultyHeaders(key),
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyListSessions(key: string, examId: string): Promise<FacultySession[]> {
  const res = await fetch(`${API_BASE}/faculty/exams/${examId}/sessions`, {
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyUnlockSession(key: string, sessionId: string): Promise<void> {
  const res = await fetch(`${API_BASE}/faculty/sessions/${sessionId}`, {
    method: "DELETE",
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyGradeSession(key: string, sessionId: string): Promise<GradeResult> {
  const res = await fetch(`${API_BASE}/faculty/sessions/${sessionId}/grade`, {
    method: "POST",
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyListAuditLogs(key: string, examId: string): Promise<AuditLog[]> {
  const res = await fetch(`${API_BASE}/faculty/exams/${examId}/audit-logs`, {
    headers: facultyHeaders(key),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}
