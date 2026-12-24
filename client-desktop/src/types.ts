export type QuestionType = "CODING" | "MCQ";

export interface MCQOption {
  id?: string;
  order_index: number;
  label: string;
  body: string;
}

export interface TestCase {
  id?: string;
  order_index: number;
  input: string;
  expected_output: string;
  is_hidden: boolean;
  points: number;
}

export interface Question {
  id: string;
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

export interface AnswerEntry {
  code: string;
  language_id: number;
  selected_option_id?: string;
}

export type AnswersMap = Record<string, AnswerEntry>;

export interface AIHistoryItem {
  id: number;
  question_id?: string | null;
  prompt: string;
  response: string;
  created_at: string;
}

export interface ChatMessage {
  id: string;
  questionId?: string | null;
  role: "user" | "assistant" | "error";
  content: string;
  model?: string;
  timestamp?: string;
}

export interface ExamPreviewResponse {
  exam_id: string;
  exam_code: string;
  exam_title: string;
  exam_description: string;
  is_graded: boolean;
  status: string;
  schedule_state: "OPEN" | "UPCOMING" | "ENDED" | "CLOSED" | "DRAFT";
  kiosk_ok: boolean;
  required_kiosk: string;
  duration_minutes: number;
  max_ai_prompts: number;
  allowed_language_ids?: number[];
  starts_at: string | null;
  ends_at: string | null;
  server_now: string;
  coding_count: number;
  mcq_count: number;
  total_points: number;
  existing_session: {
    status: "IN_PROGRESS" | "SUBMITTED";
    started_at: string;
    deadline_at: string;
    ai_prompts_used: number;
    same_terminal: boolean;
    expired: boolean;
  } | null;
}

export interface LoginResponse {
  session_id: string;
  session_token?: string;
  exam_id: string;
  exam_code: string;
  exam_title: string;
  exam_description: string;
  is_graded: boolean;
  duration_minutes: number;
  starts_at: string | null;
  ends_at: string | null;
  started_at: string;
  deadline_at: string;
  server_now: string;
  max_ai_prompts: number;
  ai_prompts_used: number;
  allowed_language_ids?: number[];
  answers: AnswersMap;
  questions: Question[];
  ai_history: AIHistoryItem[];
}

export interface RunResult {
  stdout: string | null;
  stderr: string | null;
  compile_output: string | null;
  message: string | null;
  time: string | null;
  memory: number | null;
  status?: { id: number; description: string };
  error?: string;
}

export interface TestOutcome {
  test_case_id: string;
  passed: boolean;
  input: string;
  expected: string;
  actual: string;
  error?: string;
  status: string;
  time?: string;
}

export interface RunTestsResponse {
  passed: number;
  total: number;
  results: TestOutcome[];
}

export interface LanguageOption {
  id: number;
  label: string;
  monaco: string;
  comment: string;
}

export const LANGUAGES: LanguageOption[] = [
  { id: 71, label: "Python 3", monaco: "python", comment: "# Write your solution here.\n" },
  {
    id: 54,
    label: "C++ (GCC)",
    monaco: "cpp",
    comment: "#include <iostream>\nusing namespace std;\n\nint main() {\n    return 0;\n}\n",
  },
  {
    id: 50,
    label: "C (GCC)",
    monaco: "c",
    comment: "#include <stdio.h>\n\nint main(void) {\n    return 0;\n}\n",
  },
  {
    id: 62,
    label: "Java",
    monaco: "java",
    comment: "import java.util.*;\n\npublic class Main {\n    public static void main(String[] args) {\n    }\n}\n",
  },
  { id: 63, label: "JavaScript (Node)", monaco: "javascript", comment: "// Write your solution here.\n" },
];

export function getLang(id: number): LanguageOption {
  return LANGUAGES.find((l) => l.id === id) || LANGUAGES[0];
}

export function formatTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

export function formatCountdown(secondsLeft: number): string {
  const s = Math.max(0, Math.floor(secondsLeft));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  const pad = (n: number) => String(n).padStart(2, "0");
  return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}
