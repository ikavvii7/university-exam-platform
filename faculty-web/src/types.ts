export type QuestionType = "CODING" | "MCQ";
export type ExamStatus = "DRAFT" | "PUBLISHED" | "CLOSED";

export interface MCQOption {
  id?: string;
  order_index: number;
  label: string;
  body: string;
  is_correct?: boolean;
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

export interface ExamSummary {
  id: string;
  code: string;
  title: string;
  description: string;
  is_graded: boolean;
  status: ExamStatus;
  duration_minutes: number;
  max_ai_prompts: number;
  allowed_language_ids?: number[];
  shuffle_questions?: boolean;
  shuffle_options?: boolean;
  starts_at: string | null;
  ends_at: string | null;
  question_count: number;
  session_count: number;
  active_count: number;
  submitted_count: number;
  total_ai_prompts: number;
  avg_score: number | null;
  total_points: number;
  created_at: string;
  updated_at: string;
}

export interface AnswerEntry {
  code: string;
  language_id: number;
  selected_option_id?: string;
}

export type AnswersMap = Record<string, AnswerEntry>;

export interface FacultySession {
  id: string;
  roll_number: string;
  client_ip: string;
  windows_user: string;
  status: "IN_PROGRESS" | "SUBMITTED";
  ai_prompts_used: number;
  score: number | null;
  max_score: number | null;
  started_at: string;
  submitted_at: string | null;
  updated_at: string;
  answers: AnswersMap;
}

export interface GradeResult {
  session_id: string;
  score: number;
  max_score: number;
  results: {
    question_id: string;
    title: string;
    type: QuestionType;
    passed_tests: number;
    total_tests: number;
    score_awarded: number;
    max_points: number;
    status: string;
  }[];
}

export interface AuditLog {
  id: number;
  roll_number: string;
  question_title: string;
  prompt: string;
  response: string;
  created_at: string;
}

export interface GeneratedQuestionDraft {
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

export interface LanguageOption {
  id: number;
  label: string;
}

export const LANGUAGES: LanguageOption[] = [
  { id: 71, label: "Python 3" },
  { id: 54, label: "C++ (GCC)" },
  { id: 50, label: "C (GCC)" },
  { id: 62, label: "Java" },
  { id: 63, label: "JavaScript (Node)" },
];

export function getLang(id: number): LanguageOption {
  return LANGUAGES.find((l) => l.id === id) || LANGUAGES[0];
}

export function formatDateTime(iso?: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}
