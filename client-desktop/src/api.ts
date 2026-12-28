import type { AnswersMap, ExamPreviewResponse, LoginResponse, RunResult, RunTestsResponse } from "./types";

const API_BASE =
  (import.meta.env.VITE_API_BASE as string | undefined) || "http://localhost:8080/api/v1";

interface RequestOptions extends RequestInit {
  timeoutMs?: number;
  retries?: number;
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

async function fetchWithRetry(url: string, opts: RequestOptions = {}): Promise<Response> {
  const { timeoutMs = 15000, retries = 0, signal: outerSignal, ...init } = opts;
  let lastErr: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), timeoutMs);
    const onOuterAbort = () => controller.abort();
    if (outerSignal) {
      if (outerSignal.aborted) {
        window.clearTimeout(timer);
        throw new DOMException("Aborted", "AbortError");
      }
      outerSignal.addEventListener("abort", onOuterAbort, { once: true });
    }

    try {
      const res = await fetch(url, { ...init, signal: controller.signal });
      const transient = res.status === 502 || res.status === 503 || res.status === 504;
      if (transient && attempt < retries) {
        await new Promise((r) => window.setTimeout(r, 250 * Math.pow(2, attempt)));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (outerSignal?.aborted || attempt >= retries) {
        throw err;
      }
      await new Promise((r) => window.setTimeout(r, 250 * Math.pow(2, attempt)));
    } finally {
      window.clearTimeout(timer);
      outerSignal?.removeEventListener("abort", onOuterAbort);
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error("Network request failed");
}

function authHeaders(token?: string, extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = { "Content-Type": "application/json", ...(extra || {}) };
  if (token) h.Authorization = `Bearer ${token}`;
  return h;
}

export async function previewExam(payload: {
  exam_id: string;
  roll_number: string;
  windows_user: string;
}): Promise<ExamPreviewResponse> {
  const res = await fetchWithRetry(`${API_BASE}/exam/preview`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 12000,
    retries: 1,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function studentLogin(payload: {
  exam_id: string;
  roll_number: string;
  windows_user: string;
}): Promise<LoginResponse> {
  const res = await fetchWithRetry(`${API_BASE}/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
    timeoutMs: 15000,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function saveStudentAnswers(
  session_id: string,
  answers: AnswersMap,
  token?: string,
): Promise<{ saved_at: string }> {
  const res = await fetchWithRetry(`${API_BASE}/answers/save`, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify({ session_id, answers }),
    timeoutMs: 10000,
    retries: 1,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function submitStudentExam(
  session_id: string,
  answers: AnswersMap,
  idempotencyKey: string,
  token?: string,
): Promise<{ status: string; submitted_at: string }> {
  const res = await fetchWithRetry(`${API_BASE}/exam/submit`, {
    method: "POST",
    headers: authHeaders(token, { "Idempotency-Key": idempotencyKey }),
    body: JSON.stringify({ session_id, answers }),
    timeoutMs: 20000,
    retries: 2,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function runStudentCode(
  payload: {
    session_id: string;
    source_code: string;
    language_id: number;
    stdin: string;
  },
  token?: string,
): Promise<RunResult> {
  const res = await fetchWithRetry(`${API_BASE}/code/run`, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(payload),
    timeoutMs: 60000,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`Server error (${res.status}): ${text}`);
  return JSON.parse(text) as RunResult;
}

export async function runPublicTests(
  payload: {
    session_id: string;
    question_id: string;
    source_code: string;
    language_id: number;
  },
  token?: string,
): Promise<RunTestsResponse> {
  const res = await fetchWithRetry(`${API_BASE}/code/run-tests`, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(payload),
    timeoutMs: 60000,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}

export async function askAIHint(
  payload: {
    session_id: string;
    question_id?: string;
    question?: string;
    prompt: string;
    code: string;
  },
  token?: string,
): Promise<{
  id?: number;
  question_id?: string | null;
  model?: string;
  message?: { content: string };
  created_at?: string;
  ai_prompts_used?: number;
  max_ai_prompts?: number;
}> {
  const res = await fetchWithRetry(`${API_BASE}/ai/hint`, {
    method: "POST",
    headers: authHeaders(token),
    body: JSON.stringify(payload),
    timeoutMs: 60000,
  });
  if (!res.ok) throw new Error(await parseError(res));
  return res.json();
}
