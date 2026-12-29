import { Editor, type OnMount } from "@monaco-editor/react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Clock,
  FlaskConical,
  PanelLeftClose,
  PanelLeftOpen,
  PanelRightClose,
  PanelRightOpen,
  Play,
  RotateCcw,
  Send,
  Sparkles,
  Terminal,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  askAIHint,
  runPublicTests,
  runStudentCode,
  saveStudentAnswers,
  submitStudentExam,
} from "../api";
import {
  formatCountdown,
  formatTime,
  getLang,
  LANGUAGES,
  type AIHistoryItem,
  type AnswerEntry,
  type AnswersMap,
  type ChatMessage,
  type LoginResponse,
  type Question,
  type RunResult,
  type RunTestsResponse,
} from "../types";
import { MarkdownText } from "./MarkdownText";
import { Modal } from "./Modal";
import { SplitHandle } from "./SplitHandles";
import type { ResolvedTheme } from "../theme";

const FALLBACK_QUESTION: Question = {
  id: "default-q1",
  order_index: 1,
  type: "CODING",
  title: "Sum of Two Integers",
  prompt: "Read two space-separated integers from standard input and print their sum on a single line.",
  starter_code: "# Write your solution here.\n",
  default_language_id: 71,
  sample_input: "4 7",
  sample_output: "11",
  points: 10,
  options: [],
  test_cases: [],
};

const QUICK_PROMPTS = [
  "Explain what this problem is asking.",
  "Check my current approach for errors.",
  "What edge cases should I consider?",
];

function historyToMessages(items: AIHistoryItem[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const item of items) {
    out.push({
      id: `u-${item.id}`,
      questionId: item.question_id ?? null,
      role: "user",
      content: item.prompt,
      timestamp: item.created_at,
    });
    out.push({
      id: `a-${item.id}`,
      questionId: item.question_id ?? null,
      role: "assistant",
      content: item.response,
      timestamp: item.created_at,
    });
  }
  return out;
}

function normalizeAnswers(raw: unknown, questions: Question[], allowedIds: number[]): AnswersMap {
  const result: AnswersMap = {};
  const fallbackLang = allowedIds[0] ?? 71;
  const pickLang = (candidate?: number) =>
    candidate && allowedIds.includes(candidate) ? candidate : fallbackLang;

  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  for (const q of questions) {
    const existing = obj[q.id];
    if (existing && typeof existing === "object") {
      const e = existing as Partial<AnswerEntry>;
      result[q.id] = {
        code: typeof e.code === "string" ? e.code : q.starter_code || "",
        language_id: pickLang(typeof e.language_id === "number" ? e.language_id : q.default_language_id),
        selected_option_id: typeof e.selected_option_id === "string" ? e.selected_option_id : undefined,
      };
    } else if (typeof existing === "string") {
      result[q.id] = { code: existing, language_id: pickLang(q.default_language_id) };
    } else {
      const langId = pickLang(q.default_language_id);
      result[q.id] = {
        code: q.type === "CODING" ? q.starter_code || getLang(langId).comment : "",
        language_id: langId,
      };
    }
  }
  return result;
}

interface StudentExamViewProps {
  session: LoginResponse;
  rollNumber: string;
  resolvedTheme: ResolvedTheme;
  fontScale: number;
  a11yControl: ReactNode;
  onExit: () => void;
}

const DEFAULT_LEFT_WIDTH = 340;
const DEFAULT_RIGHT_WIDTH = 330;
const DEFAULT_CONSOLE_HEIGHT = 215;

