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

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

async function parseError(res: Response): Promise<string> {
  const text = (await res.text()).trim();
  if (!text) return `Request failed (${res.status})`;
  const ct = res.headers.get("content-type") || "";
  if (ct.includes("json") || text.startsWith("{")) {
    try {
      const parsed = JSON.parse(text) as { detail?: string; title?: string; error?: string };
      if (parsed.detail) return parsed.detail;
      if (parsed.error) return parsed.error;
      if (parsed.title) return parsed.title;
    } catch {
      // Fall through to raw text
    }
  }
  return text;
}

async function facultyFetch(
  path: string,
  opts: RequestInit & { timeoutMs?: number; retries?: number; skipRefresh?: boolean } = {},
): Promise<Response> {
  const { timeoutMs = 15000, retries = 0, skipRefresh = false, ...init } = opts;

  const exec = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(`${API_BASE}${path}`, {
        ...init,
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(init.headers || {}),
        },
        signal: controller.signal,
      });
    } finally {
      window.clearTimeout(timer);
    }
  };

  let res: Response | null = null;
  let lastErr: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      res = await exec();
      if ((res.status === 502 || res.status === 503 || res.status === 504) && attempt < retries) {
        await new Promise((r) => window.setTimeout(r, 250 * Math.pow(2, attempt)));
        continue;
      }
      break;
    } catch (err) {
      lastErr = err;
      if (attempt >= retries) throw err;
      await new Promise((r) => window.setTimeout(r, 250 * Math.pow(2, attempt)));
    }
  }
  if (!res) throw lastErr instanceof Error ? lastErr : new Error("Network failure");

  // Transparently rotate access cookie once if expired.
  if (res.status === 401 && !skipRefresh) {
    const refreshed = await fetch(`${API_BASE}/faculty/auth/refresh`, {
      method: "POST",
      credentials: "include",
    });
    if (refreshed.ok) {
      return exec();
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("uep:auth-expired"));
    }
  }
  return res;
}

export async function facultyAuthLogin(accessKey: string): Promise<void> {
  const res = await facultyFetch("/faculty/auth/login", {
    method: "POST",
    body: JSON.stringify({ access_key: accessKey }),
    skipRefresh: true,
  });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyAuthLogout(): Promise<void> {
  await facultyFetch("/faculty/auth/logout", {
    method: "POST",
    skipRefresh: true,
  }).catch(() => {});
}

export async function facultyCheckSession(): Promise<boolean> {
  try {
    const res = await facultyFetch("/faculty/auth/check", { retries: 1 });
    return res.ok;
  } catch {
    return false;
  }
}

export async function facultyListExams(): Promise<ExamSummary[]> {
  const res = await facultyFetch("/faculty/exams", { retries: 1 });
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
  shuffle_questions: boolean;
  shuffle_options: boolean;
  starts_at: string | null;
  ends_at: string | null;
}

export async function facultyCreateExam(payload: ExamPayload): Promise<ExamSummary> {
  const res = await facultyFetch("/faculty/exams", {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyUpdateExam(examId: string, payload: ExamPayload): Promise<ExamSummary> {
  const res = await facultyFetch(`/faculty/exams/${examId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyDeleteExam(examId: string): Promise<void> {
  const res = await facultyFetch(`/faculty/exams/${examId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyListQuestions(examId: string): Promise<Question[]> {
  const res = await facultyFetch(`/faculty/exams/${examId}/questions`, { retries: 1 });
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

export async function facultyCreateQuestion(examId: string, payload: QuestionPayload): Promise<Question> {
  const res = await facultyFetch(`/faculty/exams/${examId}/questions`, {
    method: "POST",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyUpdateQuestion(questionId: string, payload: QuestionPayload): Promise<Question> {
  const res = await facultyFetch(`/faculty/questions/${questionId}`, {
    method: "PUT",
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyDeleteQuestion(questionId: string): Promise<void> {
  const res = await facultyFetch(`/faculty/questions/${questionId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyGenerateQuestions(payload: {
  exam_id?: string;
  topic: string;
  type: "CODING" | "MCQ" | "MIXED";
  difficulty: "EASY" | "MEDIUM" | "HARD";
  count: number;
  test_cases_count?: number;
  default_language_id: number;
}): Promise<{ model: string; questions: GeneratedQuestionDraft[] }> {
  const res = await facultyFetch("/faculty/ai/generate-questions", {
    method: "POST",
    body: JSON.stringify(payload),
    timeoutMs: 90000,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyListSessions(
  examId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<PaginatedResponse<FacultySession>> {
  const params = new URLSearchParams({
    limit: String(opts.limit ?? 50),
    offset: String(opts.offset ?? 0),
  });
  const res = await facultyFetch(`/faculty/exams/${examId}/sessions?${params}`, { retries: 1 });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyUnlockSession(sessionId: string): Promise<void> {
  const res = await facultyFetch(`/faculty/sessions/${sessionId}`, { method: "DELETE" });
  if (!res.ok) throw new Error(await parseError(res));
}

export async function facultyGradeSession(sessionId: string): Promise<GradeResult> {
  const res = await facultyFetch(`/faculty/sessions/${sessionId}/grade`, {
    method: "POST",
    timeoutMs: 90000,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function facultyListAuditLogs(
  examId: string,
  opts: { limit?: number; offset?: number; q?: string } = {},
): Promise<PaginatedResponse<AuditLog>> {
  const params = new URLSearchParams({
    limit: String(opts.limit ?? 50),
    offset: String(opts.offset ?? 0),
  });
  if (opts.q?.trim()) params.set("q", opts.q.trim());
  const res = await facultyFetch(`/faculty/exams/${examId}/audit-logs?${params}`, { retries: 1 });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}