export function StudentExamView({
  session,
  rollNumber,
  resolvedTheme,
  fontScale,
  a11yControl,
  onExit,
}: StudentExamViewProps) {
  const loadedQuestions = useMemo(
    () => (session.questions?.length ? session.questions : [FALLBACK_QUESTION]),
    [session.questions],
  );

  // Server-synced clock offset eliminates client OS clock skew/tampering.
  const [clockOffsetMs] = useState(() => {
    const serverMs = session.server_now ? new Date(session.server_now).getTime() : NaN;
    return Number.isNaN(serverMs) ? 0 : serverMs - Date.now();
  });

  const [deadlineMs] = useState(() => {
    const serverDeadline = session.deadline_at ? new Date(session.deadline_at).getTime() : NaN;
    if (!Number.isNaN(serverDeadline) && (session.is_graded || serverDeadline > Date.now() + clockOffsetMs)) {
      return serverDeadline;
    }
    return Date.now() + clockOffsetMs + (session.duration_minutes || 60) * 60 * 1000;
  });

  const [secondsLeft, setSecondsLeft] = useState(() =>
    Math.max(0, Math.floor((deadlineMs - (Date.now() + clockOffsetMs)) / 1000)),
  );

  const allowedLanguages = useMemo(() => {
    const ids = session.allowed_language_ids;
    if (Array.isArray(ids) && ids.length > 0) {
      const filtered = LANGUAGES.filter((l) => ids.includes(l.id));
      if (filtered.length > 0) return filtered;
    }
    return LANGUAGES;
  }, [session.allowed_language_ids]);

  const allowedLanguageIds = useMemo(() => allowedLanguages.map((l) => l.id), [allowedLanguages]);

  const draftStorageKey = `uep_student_draft_v1:${session.session_id}`;
  const [activeIndex, setActiveIndex] = useState(0);
  const [answers, setAnswers] = useState<AnswersMap>(() => {
    const serverAnswers = normalizeAnswers(session.answers, loadedQuestions, allowedLanguageIds);
    try {
      const raw = localStorage.getItem(draftStorageKey);
      if (!raw) return serverAnswers;
      const localDraft = JSON.parse(raw) as Record<string, AnswerEntry>;
      return normalizeAnswers({ ...serverAnswers, ...localDraft }, loadedQuestions, allowedLanguageIds);
    } catch {
      return serverAnswers;
    }
  });
  const [saveState, setSaveState] = useState<"dirty" | "saving" | "saved" | "offline" | "error">("saved");
  const [isOnline, setIsOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const submitIdempotencyKeyRef = useRef(`submit-${session.session_id}-${Date.now()}`);
  const pendingSaveRef = useRef(false);
  const [lastSavedAt, setLastSavedAt] = useState(() =>
    new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
  );

  // Flexible split pane dimensions
  const [leftWidth, setLeftWidth] = useState(DEFAULT_LEFT_WIDTH);
  const [rightWidth, setRightWidth] = useState(DEFAULT_RIGHT_WIDTH);
  const [consoleHeight, setConsoleHeight] = useState(DEFAULT_CONSOLE_HEIGHT);
  const [leftCollapsed, setLeftCollapsed] = useState(false);
  const [rightCollapsed, setRightCollapsed] = useState(false);

  // Execution & Console
  const [stdin, setStdin] = useState("");
  const [consoleTab, setConsoleTab] = useState<"output" | "tests" | "stdin">("output");
  const [running, setRunning] = useState(false);
  const [runningTests, setRunningTests] = useState(false);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [testResults, setTestResults] = useState<RunTestsResponse | null>(null);

  // AI chat
  const [messages, setMessages] = useState<ChatMessage[]>(() =>
    Array.isArray(session.ai_history) ? historyToMessages(session.ai_history) : [],
  );
  const [aiInput, setAiInput] = useState("");
  const [askingAi, setAskingAi] = useState(false);
  const [aiPromptsUsed, setAiPromptsUsed] = useState(session.ai_prompts_used || 0);
  const [maxAiPrompts, setMaxAiPrompts] = useState(session.max_ai_prompts ?? 5);

  // Submit modal / completion
  const [showSubmitModal, setShowSubmitModal] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState("");
  const [submittedAt, setSubmittedAt] = useState<string | null>(null);

  const aiInputRef = useRef<HTMLTextAreaElement | null>(null);
  const chatEndRef = useRef<HTMLDivElement | null>(null);
  const autosaveTimerRef = useRef<number | null>(null);
  const answersRef = useRef<AnswersMap>(answers);
  const activeQuestionRef = useRef<Question>(loadedQuestions[0]);
  const stdinRef = useRef(stdin);
  const runningRef = useRef(false);
  const autoSubmitRef = useRef(false);

  const activeQuestion = loadedQuestions[activeIndex] || loadedQuestions[0];
  const activeAnswer: AnswerEntry = answers[activeQuestion.id] || {
    code: activeQuestion.starter_code || "",
    language_id: allowedLanguageIds.includes(activeQuestion.default_language_id)
      ? activeQuestion.default_language_id
      : allowedLanguageIds[0],
  };
  const activeLang = getLang(activeAnswer.language_id);
  const visibleMessages = useMemo(
    () => messages.filter((m) => m.questionId === activeQuestion.id || m.questionId == null),
    [messages, activeQuestion.id],
  );

  answersRef.current = answers;
  activeQuestionRef.current = activeQuestion;
  stdinRef.current = stdin;
  runningRef.current = running || runningTests;

  const isQuestionAttempted = useCallback(
    (q: Question): boolean => {
      const a = answers[q.id];
      if (!a) return false;
      if (q.type === "MCQ") return Boolean(a.selected_option_id);
      return a.code.trim() !== "" && a.code.trim() !== (q.starter_code || "").trim();
    },
    [answers],
  );

  const attemptedCount = useMemo(
    () => loadedQuestions.filter((q) => isQuestionAttempted(q)).length,
    [loadedQuestions, isQuestionAttempted],
  );

  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [visibleMessages.length, activeQuestion.id, askingAi]);

  useEffect(() => {
    if (activeQuestion.type === "CODING") {
      setStdin(activeQuestion.sample_input || "");
      setTestResults(null);
    }
  }, [activeQuestion.id, activeQuestion.type, activeQuestion.sample_input]);

  const persistAnswers = useCallback(
    async (override?: AnswersMap): Promise<boolean> => {
      if (typeof navigator !== "undefined" && !navigator.onLine) {
        pendingSaveRef.current = true;
        setSaveState("offline");
        return false;
      }
      setSaveState("saving");
      try {
        const res = await saveStudentAnswers(
          session.session_id,
          override ?? answersRef.current,
          session.session_token,
        );
        pendingSaveRef.current = false;
        setLastSavedAt(
          formatTime(res.saved_at) || new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }),
        );
        setSaveState("saved");
        return true;
      } catch {
        pendingSaveRef.current = true;
        setSaveState(typeof navigator !== "undefined" && !navigator.onLine ? "offline" : "error");
        return false;
      }
    },
    [session.session_id, session.session_token],
  );

  // Offline / reconnect sync listener: flush queued autosaves as soon as network returns.
  useEffect(() => {
    const onOnline = () => {
      setIsOnline(true);
      if (pendingSaveRef.current) {
        void persistAnswers();
      }
    };
    const onOffline = () => {
      setIsOnline(false);
      setSaveState("offline");
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, [persistAnswers]);

  const scheduleAutosave = useCallback(() => {
    setSaveState("dirty");
    if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    autosaveTimerRef.current = window.setTimeout(() => {
      autosaveTimerRef.current = null;
      void persistAnswers();
    }, 1200);
  }, [persistAnswers]);

  useEffect(() => {
    return () => {
      if (autosaveTimerRef.current !== null) window.clearTimeout(autosaveTimerRef.current);
    };
  }, []);

  // Auto-persist answer drafts locally so crashes/restarts never lose unsynced keystrokes.
  useEffect(() => {
    if (submittedAt) return;
    const t = window.setTimeout(() => {
      try {
        localStorage.setItem(draftStorageKey, JSON.stringify(answers));
      } catch {
        // Ignore storage quota errors
      }
    }, 300);
    return () => window.clearTimeout(t);
  }, [answers, draftStorageKey, submittedAt]);

  // Warn before closing/reloading when unsaved, offline, or failed-sync work exists.
  useEffect(() => {
    if (submittedAt) return;
    if (saveState !== "dirty" && saveState !== "offline" && saveState !== "error") return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [submittedAt, saveState]);

  const handleSubmitExam = useCallback(async () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    setSubmitting(true);
    setSubmitError("");
    try {
      const res = await submitStudentExam(
        session.session_id,
        answersRef.current,
        submitIdempotencyKeyRef.current,
        session.session_token,
      );
      try {
        localStorage.removeItem(draftStorageKey);
      } catch {}
      setShowSubmitModal(false);
      setSubmittedAt(res.submitted_at || new Date().toISOString());
    } catch (err: any) {
      setSubmitError(err.message || "Failed to submit assessment");
    } finally {
      setSubmitting(false);
    }
  }, [session.session_id, session.session_token]);

  // Disable copy/cut outside editable inputs & Monaco code editor during the exam.
  useEffect(() => {
    if (submittedAt) return;
    const isEditableTarget = (el: EventTarget | null): boolean => {
      if (!(el instanceof Element)) return false;
      return Boolean(el.closest(".monaco-editor, input, textarea"));
    };
    const blockCopy = (e: ClipboardEvent) => {
      if (!isEditableTarget(e.target)) {
        e.preventDefault();
      }
    };
    const blockInspect = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (
        e.key === "F12" ||
        (mod && e.shiftKey && (key === "i" || key === "j" || key === "c")) ||
        (mod && (key === "p" || key === "u"))
      ) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    document.addEventListener("copy", blockCopy);
    document.addEventListener("cut", blockCopy);
    document.addEventListener("keydown", blockInspect, true);
    return () => {
      document.removeEventListener("copy", blockCopy);
      document.removeEventListener("cut", blockCopy);
      document.removeEventListener("keydown", blockInspect, true);
    };
  }, [submittedAt]);

  // Server-synced countdown tick
  useEffect(() => {
    if (submittedAt) return;
    const id = window.setInterval(() => {
      const remaining = Math.max(0, Math.floor((deadlineMs - (Date.now() + clockOffsetMs)) / 1000));
      setSecondsLeft(remaining);
      if (session.is_graded && remaining === 0 && !autoSubmitRef.current) {
        autoSubmitRef.current = true;
        void handleSubmitExam();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [deadlineMs, clockOffsetMs, submittedAt, session.is_graded, handleSubmitExam]);

  const handleRunCode = useCallback(async () => {
    const q = activeQuestionRef.current;
    if (q.type !== "CODING" || runningRef.current) return;
    const entry = answersRef.current[q.id] || {
      code: q.starter_code || "",
      language_id: q.default_language_id || 71,
    };
    setRunning(true);
    setConsoleTab("output");
    setRunResult(null);
    try {
      const data = await runStudentCode(
        {
          session_id: session.session_id,
          source_code: entry.code,
          language_id: entry.language_id,
          stdin: stdinRef.current,
        },
        session.session_token,
      );
      setRunResult(data);
    } catch (err: any) {
      setRunResult({
        stdout: null,
        stderr: null,
        compile_output: null,
        message: null,
        time: null,
        memory: null,
        error: err.message || "Execution failed",
      });
    } finally {
      setRunning(false);
    }
  }, [session.session_id, session.session_token]);

  const handleRunSampleTests = useCallback(async () => {
    const q = activeQuestionRef.current;
    if (q.type !== "CODING" || runningRef.current || q.id === FALLBACK_QUESTION.id) return;
    const entry = answersRef.current[q.id] || {
      code: q.starter_code || "",
      language_id: q.default_language_id || 71,
    };
    setRunningTests(true);
    setConsoleTab("tests");
    setTestResults(null);
    try {
      const data = await runPublicTests(
        {
          session_id: session.session_id,
          question_id: q.id,
          source_code: entry.code,
          language_id: entry.language_id,
        },
        session.session_token,
      );
      setTestResults(data);
    } catch (err: any) {
      setConsoleTab("output");
      setRunResult({
        stdout: null,
        stderr: null,
        compile_output: null,
        message: null,
        time: null,
        memory: null,
        error: err.message || "Failed to run sample tests",
      });
    } finally {
      setRunningTests(false);
    }
  }, [session.session_id, session.session_token]);

  const handleRunCodeRef = useRef(handleRunCode);
  const persistRef = useRef(persistAnswers);
  handleRunCodeRef.current = handleRunCode;
  persistRef.current = persistAnswers;

  // Implicit keyboard shortcuts
  useEffect(() => {
    if (submittedAt) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key === "Enter") {
        e.preventDefault();
        void handleRunCodeRef.current();
        return;
      }
      if (mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (autosaveTimerRef.current !== null) {
          window.clearTimeout(autosaveTimerRef.current);
          autosaveTimerRef.current = null;
        }
        void persistRef.current();
        return;
      }
      if ((mod && e.key === "/") || (mod && e.shiftKey && e.key.toLowerCase() === "a")) {
        e.preventDefault();
        setRightCollapsed(false);
        window.setTimeout(() => aiInputRef.current?.focus(), 0);
        return;
      }
      if (e.altKey && e.key === "ArrowRight") {
        e.preventDefault();
        setActiveIndex((i) => Math.min(i + 1, loadedQuestions.length - 1));
        return;
      }
      if (e.altKey && e.key === "ArrowLeft") {
        e.preventDefault();
        setActiveIndex((i) => Math.max(i - 1, 0));
        return;
      }
      if (e.altKey && /^[1-9]$/.test(e.key)) {
        const idx = Number(e.key) - 1;
        if (idx < loadedQuestions.length) {
          e.preventDefault();
          setActiveIndex(idx);
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [submittedAt, loadedQuestions.length]);

  const handleEditorMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      void handleRunCodeRef.current();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      if (autosaveTimerRef.current !== null) {
        window.clearTimeout(autosaveTimerRef.current);
        autosaveTimerRef.current = null;
      }
      void persistRef.current();
    });
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Slash, () => {
      setRightCollapsed(false);
      window.setTimeout(() => aiInputRef.current?.focus(), 0);
    });
  };

  function updateCode(code: string) {
    setAnswers((prev) => ({
      ...prev,
      [activeQuestion.id]: { ...activeAnswer, code },
    }));
    scheduleAutosave();
  }

  function selectMCQOption(optionId: string) {
    setAnswers((prev) => ({
      ...prev,
      [activeQuestion.id]: { ...activeAnswer, selected_option_id: optionId },
    }));
    scheduleAutosave();
  }

  function updateLanguage(newLangId: number) {
    const prevLang = getLang(activeAnswer.language_id);
    const nextLang = getLang(newLangId);
    const untouched =
      activeAnswer.code.trim() === "" ||
      activeAnswer.code.trim() === (activeQuestion.starter_code || "").trim() ||
      activeAnswer.code.trim() === prevLang.comment.trim();
    const nextCode = untouched
      ? newLangId === (activeQuestion.default_language_id || 71)
        ? activeQuestion.starter_code || nextLang.comment
        : nextLang.comment
      : activeAnswer.code;
    setAnswers((prev) => ({
      ...prev,
      [activeQuestion.id]: { ...activeAnswer, language_id: newLangId, code: nextCode },
    }));
    scheduleAutosave();
  }

  function handleResetStarter() {
    const starter =
      activeAnswer.language_id === (activeQuestion.default_language_id || 71)
        ? activeQuestion.starter_code || activeLang.comment
        : activeLang.comment;
    setAnswers((prev) => ({
      ...prev,
      [activeQuestion.id]: { ...activeAnswer, code: starter },
    }));
    scheduleAutosave();
  }

  async function sendAI(text: string) {
    const promptText = text.trim();
    if (!promptText || askingAi || aiPromptsUsed >= maxAiPrompts) return;

    const qid = activeQuestion.id === FALLBACK_QUESTION.id ? null : activeQuestion.id;
    setMessages((prev) => [
      ...prev,
      {
        id: `u-local-${Date.now()}`,
        questionId: qid,
        role: "user",
        content: promptText,
        timestamp: new Date().toISOString(),
      },
    ]);
    setAiInput("");
    setAskingAi(true);

    try {
      const data = await askAIHint(
        {
          session_id: session.session_id,
          question_id: qid ?? undefined,
          question: `${activeQuestion.title}\n${activeQuestion.prompt}`,
          prompt: promptText,
          code: activeQuestion.type === "CODING" ? activeAnswer.code : "",
        },
        session.session_token,
      );
      setMessages((prev) => [
        ...prev,
        {
          id: `a-${data.id || Date.now()}`,
          questionId: data.question_id ?? qid,
          role: "assistant",
          content: data.message?.content || "",
          model: data.model,
          timestamp: data.created_at || new Date().toISOString(),
        },
      ]);
      if (typeof data.ai_prompts_used === "number") setAiPromptsUsed(data.ai_prompts_used);
      if (typeof data.max_ai_prompts === "number") setMaxAiPrompts(data.max_ai_prompts);
    } catch (err: any) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          questionId: qid,
          role: "error",
          content: err.message || "AI assistant unavailable",
          timestamp: new Date().toISOString(),
        },
      ]);
    } finally {
      setAskingAi(false);
    }
  }

  if (submittedAt) {
    return (
      <div className="center-screen">
        <div className="auth-card">
          <div className="brand-label">Assessment Complete</div>
          <h1>Submission Recorded</h1>
          <p className="auth-subtitle">
            Your responses for <strong>{session.exam_title}</strong> have been saved and locked.
          </p>
          <div className="stat-grid">
            <div className="stat-box">
              <span>Roll Number</span>
              <strong className="mono">{rollNumber}</strong>
            </div>
            <div className="stat-box">
              <span>Submitted</span>
              <strong>{formatTime(submittedAt)}</strong>
            </div>
            <div className="stat-box">
              <span>Attempted</span>
              <strong>
                {attemptedCount} / {loadedQuestions.length}
              </strong>
            </div>
            <div className="stat-box">
              <span>AI Hints Used</span>
              <strong>
                {aiPromptsUsed} / {maxAiPrompts}
              </strong>
            </div>
          </div>
          <button type="button" className="btn btn-lg btn-full" onClick={onExit}>
            Return to Sign In
          </button>
        </div>
      </div>
    );
  }

  const timerClass = secondsLeft <= 60 ? "timer-box danger" : secondsLeft <= 300 ? "timer-box warning" : "timer-box";
  const saveTagClass =
    saveState === "error"
      ? "tag tag-danger"
      : saveState === "offline" || !isOnline
        ? "tag tag-warning"
        : saveState === "saving" || saveState === "dirty"
          ? "tag tag-warning"
          : "tag tag-success";
  const saveLabel =
    !isOnline || saveState === "offline"
      ? "Offline · queued"
      : saveState === "saving"
        ? "Saving"
        : saveState === "dirty"
          ? "Unsaved"
          : saveState === "error"
            ? "Retry save"
            : lastSavedAt;

  const quotaReached = maxAiPrompts <= 0 || aiPromptsUsed >= maxAiPrompts;
  const quotaPct = maxAiPrompts > 0 ? Math.min(100, (aiPromptsUsed / maxAiPrompts) * 100) : 100;
  const publicTestsCount = activeQuestion.test_cases?.length || 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-section">
          <button
            type="button"
            className={`btn-icon${!leftCollapsed ? " active" : ""}`}
            onClick={() => setLeftCollapsed((v) => !v)}
            title={leftCollapsed ? "Show problem pane" : "Hide problem pane"}
            aria-label={leftCollapsed ? "Show problem pane" : "Hide problem pane"}
          >
            {leftCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
          <span className="divider-v" />
          <span className="topbar-title">{session.exam_title}</span>
          {session.exam_code && <span className="tag mono">{session.exam_code}</span>}
          <span className={session.is_graded ? "tag tag-danger" : "tag tag-accent"}>
            {session.is_graded ? "Graded" : "Practice"}
          </span>
          <span className="tag tag-plain mono">{rollNumber}</span>
        </div>

        <div className="topbar-section">
          <span className="tag tabular">
            {activeIndex + 1} / {loadedQuestions.length}
          </span>
          <span className={timerClass}>
            <Clock size={12} />
            {formatCountdown(secondsLeft)}
          </span>
        </div>

        <div className="topbar-section">
          <button
            type="button"
            className={saveTagClass}
            style={{ cursor: "pointer", height: 26 }}
            aria-live="polite"
            aria-busy={saveState === "saving"}
            onClick={() => void persistAnswers()}
            title={
              saveState === "error"
                ? "Last save failed. Click to retry."
                : !isOnline || saveState === "offline"
                  ? "Offline. Changes queued and will sync when reconnected."
                  : "Save answers"
            }
          >
            <Check size={11} />
            {saveLabel}
          </button>
          {a11yControl}
          <button
            type="button"
            className={`btn-icon${!rightCollapsed ? " active" : ""}`}
            onClick={() => setRightCollapsed((v) => !v)}
            title={rightCollapsed ? "Show assistant" : "Hide assistant"}
            aria-label={rightCollapsed ? "Show assistant" : "Hide assistant"}
          >
            {rightCollapsed ? <PanelRightOpen size={15} /> : <PanelRightClose size={15} />}
          </button>
          <button
            type="button"
            className="btn btn-danger-solid btn-sm"
            onClick={() => {
              setSubmitError("");
              setShowSubmitModal(true);
            }}
          >
            Submit
          </button>
        </div>
      </header>

      <div className="split-row">
        {!leftCollapsed && (
          <>
            <aside className="pane-surface" style={{ width: leftWidth, flexShrink: 0 }}>
              <div className="q-strip" role="tablist" aria-label="Questions">
                {loadedQuestions.map((q, idx) => (
                  <button
                    key={q.id}
                    type="button"
                    role="tab"
                    aria-selected={idx === activeIndex}
                    aria-label={`Question ${idx + 1}${isQuestionAttempted(q) ? ", attempted" : ""}`}
                    className={`q-pill${idx === activeIndex ? " active" : ""}${isQuestionAttempted(q) ? " attempted" : ""}`}
                    onClick={() => setActiveIndex(idx)}
                    onKeyDown={(e) => {
                      if (e.key === "ArrowRight") {
                        e.preventDefault();
                        const next = (idx + 1) % loadedQuestions.length;
                        setActiveIndex(next);
                        (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
                      } else if (e.key === "ArrowLeft") {
                        e.preventDefault();
                        const prev = (idx - 1 + loadedQuestions.length) % loadedQuestions.length;
                        setActiveIndex(prev);
                        (e.currentTarget.parentElement?.children[prev] as HTMLElement | undefined)?.focus();
                      }
                    }}
                  >
                    {idx + 1}
                  </button>
                ))}
              </div>

              <div className="problem-scroll">
                <div className="problem-title-row">
                  <h2>
                    {activeIndex + 1}. {activeQuestion.title}
                  </h2>
                  <span className="tag tag-accent">{activeQuestion.points} pts</span>
                </div>

                <div style={{ marginBottom: 14 }}>
                  <span className="tag">{activeQuestion.type === "MCQ" ? "MCQ" : "Coding"}</span>
                </div>

                <MarkdownText text={activeQuestion.prompt} />

                {activeQuestion.type === "CODING" && (activeQuestion.sample_input || activeQuestion.sample_output) && (
                  <>
                    <div className="io-block">
                      <div className="io-block-head">
                        <span>Sample Input</span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-sm"
                          style={{ height: 20, padding: "0 6px", fontSize: 11 }}
                          onClick={() => {
                            setStdin(activeQuestion.sample_input);
                            setConsoleTab("stdin");
                          }}
                        >
                          Use
                        </button>
                      </div>
                      <pre>{activeQuestion.sample_input || "(empty)"}</pre>
                    </div>
                    <div className="io-block">
                      <div className="io-block-head">
                        <span>Sample Output</span>
                      </div>
                      <pre>{activeQuestion.sample_output || "(empty)"}</pre>
                    </div>
                  </>
                )}
              </div>

              <div className="pane-footer">
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={activeIndex === 0}
                  onClick={() => setActiveIndex((i) => Math.max(0, i - 1))}
                >
                  <ChevronLeft size={13} /> Prev
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={activeIndex >= loadedQuestions.length - 1}
                  onClick={() => setActiveIndex((i) => Math.min(loadedQuestions.length - 1, i + 1))}
                >
                  Next <ChevronRight size={13} />
                </button>
              </div>
            </aside>
            <SplitHandle
              direction="x"
              onDelta={(d) => setLeftWidth((w) => Math.min(580, Math.max(220, w + d)))}
              onReset={() => setLeftWidth(DEFAULT_LEFT_WIDTH)}
            />
          </>
        )}

        <main className="split-col">
          {activeQuestion.type === "MCQ" ? (
            <div className="mcq-stage">
              <div className="mcq-card">
                <h3>Select one option</h3>
                <div className="mcq-options">
                  {(activeQuestion.options || []).map((opt) => {
                    const selected = activeAnswer.selected_option_id === opt.id;
                    return (
                      <button
                        key={opt.id || opt.label}
                        type="button"
                        className={`mcq-option${selected ? " selected" : ""}`}
                        onClick={() => opt.id && selectMCQOption(opt.id)}
                      >
                        <span className="mcq-label">{opt.label}</span>
                        <span className="mcq-body">{opt.body}</span>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="editor-toolbar">
                <div className="toolbar-group">
                  <select
                    className="select-sm"
                    value={activeAnswer.language_id}
                    onChange={(e) => updateLanguage(Number(e.target.value))}
                    aria-label="Programming language"
                  >
                    {allowedLanguages.map((lang) => (
                      <option key={lang.id} value={lang.id}>
                        {lang.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-icon"
                    onClick={handleResetStarter}
                    title="Reset starter code"
                    aria-label="Reset starter code"
                  >
                    <RotateCcw size={14} />
                  </button>
                </div>
                <div className="toolbar-group">
                  {publicTestsCount > 0 && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      aria-busy={runningTests}
                      onClick={() => void handleRunSampleTests()}
                      disabled={running || runningTests}
                    >
                      <FlaskConical size={13} />
                      {runningTests ? "Testing..." : `Tests (${publicTestsCount})`}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-success btn-sm"
                    aria-busy={running}
                    onClick={() => void handleRunCode()}
                    disabled={running || runningTests}
                  >
                    <Play size={12} fill="currentColor" />
                    {running ? "Running..." : "Run"}
                  </button>
                </div>
              </div>

              <div className="editor-wrap">
                <Editor
                  height="100%"
                  language={activeLang.monaco}
                  theme={resolvedTheme === "light" ? "vs" : "vs-dark"}
                  value={activeAnswer.code}
                  onChange={(v) => updateCode(v ?? "")}
                  onMount={handleEditorMount}
                  options={{
                    fontFamily: '"JetBrains Mono", "Cascadia Code", Consolas, monospace',
                    fontSize: Math.round(13 * fontScale),
                    lineHeight: Math.round(20 * fontScale),
                    minimap: { enabled: false },
                    scrollBeyondLastLine: false,
                    automaticLayout: true,
                    tabSize: 4,
                    padding: { top: 10 },
                    renderLineHighlight: "line",
                  }}
                />
              </div>

              <SplitHandle
                direction="y"
                onDelta={(d) => setConsoleHeight((h) => Math.min(460, Math.max(92, h - d)))}
                onReset={() => setConsoleHeight(DEFAULT_CONSOLE_HEIGHT)}
              />

              <div className="console-wrap" style={{ height: consoleHeight, flexShrink: 0 }}>
                <div className="console-tabs">
                  <div className="tab-strip" role="tablist" aria-label="Console">
                    {(
                      [
                        { id: "output", label: "Output" },
                        ...(publicTestsCount > 0 ? [{ id: "tests", label: "Test Cases" }] : []),
                        { id: "stdin", label: "Input" },
                      ] as { id: "output" | "tests" | "stdin"; label: string }[]
                    ).map((t, idx, arr) => (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={consoleTab === t.id}
                        className={`tab-btn${consoleTab === t.id ? " active" : ""}`}
                        onClick={() => setConsoleTab(t.id)}
                        onKeyDown={(e) => {
                          if (e.key === "ArrowRight") {
                            e.preventDefault();
                            const next = (idx + 1) % arr.length;
                            setConsoleTab(arr[next].id);
                            (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
                          } else if (e.key === "ArrowLeft") {
                            e.preventDefault();
                            const prev = (idx - 1 + arr.length) % arr.length;
                            setConsoleTab(arr[prev].id);
                            (e.currentTarget.parentElement?.children[prev] as HTMLElement | undefined)?.focus();
                          }
                        }}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <div className="toolbar-group">
                    {consoleTab === "output" && runResult && (
                      <>
                        <span
                          className={
                            runResult.error
                              ? "tag tag-danger"
                              : runResult.status?.id === 3
                                ? "tag tag-success"
                                : "tag tag-danger"
                          }
                        >
                          {runResult.error ? "Error" : runResult.status?.description || "Done"}
                        </span>
                        {runResult.time && <span className="tag tag-plain mono tabular">{runResult.time}s</span>}
                        {typeof runResult.memory === "number" && (
                          <span className="tag tag-plain mono tabular">{(runResult.memory / 1024).toFixed(1)} MB</span>
                        )}
                        <button
                          type="button"
                          className="btn-icon"
                          onClick={() => setRunResult(null)}
                          title="Clear output"
                          aria-label="Clear output"
                        >
                          <Trash2 size={13} />
                        </button>
                      </>
                    )}
                    {consoleTab === "tests" && testResults && (
                      <span
                        aria-live="polite"
                        className={testResults.passed === testResults.total ? "tag tag-success" : "tag tag-warning"}
                      >
                        {testResults.passed} / {testResults.total} Passed
                      </span>
                    )}
                  </div>
                </div>

                <div className="console-body" aria-busy={running || runningTests}>
                  {consoleTab === "stdin" ? (
                    <textarea
                      className="stdin-area"
                      aria-label="Standard input"
                      placeholder="Standard input (stdin)"
                      value={stdin}
                      onChange={(e) => setStdin(e.target.value)}
                    />
                  ) : consoleTab === "tests" ? (
                    runningTests ? (
                      <pre className="console-pre muted" role="status">
                        Running public test cases...
                      </pre>
                    ) : !testResults ? (
                      <pre className="console-pre muted">Run tests to verify your output.</pre>
                    ) : (
                      testResults.results.map((tr, i) => (
                        <div key={tr.test_case_id} className="test-result-row">
                          <div className="test-result-head">
                            <span>Case {i + 1}</span>
                            <span className={tr.passed ? "tag tag-success" : "tag tag-danger"}>
                              {tr.passed
                                ? "Passed"
                                : tr.status === "Accepted"
                                  ? "Wrong Answer"
                                  : tr.status || "Failed"}
                            </span>
                          </div>
                          <div className="test-io-grid">
                            <div className="test-io-cell">
                              <span>Input</span>
                              <pre>{tr.input || "(empty)"}</pre>
                            </div>
                            <div className="test-io-cell">
                              <span>Expected</span>
                              <pre>{tr.expected || "(empty)"}</pre>
                            </div>
                            <div className="test-io-cell">
                              <span>Actual</span>
                              <pre>{tr.error || tr.actual || "(empty)"}</pre>
                            </div>
                          </div>
                        </div>
                      ))
                    )
                  ) : running ? (
                    <pre className="console-pre muted" role="status">
                      Executing...
                    </pre>
                  ) : !runResult ? (
                    <pre className="console-pre muted">
                      <Terminal size={12} style={{ verticalAlign: "-2px", marginRight: 6 }} />
                      Ready.
                    </pre>
                  ) : runResult.error ? (
                    <pre className="console-pre danger">{runResult.error}</pre>
                  ) : (
                    <>
                      {runResult.compile_output && (
                        <pre className="console-pre danger">{runResult.compile_output}</pre>
                      )}
                      {runResult.stderr && <pre className="console-pre danger">{runResult.stderr}</pre>}
                      {runResult.stdout && <pre className="console-pre">{runResult.stdout}</pre>}
                      {!runResult.compile_output && !runResult.stderr && !runResult.stdout && (
                        <pre className="console-pre muted">
                          {runResult.message || runResult.status?.description || "Finished with no output."}
                        </pre>
                      )}
                    </>
                  )}
                </div>
              </div>
            </>
          )}
        </main>

        {!rightCollapsed && (
          <>
            <SplitHandle
              direction="x"
              onDelta={(d) => setRightWidth((w) => Math.min(540, Math.max(240, w - d)))}
              onReset={() => setRightWidth(DEFAULT_RIGHT_WIDTH)}
            />
            <aside className="pane-surface" style={{ width: rightWidth, flexShrink: 0 }}>
              <div className="pane-header">
                <span className="pane-header-title">
                  <Sparkles size={13} /> Assistant
                </span>
                <span className={quotaReached ? "tag tag-danger tabular" : "tag tabular"}>
                  {aiPromptsUsed} / {maxAiPrompts}
                </span>
              </div>
              <div className="quota-bar">
                <div className={`quota-bar-fill${quotaReached ? " full" : ""}`} style={{ width: `${quotaPct}%` }} />
              </div>

              <div className="chat-scroll" aria-live="polite" aria-busy={askingAi}>
                {visibleMessages.length === 0 ? (
                  <div className="chat-empty">
                    <p>Conceptual and syntax hints only for this question. All interactions are logged.</p>
                    {QUICK_PROMPTS.map((q) => (
                      <button
                        key={q}
                        type="button"
                        className="prompt-chip"
                        disabled={askingAi || quotaReached}
                        onClick={() => void sendAI(q)}
                      >
                        {q}
                      </button>
                    ))}
                  </div>
                ) : (
                  visibleMessages.map((m) => (
                    <div key={m.id} className={`msg ${m.role}`}>
                      <div className="msg-bubble">
                        {m.role === "assistant" ? <MarkdownText text={m.content} /> : m.content}
                      </div>
                      <div className="msg-meta">
                        {m.role === "user" ? "You" : m.role === "error" ? "Error" : "Assistant"}
                        {m.model ? ` · ${m.model}` : ""}
                        {m.timestamp ? ` · ${formatTime(m.timestamp)}` : ""}
                      </div>
                    </div>
                  ))
                )}
                {askingAi && (
                  <div className="msg assistant">
                    <div className="msg-bubble" style={{ color: "var(--fg-muted)" }}>
                      Thinking...
                    </div>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>

              <div className="chat-composer">
                <textarea
                  ref={aiInputRef}
                  rows={3}
                  placeholder={quotaReached ? "Hint limit reached." : "Ask a question about this problem"}
                  value={aiInput}
                  disabled={askingAi || quotaReached}
                  onChange={(e) => setAiInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendAI(aiInput);
                    }
                  }}
                />
                <div className="chat-composer-bar">
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    aria-busy={askingAi}
                    disabled={askingAi || quotaReached || !aiInput.trim()}
                    onClick={() => void sendAI(aiInput)}
                  >
                    <Send size={12} />
                    {askingAi ? "Sending..." : quotaReached ? "Limit Reached" : "Send"}
                  </button>
                </div>
              </div>
            </aside>
          </>
        )}
      </div>

      {showSubmitModal && (
        <Modal
          title="Submit Assessment"
          onClose={() => !submitting && setShowSubmitModal(false)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                disabled={submitting}
                onClick={() => setShowSubmitModal(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger-solid"
                aria-busy={submitting}
                disabled={submitting}
                onClick={() => void handleSubmitExam()}
              >
                {submitting ? "Submitting..." : "Confirm Submit"}
              </button>
            </>
          }
        >
          <p style={{ margin: 0, color: "var(--fg-muted)" }}>
            Submitting locks this session permanently. You will not be able to edit answers or request more hints.
          </p>
          <div className="stat-grid" style={{ marginBottom: 0 }}>
            <div className="stat-box">
              <span>Attempted</span>
              <strong>
                {attemptedCount} / {loadedQuestions.length}
              </strong>
            </div>
            <div className="stat-box">
              <span>AI Hints Used</span>
              <strong>
                {aiPromptsUsed} / {maxAiPrompts}
              </strong>
            </div>
          </div>
          {submitError && (
            <div className="alert alert-danger" role="alert" style={{ marginTop: 12, marginBottom: 0 }}>
              {submitError}
            </div>
          )}
        </Modal>
      )}
    </div>
  );
}
