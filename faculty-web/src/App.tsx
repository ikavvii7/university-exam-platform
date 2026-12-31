import {
  Bold,
  Check,
  Code2,
  Copy,
  Eye,
  EyeOff,
  FileCode2,
  FileText,
  Heading2,
  LayoutDashboard,
  List,
  ListChecks,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Search,
  Settings,
  ShieldAlert,
  Sparkles,
  Table,
  Trash2,
  Users,
} from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  facultyAuthLogin,
  facultyAuthLogout,
  facultyCheckSession,
  facultyCreateExam,
  facultyCreateQuestion,
  facultyDeleteExam,
  facultyDeleteQuestion,
  facultyGenerateQuestions,
  facultyGradeSession,
  facultyListAuditLogs,
  facultyListExams,
  facultyListQuestions,
  facultyListSessions,
  facultyUnlockSession,
  facultyUpdateExam,
  facultyUpdateQuestion,
  type QuestionPayload,
} from "./api";
import { A11yMenu } from "./components/A11yMenu";
import { CommandPalette, type CommandItem } from "./components/CommandPalette";
import { MarkdownText } from "./components/MarkdownText";
import { Modal } from "./components/Modal";
import { QuestionListSkeleton, SidebarSkeleton, TableSkeleton } from "./components/Skeletons";
import { SplitHandle } from "./components/SplitHandle";
import { ToastStack, type ToastItem } from "./components/Toast";
import { usePreferences } from "./theme";
import {
  formatDateTime,
  getLang,
  LANGUAGES,
  type AuditLog,
  type ExamStatus,
  type ExamSummary,
  type FacultySession,
  type GeneratedQuestionDraft,
  type GradeResult,
  type MCQOption,
  type Question,
  type QuestionType,
  type TestCase,
} from "./types";

type FacultyTab = "questions" | "settings" | "submissions" | "audit";
type StudioSubTab = "markdown" | "starter" | "cases";

const PAGE_SIZE = 50;

function toLocalDatetimeInput(iso: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function fromLocalDatetimeInput(val: string): string | null {
  if (!val.trim()) return null;
  const d = new Date(val);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

function emptyQuestionDraft(orderIndex: number, type: QuestionType = "CODING"): QuestionPayload {
  return {
    order_index: orderIndex,
    type,
    title: type === "MCQ" ? "New MCQ Question" : "New Coding Problem",
    prompt:
      type === "MCQ"
        ? "Write the question statement here in **Markdown**."
        : "## Problem Statement\n\nDescribe the task clearly.\n\n## Constraints\n- `1 <= n <= 10^5`\n\n## Input Format\n- First line contains ...",
    starter_code: type === "CODING" ? "# Write your solution here\n" : "",
    default_language_id: 71,
    sample_input: "",
    sample_output: "",
    points: type === "MCQ" ? 5 : 10,
    options:
      type === "MCQ"
        ? [
            { order_index: 1, label: "A", body: "", is_correct: true },
            { order_index: 2, label: "B", body: "", is_correct: false },
            { order_index: 3, label: "C", body: "", is_correct: false },
            { order_index: 4, label: "D", body: "", is_correct: false },
          ]
        : [],
    test_cases:
      type === "CODING"
        ? [
            { order_index: 1, input: "", expected_output: "", is_hidden: false, points: 5 },
            { order_index: 2, input: "", expected_output: "", is_hidden: true, points: 5 },
          ]
        : [],
  };
}

function questionToPayload(q: Question): QuestionPayload {
  return {
    order_index: q.order_index,
    type: q.type,
    title: q.title,
    prompt: q.prompt,
    starter_code: q.starter_code,
    default_language_id: q.default_language_id || 71,
    sample_input: q.sample_input,
    sample_output: q.sample_output,
    points: q.points,
    options: q.options?.length ? q.options.map((o) => ({ ...o })) : [],
    test_cases: q.test_cases?.length ? q.test_cases.map((t) => ({ ...t })) : [],
  };
}

function statusTagClass(status: string): string {
  switch (status) {
    case "PUBLISHED":
    case "SUBMITTED":
    case "ACCEPTED":
    case "CORRECT":
      return "tag tag-success";
    case "CLOSED":
    case "WRONG_ANSWER":
    case "INCORRECT":
      return "tag tag-danger";
    case "IN_PROGRESS":
    case "PARTIAL":
      return "tag tag-warning";
    default:
      return "tag";
  }
}

const PREFS_KEY = "uep_faculty_prefs_v1";
const DRAFT_KEY_PREFIX = "uep_faculty_qdraft_v1:";

function readInitialURLState(): {
  view: "dashboard" | "exam";
  exam: string | null;
  tab: FacultyTab;
  q: string;
  status: "ALL" | ExamStatus;
} {
  try {
    const sp = new URLSearchParams(window.location.search);
    const exam = sp.get("exam");
    const t = sp.get("tab");
    const tab: FacultyTab =
      t === "settings" || t === "submissions" || t === "audit" || t === "questions" ? t : "questions";
    const s = sp.get("status");
    const status: "ALL" | ExamStatus =
      s === "DRAFT" || s === "PUBLISHED" || s === "CLOSED" ? s : "ALL";
    return {
      view: exam ? "exam" : "dashboard",
      exam,
      tab,
      q: sp.get("q") || "",
      status,
    };
  } catch {
    return { view: "dashboard", exam: null, tab: "questions", q: "", status: "ALL" };
  }
}

function readLayoutPrefs() {
  try {
    const raw = localStorage.getItem(PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) as Partial<{
      sidebarWidth: number;
      sidebarCollapsed: boolean;
      previewWidth: number;
      showPreview: boolean;
      liveEnabled: boolean;
    }>;
  } catch {
    return {};
  }
}

export default function App() {
  const {
    prefs,
    setTheme,
    cycleTheme,
    stepFontScale,
    resetFontScale,
    toggleHighContrast,
    toggleReducedMotion,
    toggleRelaxedReading,
    resetAll,
  } = usePreferences();

  const a11yControl = (
    <A11yMenu
      prefs={prefs}
      onSetTheme={setTheme}
      onStepFont={stepFontScale}
      onResetFont={resetFontScale}
      onToggleContrast={toggleHighContrast}
      onToggleMotion={toggleReducedMotion}
      onToggleReading={toggleRelaxedReading}
      onResetAll={resetAll}
    />
  );

  const [initialURL] = useState(readInitialURLState);
  const [view, setView] = useState<"dashboard" | "exam">(initialURL.view);
  const [dashSearch, setDashSearch] = useState(() => (initialURL.view === "dashboard" ? initialURL.q : ""));
  const [dashStatusFilter, setDashStatusFilter] = useState<"ALL" | ExamStatus>(initialURL.status);
  const [initialPrefs] = useState(readLayoutPrefs);

  const [keyInput, setKeyInput] = useState("");
  const [authed, setAuthed] = useState(false);
  const [authError, setAuthError] = useState("");
  const [checkingAuth, setCheckingAuth] = useState(true);
  const [reauthOpen, setReauthOpen] = useState(false);
  const [reauthKey, setReauthKey] = useState("");
  const [reauthError, setReauthError] = useState("");
  const [reauthing, setReauthing] = useState(false);

  // Flexible layout state (persisted to localStorage)
  const [sidebarWidth, setSidebarWidth] = useState(initialPrefs.sidebarWidth ?? 250);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(initialPrefs.sidebarCollapsed ?? false);
  const [previewWidth, setPreviewWidth] = useState(initialPrefs.previewWidth ?? 380);
  const [showPreview, setShowPreview] = useState(initialPrefs.showPreview ?? true);

  // Live refresh state
  const [liveEnabled, setLiveEnabled] = useState(initialPrefs.liveEnabled ?? true);
  const [lastSync, setLastSync] = useState<string>("");
  const [loadingExams, setLoadingExams] = useState(false);
  const [loadingQuestions, setLoadingQuestions] = useState(false);
  const [loadingLive, setLoadingLive] = useState(false);
  const [staleLive, setStaleLive] = useState(false);
  const [examsError, setExamsError] = useState("");
  const [questionsError, setQuestionsError] = useState("");
  const [liveError, setLiveError] = useState("");

  const [exams, setExams] = useState<ExamSummary[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(initialURL.exam);
  const [tab, setTab] = useState<FacultyTab>(initialURL.tab);

  const [questions, setQuestions] = useState<Question[]>([]);
  const [sessions, setSessions] = useState<FacultySession[]>([]);
  const [sessionsTotal, setSessionsTotal] = useState(0);
  const [sessionsOffset, setSessionsOffset] = useState(0);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditTotal, setAuditTotal] = useState(0);
  const [auditOffset, setAuditOffset] = useState(0);
  const [auditFilter, setAuditFilter] = useState(initialURL.q);
  const [debouncedAuditQuery, setDebouncedAuditQuery] = useState(initialURL.q);

  // Command palette & high-stakes delete modal
  const [cmdOpen, setCmdOpen] = useState(false);
  const [deleteExamModalOpen, setDeleteExamModalOpen] = useState(false);
  const [deleteConfirmText, setDeleteConfirmText] = useState("");
  const [deletingExam, setDeletingExam] = useState(false);
  const pendingDeletesRef = useRef<Map<string, number>>(new Map());

  // Inline Markdown Question Studio state
  const [selectedQId, setSelectedQId] = useState<string | "NEW" | null>(null);
  const [studioTab, setStudioTab] = useState<StudioSubTab>("markdown");
  const [qDraft, setQDraft] = useState<QuestionPayload>(() => emptyQuestionDraft(1));
  const [qDirty, setQDirty] = useState(false);
  const [savingQuestion, setSavingQuestion] = useState(false);
  const mdRef = useRef<HTMLTextAreaElement | null>(null);

  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const toastIdRef = useRef(1);
  const [copiedCode, setCopiedCode] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [pendingNav, setPendingNav] = useState<{ label: string; run: () => void } | null>(null);

  // Form validation refs & errors
  const facultyKeyRef = useRef<HTMLInputElement | null>(null);
  const [authTouched, setAuthTouched] = useState(false);
  const newExamTitleRef = useRef<HTMLInputElement | null>(null);
  const [newExamTitleError, setNewExamTitleError] = useState("");
  const [newExamTouched, setNewExamTouched] = useState(false);
  const editExamTitleRef = useRef<HTMLInputElement | null>(null);
  const [editExamTitleError, setEditExamTitleError] = useState("");
  const [editExamTouched, setEditExamTouched] = useState(false);

  const [savingExam, setSavingExam] = useState(false);
  const [creatingExam, setCreatingExam] = useState(false);
  const [showNewExamModal, setShowNewExamModal] = useState(false);
  const [newExam, setNewExam] = useState({
    code: "",
    title: "",
    description: "## Instructions\n- Read every problem carefully.\n- Your progress is saved automatically.",
    is_graded: false,
    status: "PUBLISHED" as ExamStatus,
    duration_minutes: 60,
    max_ai_prompts: 5,
    allowed_language_ids: LANGUAGES.map((l) => l.id),
    shuffle_questions: true,
    shuffle_options: true,
    starts_at: "",
    ends_at: "",
  });

  const [editExam, setEditExam] = useState({
    code: "",
    title: "",
    description: "",
    is_graded: false,
    status: "PUBLISHED" as ExamStatus,
    duration_minutes: 60,
    max_ai_prompts: 5,
    allowed_language_ids: LANGUAGES.map((l) => l.id),
    shuffle_questions: true,
    shuffle_options: true,
    starts_at: "",
    ends_at: "",
  });

  // AI Question Generator
  const [showGenModal, setShowGenModal] = useState(false);
  const [genForm, setGenForm] = useState({
    topic: "",
    type: "MIXED" as "CODING" | "MCQ" | "MIXED",
    difficulty: "MEDIUM" as "EASY" | "MEDIUM" | "HARD",
    count: 2,
    test_cases_count: 3,
    default_language_id: 71,
  });
  const [generating, setGenerating] = useState(false);
  const [genModel, setGenModel] = useState("");
  const [genDrafts, setGenDrafts] = useState<(GeneratedQuestionDraft & { selected: boolean })[]>([]);
  const [savingGenerated, setSavingGenerated] = useState(false);

  // Submission inspection / grading
  const [gradingId, setGradingId] = useState<string | null>(null);
  const [inspectSession, setInspectSession] = useState<FacultySession | null>(null);
  const [lastGradeResult, setLastGradeResult] = useState<GradeResult | null>(null);

  const selectedExam = exams.find((e) => e.id === selectedExamId) || null;

  const flash = useCallback(
    (
      type: "success" | "danger" | "warning",
      message: string,
      opts?: { durationMs?: number; actionLabel?: string; onAction?: () => void },
    ) => {
      const id = toastIdRef.current++;
      const duration = opts?.durationMs ?? 4000;
      // Strict notification hygiene: never stack more than 3 toasts at once.
      setToasts((prev) => [
        ...prev.slice(-2),
        { id, type, message, actionLabel: opts?.actionLabel, onAction: opts?.onAction },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, duration);
    },
    [],
  );

  const dismissToast = useCallback((id: number) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshExams = useCallback(async (preserve = true, background = false) => {
    if (!background) setLoadingExams(true);
    try {
      const list = await facultyListExams();
      setExams(list);
      setExamsError("");
      setStaleLive(false);
      setSelectedExamId((prev) => {
        if (list.length === 0) return null;
        if (preserve && prev && list.some((e) => e.id === prev)) return prev;
        return list[0].id;
      });
      setLastSync(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
    } catch (err: any) {
      if (background) {
        setStaleLive(true);
      } else {
        setExamsError(err.message || "Failed to load assessments.");
      }
    } finally {
      if (!background) setLoadingExams(false);
    }
  }, []);

  const refreshLiveData = useCallback(
    async (
      examId: string,
      sOff = sessionsOffset,
      aOff = auditOffset,
      aQuery = debouncedAuditQuery,
      background = false,
    ) => {
      if (!background) setLoadingLive(true);
      try {
        const [ss, logs] = await Promise.all([
          facultyListSessions(examId, { limit: PAGE_SIZE, offset: sOff }),
          facultyListAuditLogs(examId, { limit: PAGE_SIZE, offset: aOff, q: aQuery }),
        ]);
        setSessions(ss.items);
        setSessionsTotal(ss.total);
        setAuditLogs(logs.items);
        setAuditTotal(logs.total);
        setLiveError("");
        setStaleLive(false);
        setLastSync(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
      } catch (err: any) {
        if (background) {
          setStaleLive(true);
        } else {
          setLiveError(err.message || "Failed to load live data.");
        }
      } finally {
        if (!background) setLoadingLive(false);
      }
    },
    [sessionsOffset, auditOffset, debouncedAuditQuery],
  );

  const loadQuestions = useCallback(async (examId: string) => {
    setLoadingQuestions(true);
    try {
      const qs = await facultyListQuestions(examId);
      setQuestions(qs);
      setQuestionsError("");
      if (qs.length > 0) {
        setSelectedQId(qs[0].id);
        setQDraft(questionToPayload(qs[0]));
        setQDirty(false);
      } else {
        setSelectedQId(null);
        setQDraft(emptyQuestionDraft(1));
        setQDirty(false);
      }
    } catch (err: any) {
      setQuestionsError(err.message || "Failed to load questions.");
    } finally {
      setLoadingQuestions(false);
    }
  }, []);

  // Debounce audit log search input (250ms) and reset to page 1.
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedAuditQuery(auditFilter);
      setAuditOffset(0);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [auditFilter]);

  // Check existing HttpOnly cookie session on mount (auto-refreshes if needed).
  useEffect(() => {
    let cancelled = false;
    facultyCheckSession()
      .then((ok) => {
        if (cancelled) return;
        if (ok) {
          setAuthed(true);
          void refreshExams(false);
        }
      })
      .finally(() => {
        if (!cancelled) setCheckingAuth(false);
      });
    return () => {
      cancelled = true;
    };
  }, [refreshExams]);

  // Load selected exam details when exam changes
  useEffect(() => {
    if (!authed || !selectedExamId) return;
    setSessionsOffset(0);
    setAuditOffset(0);
    setSettingsDirty(false);
    setEditExamTitleError("");
    setEditExamTouched(false);
    void loadQuestions(selectedExamId);
    void refreshLiveData(selectedExamId, 0, 0, debouncedAuditQuery);
    const exam = exams.find((e) => e.id === selectedExamId);
    if (exam) {
      setEditExam({
        code: exam.code || "",
        title: exam.title,
        description: exam.description,
        is_graded: exam.is_graded,
        status: exam.status,
        duration_minutes: exam.duration_minutes,
        max_ai_prompts: exam.max_ai_prompts,
        allowed_language_ids: exam.allowed_language_ids?.length
          ? exam.allowed_language_ids
          : LANGUAGES.map((l) => l.id),
        shuffle_questions: exam.shuffle_questions ?? true,
        shuffle_options: exam.shuffle_options ?? true,
        starts_at: toLocalDatetimeInput(exam.starts_at),
        ends_at: toLocalDatetimeInput(exam.ends_at),
      });
    }
  }, [authed, selectedExamId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Re-fetch paginated sessions/audit logs when offset or debounced search changes.
  useEffect(() => {
    if (!authed || !selectedExamId) return;
    void refreshLiveData(selectedExamId, sessionsOffset, auditOffset, debouncedAuditQuery);
  }, [authed, selectedExamId, sessionsOffset, auditOffset, debouncedAuditQuery, refreshLiveData]);

  // Live 5-second auto-polling for exams KPIs, active sessions, and AI audit logs
  useEffect(() => {
    if (!authed || !liveEnabled) return;
    const id = window.setInterval(() => {
      void refreshExams(true, true);
      if (selectedExamId) {
        void refreshLiveData(selectedExamId, sessionsOffset, auditOffset, debouncedAuditQuery, true);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [authed, selectedExamId, liveEnabled, sessionsOffset, auditOffset, debouncedAuditQuery, refreshExams, refreshLiveData]);

  // Warn before closing/reloading browser tab when there are unsaved changes.
  useEffect(() => {
    if (!qDirty && !settingsDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [qDirty, settingsDirty]);

  // Persist layout & polling preferences across reloads.
  useEffect(() => {
    try {
      localStorage.setItem(
        PREFS_KEY,
        JSON.stringify({ sidebarWidth, sidebarCollapsed, previewWidth, showPreview, liveEnabled }),
      );
    } catch {
      // Ignore storage quota errors
    }
  }, [sidebarWidth, sidebarCollapsed, previewWidth, showPreview, liveEnabled]);

  // Track last route tuple so real navigation pushes history entries while filter typing replaces.
  const lastNavKeyRef = useRef<string>("");
  const skipPushRef = useRef(false);

  // Sync view, active exam, tab, and search/status filters with the URL & browser history.
  useEffect(() => {
    if (!authed) return;
    const sp = new URLSearchParams();
    if (view === "exam" && selectedExamId) {
      sp.set("exam", selectedExamId);
      sp.set("tab", tab);
      if (tab === "audit" && debouncedAuditQuery.trim()) {
        sp.set("q", debouncedAuditQuery.trim());
      }
    } else {
      if (dashStatusFilter !== "ALL") sp.set("status", dashStatusFilter);
      if (dashSearch.trim()) sp.set("q", dashSearch.trim());
    }
    const qs = sp.toString();
    const next = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const current = `${window.location.pathname}${window.location.search}`;
    const navKey = view === "exam" ? `exam:${selectedExamId}:${tab}` : "dashboard";

    if (next !== current) {
      if (skipPushRef.current || lastNavKeyRef.current === "" || lastNavKeyRef.current === navKey) {
        window.history.replaceState(null, "", next);
      } else {
        window.history.pushState(null, "", next);
      }
    }
    lastNavKeyRef.current = navKey;
    skipPushRef.current = false;
  }, [authed, view, selectedExamId, tab, debouncedAuditQuery, dashStatusFilter, dashSearch]);

  // Support browser Back / Forward buttons cleanly across Dashboard, exams, and tabs.
  useEffect(() => {
    const onPopState = () => {
      const next = readInitialURLState();
      skipPushRef.current = true;
      setView(next.view);
      if (next.view === "exam") {
        if (next.exam) setSelectedExamId(next.exam);
        setTab(next.tab);
        setAuditFilter(next.tab === "audit" ? next.q : "");
        setDebouncedAuditQuery(next.tab === "audit" ? next.q : "");
      } else {
        setDashStatusFilter(next.status);
        setDashSearch(next.q);
      }
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // Keep browser tab title synchronized with current view and assessment.
  useEffect(() => {
    if (!authed) {
      document.title = "Sign In · Faculty Console";
      return;
    }
    if (view === "dashboard" || !selectedExam) {
      document.title = "Dashboard · Faculty Console";
      return;
    }
    const tabLabel =
      tab === "questions"
        ? "Questions"
        : tab === "submissions"
          ? "Submissions"
          : tab === "audit"
            ? "Audit Logs"
            : "Settings";
    document.title = `${tabLabel} · ${selectedExam.title} · Faculty Console`;
  }, [authed, view, selectedExam, tab]);

  // Auto-persist dirty question drafts so refreshes never destroy in-progress authoring.
  useEffect(() => {
    if (!selectedExamId || !selectedQId || !qDirty) return;
    const timer = window.setTimeout(() => {
      try {
        localStorage.setItem(
          `${DRAFT_KEY_PREFIX}${selectedExamId}:${selectedQId}`,
          JSON.stringify(qDraft),
        );
      } catch {
        // Ignore storage errors
      }
    }, 500);
    return () => window.clearTimeout(timer);
  }, [selectedExamId, selectedQId, qDraft, qDirty]);

  // Restore draft when switching onto a question that has an unsaved local copy.
  useEffect(() => {
    if (!selectedExamId || !selectedQId || qDirty) return;
    try {
      const raw = localStorage.getItem(`${DRAFT_KEY_PREFIX}${selectedExamId}:${selectedQId}`);
      if (!raw) return;
      const parsed = JSON.parse(raw) as QuestionPayload;
      if (parsed && typeof parsed.title === "string") {
        setQDraft(parsed);
        setQDirty(true);
        flash("warning", "Restored unsaved local draft.", {
          durationMs: 6000,
          actionLabel: "Discard",
          onAction: () => {
            try {
              localStorage.removeItem(`${DRAFT_KEY_PREFIX}${selectedExamId}:${selectedQId}`);
            } catch {}
            const orig = questions.find((x) => x.id === selectedQId);
            if (orig) setQDraft(questionToPayload(orig));
            setQDirty(false);
          },
        });
      }
    } catch {
      // Ignore corrupt drafts
    }
  }, [selectedExamId, selectedQId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Listen for mid-session 401 expiration and show inline re-auth modal (never wipe unsaved work).
  useEffect(() => {
    const onExpired = () => {
      if (authed) setReauthOpen(true);
    };
    window.addEventListener("uep:auth-expired", onExpired);
    return () => window.removeEventListener("uep:auth-expired", onExpired);
  }, [authed]);

  // Global Command Palette (Ctrl+K / Cmd+K) and Save (Ctrl+S)
  const saveQuestionRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!authed) return;
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setCmdOpen((v) => !v);
        return;
      }
      if (tab === "questions" && mod && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (selectedQId) void saveQuestionRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authed, tab, selectedQId]);

  function guardUnsaved(dirty: boolean, label: string, run: () => void) {
    if (!dirty) {
      run();
      return;
    }
    setPendingNav({ label, run });
  }

  async function handleQuickStatusChange(nextStatus: ExamStatus) {
    if (!selectedExam || selectedExam.status === nextStatus) return;
    const prevExams = exams;
    const prevEdit = editExam;
    // Optimistic update
    setExams((curr) => curr.map((e) => (e.id === selectedExam.id ? { ...e, status: nextStatus } : e)));
    setEditExam((curr) => ({ ...curr, status: nextStatus }));
    try {
      await facultyUpdateExam(selectedExam.id, {
        ...editExam,
        status: nextStatus,
        starts_at: fromLocalDatetimeInput(editExam.starts_at),
        ends_at: fromLocalDatetimeInput(editExam.ends_at),
      });
      flash("success", `Assessment status updated to ${nextStatus}.`);
    } catch (err: any) {
      // Rollback on failure
      setExams(prevExams);
      setEditExam(prevEdit);
      flash("danger", err.message || "Could not update status. Reverted.");
    }
  }

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setAuthTouched(true);
    setAuthError("");
    const trimmed = keyInput.trim();
    if (!trimmed) {
      setAuthError("Enter your faculty access key.");
      facultyKeyRef.current?.focus();
      return;
    }
    setCheckingAuth(true);
    try {
      await facultyAuthLogin(trimmed);
      setKeyInput("");
      setAuthTouched(false);
      setAuthed(true);
      await refreshExams(false);
    } catch (err: any) {
      setAuthError(err.message || "Invalid faculty access key.");
      facultyKeyRef.current?.focus();
    } finally {
      setCheckingAuth(false);
    }
  }

  async function handleSignOut() {
    await facultyAuthLogout();
    setAuthed(false);
    setKeyInput("");
    setExams([]);
    setSelectedExamId(null);
    setView("dashboard");
    setDashSearch("");
    setDashStatusFilter("ALL");
    lastNavKeyRef.current = "";
    window.history.replaceState(null, "", window.location.pathname);
  }

  async function handleCreateExam(e: React.FormEvent) {
    e.preventDefault();
    setNewExamTouched(true);
    if (!newExam.title.trim()) {
      setNewExamTitleError("Enter a title for this assessment.");
      newExamTitleRef.current?.focus();
      return;
    }
    setNewExamTitleError("");
    setCreatingExam(true);
    try {
      const created = await facultyCreateExam({
        ...newExam,
        starts_at: fromLocalDatetimeInput(newExam.starts_at),
        ends_at: fromLocalDatetimeInput(newExam.ends_at),
      });
      setShowNewExamModal(false);
      setNewExamTouched(false);
      setNewExam({
        code: "",
        title: "",
        description: "## Instructions\n- Read every problem carefully.\n- Your progress is saved automatically.",
        is_graded: false,
        status: "PUBLISHED",
        duration_minutes: 60,
        max_ai_prompts: 5,
        allowed_language_ids: LANGUAGES.map((l) => l.id),
        shuffle_questions: true,
        shuffle_options: true,
        starts_at: "",
        ends_at: "",
      });
      await refreshExams(true);
      setSelectedExamId(created.id);
      setView("exam");
      setTab("questions");
      flash("success", `Created "${created.title}" (${created.code}).`);
    } catch (err: any) {
      flash("danger", err.message || "Failed to create exam");
    } finally {
      setCreatingExam(false);
    }
  }

  async function handleSaveExamSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedExamId) return;
    setEditExamTouched(true);
    if (!editExam.title.trim()) {
      setEditExamTitleError("Assessment title cannot be empty.");
      editExamTitleRef.current?.focus();
      return;
    }
    setEditExamTitleError("");
    setSavingExam(true);
    try {
      await facultyUpdateExam(selectedExamId, {
        ...editExam,
        starts_at: fromLocalDatetimeInput(editExam.starts_at),
        ends_at: fromLocalDatetimeInput(editExam.ends_at),
      });
      setSettingsDirty(false);
      await refreshExams(true);
      flash("success", "Settings saved.");
    } catch (err: any) {
      flash("danger", err.message || "Failed to update settings");
    } finally {
      setSavingExam(false);
    }
  }

  async function handleDeleteExam() {
    if (!selectedExam) return;
    const expected = (selectedExam.code || selectedExam.title).trim();
    if (deleteConfirmText.trim().toLowerCase() !== expected.toLowerCase() && deleteConfirmText.trim().toLowerCase() !== selectedExam.title.trim().toLowerCase()) {
      return;
    }
    setDeletingExam(true);
    try {
      await facultyDeleteExam(selectedExam.id);
      setDeleteExamModalOpen(false);
      setDeleteConfirmText("");
      await refreshExams(false);
      setQuestions([]);
      setSessions([]);
      setSessionsTotal(0);
      setAuditLogs([]);
      setAuditTotal(0);
      setView("dashboard");
      flash("success", `Deleted "${selectedExam.title}".`);
    } catch (err: any) {
      flash("danger", err.message || "Failed to delete exam");
    } finally {
      setDeletingExam(false);
    }
  }

  async function handleReauth(e: React.FormEvent) {
    e.preventDefault();
    setReauthError("");
    if (!reauthKey.trim()) {
      setReauthError("Enter your access key to continue.");
      return;
    }
    setReauthing(true);
    try {
      await facultyAuthLogin(reauthKey.trim());
      setReauthKey("");
      setReauthOpen(false);
      flash("success", "Session restored. Your unsaved work is intact.");
    } catch (err: any) {
      setReauthError(err.message || "Invalid access key.");
    } finally {
      setReauthing(false);
    }
  }

  function startNewQuestion(type: QuestionType) {
    guardUnsaved(qDirty, "Discard unsaved changes to the current question?", () => {
      setSelectedQId("NEW");
      setQDraft(emptyQuestionDraft(questions.length + 1, type));
      setStudioTab("markdown");
      setQDirty(true);
    });
  }

  function selectQuestion(q: Question) {
    if (q.id === selectedQId) return;
    guardUnsaved(qDirty, "Discard unsaved changes to the current question?", () => {
      setSelectedQId(q.id);
      setQDraft(questionToPayload(q));
      setStudioTab("markdown");
      setQDirty(false);
    });
  }

  function patchDraft(patch: Partial<QuestionPayload>) {
    setQDraft((prev) => ({ ...prev, ...patch }));
    setQDirty(true);
  }

  function toggleLanguage(current: number[], langId: number): number[] {
    if (current.includes(langId)) {
      if (current.length <= 1) return current; // Keep at least one language allowed.
      return current.filter((id) => id !== langId);
    }
    return [...current, langId];
  }

  function wrapMarkdown(before: string, after: string, placeholder: string) {
    const el = mdRef.current;
    if (!el) {
      patchDraft({ prompt: `${qDraft.prompt}${before}${placeholder}${after}` });
      return;
    }
    const start = el.selectionStart ?? qDraft.prompt.length;
    const end = el.selectionEnd ?? qDraft.prompt.length;
    const selected = qDraft.prompt.slice(start, end);

    // Toggle off if selection is already wrapped with identical markers.
    if (
      selected.length >= before.length + after.length &&
      selected.startsWith(before) &&
      selected.endsWith(after)
    ) {
      const inner = selected.slice(before.length, selected.length - after.length);
      const next = qDraft.prompt.slice(0, start) + inner + qDraft.prompt.slice(end);
      patchDraft({ prompt: next });
      window.setTimeout(() => {
        el.focus();
        el.setSelectionRange(start, start + inner.length);
      }, 0);
      return;
    }

    const content = selected || placeholder;
    const next = qDraft.prompt.slice(0, start) + before + content + after + qDraft.prompt.slice(end);
    patchDraft({ prompt: next });
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + before.length, start + before.length + content.length);
    }, 0);
  }

  function insertMarkdown(snippet: string) {
    const el = mdRef.current;
    if (!el) {
      patchDraft({ prompt: qDraft.prompt + snippet });
      return;
    }
    const start = el.selectionStart ?? qDraft.prompt.length;
    const end = el.selectionEnd ?? qDraft.prompt.length;
    const prefix = start > 0 && qDraft.prompt[start - 1] !== "\n" ? "\n" : "";
    const insertion = prefix + snippet;
    const next = qDraft.prompt.slice(0, start) + insertion + qDraft.prompt.slice(end);
    patchDraft({ prompt: next });
    window.setTimeout(() => {
      el.focus();
      el.setSelectionRange(start + insertion.length, start + insertion.length);
    }, 0);
  }

  async function handleSaveCurrentQuestion() {
    if (!selectedExamId || !selectedQId) return;
    if (!qDraft.title.trim() || !qDraft.prompt.trim()) {
      flash("danger", "Title and statement are required.");
      return;
    }
    setSavingQuestion(true);
    try {
      let saved: Question;
      if (selectedQId === "NEW") {
        saved = await facultyCreateQuestion(selectedExamId, qDraft);
        flash("success", "Question created.");
      } else {
        saved = await facultyUpdateQuestion(selectedQId, qDraft);
        flash("success", "Question saved.");
      }
      const qs = await facultyListQuestions(selectedExamId);
      setQuestions(qs);
      try {
        localStorage.removeItem(`${DRAFT_KEY_PREFIX}${selectedExamId}:${selectedQId}`);
        localStorage.removeItem(`${DRAFT_KEY_PREFIX}${selectedExamId}:${saved.id}`);
      } catch {}
      setSelectedQId(saved.id);
      setQDraft(questionToPayload(saved));
      setQDirty(false);
      void refreshExams(true);
    } catch (err: any) {
      flash("danger", err.message || "Failed to save question");
    } finally {
      setSavingQuestion(false);
    }
  }
  saveQuestionRef.current = handleSaveCurrentQuestion;

  function handleDeleteCurrentQuestion(qId: string) {
    if (!selectedExamId) return;
    const examIdSnapshot = selectedExamId;
    const target = questions.find((q) => q.id === qId);
    if (!target) return;
    const prevIndex = questions.findIndex((q) => q.id === qId);
    const remaining = questions.filter((q) => q.id !== qId);

    // Undo-over-confirmation: remove immediately and commit deletion after 6 seconds.
    setQuestions(remaining);
    if (remaining.length > 0) {
      const next = remaining[Math.min(prevIndex, remaining.length - 1)];
      setSelectedQId(next.id);
      setQDraft(questionToPayload(next));
    } else {
      setSelectedQId(null);
      setQDraft(emptyQuestionDraft(1));
    }
    setQDirty(false);

    const timer = window.setTimeout(async () => {
      pendingDeletesRef.current.delete(qId);
      try {
        await facultyDeleteQuestion(qId);
        void refreshExams(true, true);
      } catch (err: any) {
        await loadQuestions(examIdSnapshot);
        flash("danger", err.message || "Could not delete question. Restored.");
      }
    }, 6000);
    pendingDeletesRef.current.set(qId, timer);

    flash("warning", `Removed "${target.title}".`, {
      durationMs: 6000,
      actionLabel: "Undo",
      onAction: () => {
        const pendingTimer = pendingDeletesRef.current.get(qId);
        if (pendingTimer !== undefined) {
          window.clearTimeout(pendingTimer);
          pendingDeletesRef.current.delete(qId);
        }
        setQuestions((curr) => {
          if (curr.some((x) => x.id === qId)) return curr;
          const next = [...curr];
          next.splice(Math.min(prevIndex, next.length), 0, target);
          return next;
        });
        setSelectedQId(target.id);
        setQDraft(questionToPayload(target));
        setQDirty(false);
        flash("success", `Restored "${target.title}".`);
      },
    });
  }

  function updateOption(idx: number, patch: Partial<MCQOption>) {
    setQDraft((prev) => ({
      ...prev,
      options: prev.options.map((o, i) => {
        if (patch.is_correct) {
          return i === idx ? { ...o, ...patch, is_correct: true } : { ...o, is_correct: false };
        }
        return i === idx ? { ...o, ...patch } : o;
      }),
    }));
    setQDirty(true);
  }

  function updateTestCase(idx: number, patch: Partial<TestCase>) {
    setQDraft((prev) => ({
      ...prev,
      test_cases: prev.test_cases.map((tc, i) => (i === idx ? { ...tc, ...patch } : tc)),
    }));
    setQDirty(true);
  }

  async function handleGenerateAI(e: React.FormEvent) {
    e.preventDefault();
    setGenerating(true);
    setGenDrafts([]);
    setGenModel("");
    try {
      const res = await facultyGenerateQuestions({
        exam_id: selectedExamId || undefined,
        topic: genForm.topic,
        type: genForm.type,
        difficulty: genForm.difficulty,
        count: Math.max(1, Math.min(20, genForm.count || 1)),
        test_cases_count: genForm.type === "MCQ" ? undefined : Math.max(1, Math.min(10, genForm.test_cases_count || 3)),
        default_language_id: genForm.default_language_id,
      });
      setGenModel(res.model);
      setGenDrafts(
        res.questions.map((q) => ({
          ...q,
          selected: Boolean(q.title?.trim() && q.prompt?.trim()),
        })),
      );
    } catch (err: any) {
      flash("danger", err.message || "AI generation failed");
    } finally {
      setGenerating(false);
    }
  }

  async function handleImportGenerated() {
    if (!selectedExamId) return;
    const chosen = genDrafts.filter((d) => d.selected);
    if (chosen.length === 0) return;
    const invalid = chosen.filter((d) => !d.title?.trim() || !d.prompt?.trim());
    if (invalid.length > 0) {
      flash("danger", "Selected draft is missing a title or prompt. Uncheck it or regenerate.");
      return;
    }
    setSavingGenerated(true);
    try {
      let nextOrder = questions.length + 1;
      for (const d of chosen) {
        await facultyCreateQuestion(selectedExamId, {
          order_index: nextOrder++,
          type: d.type,
          title: d.title,
          prompt: d.prompt,
          starter_code: d.starter_code,
          default_language_id: d.default_language_id,
          sample_input: d.sample_input,
          sample_output: d.sample_output,
          points: d.points,
          options: d.options,
          test_cases: d.test_cases,
        });
      }
      setShowGenModal(false);
      setGenDrafts([]);
      await loadQuestions(selectedExamId);
      void refreshExams(true);
      flash("success", `Added ${chosen.length} question(s).`);
    } catch (err: any) {
      flash("danger", err.message || "Import failed");
    } finally {
      setSavingGenerated(false);
    }
  }

  async function handleGradeSession(sessionId: string) {
    if (!selectedExamId) return;
    setGradingId(sessionId);
    try {
      const res = await facultyGradeSession(sessionId);
      setLastGradeResult(res);
      setInspectSession(sessions.find((s) => s.id === sessionId) || null);
      await refreshLiveData(selectedExamId);
      void refreshExams(true);
      flash("success", `Graded: ${res.score.toFixed(1)} / ${res.max_score.toFixed(1)}`);
    } catch (err: any) {
      flash("danger", err.message || "Grading failed");
    } finally {
      setGradingId(null);
    }
  }

  async function handleUnlockSession(sessionId: string) {
    if (!selectedExamId) return;
    try {
      await facultyUnlockSession(sessionId);
      await refreshLiveData(selectedExamId);
      void refreshExams(true);
      flash("success", "Session unlocked and reset.");
    } catch (err: any) {
      flash("danger", err.message || "Failed to unlock session");
    }
  }

  function patchEditExam(patch: Partial<typeof editExam>) {
    setEditExam((prev) => ({ ...prev, ...patch }));
    setSettingsDirty(true);
  }

  function handleCopyCode(code: string) {
    void navigator.clipboard?.writeText(code);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1600);
  }

  if (!authed) {
    return (
      <div className="center-screen">
        <div style={{ position: "fixed", top: 12, right: 12, zIndex: 20 }}>{a11yControl}</div>
        <form className="auth-card" onSubmit={handleSignIn} autoComplete="off" noValidate>
          <div className="auth-brand">University Assessment Platform</div>
          <h1>Faculty Console</h1>
          <p className="auth-subtitle">Sign in with your instructor access key.</p>
          <div className="field">
            <label htmlFor="faculty-key">Access Key</label>
            <input
              ref={facultyKeyRef}
              id="faculty-key"
              name="uep-faculty-key"
              type="password"
              className="input"
              placeholder="Enter access key"
              autoComplete="new-password"
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              value={keyInput}
              aria-invalid={Boolean(authTouched && authError)}
              aria-describedby={authError ? "faculty-key-error" : undefined}
              onChange={(e) => {
                setKeyInput(e.target.value);
                if (authError) setAuthError("");
              }}
              onBlur={() => setAuthTouched(true)}
              autoFocus
              required
            />
          </div>
          {authError && (
            <div id="faculty-key-error" className="alert alert-danger" role="alert">
              {authError}
            </div>
          )}
          <button
            type="submit"
            className="btn btn-primary btn-lg btn-full"
            aria-busy={checkingAuth}
            disabled={checkingAuth}
          >
            {checkingAuth ? "Verifying..." : "Sign In"}
          </button>
        </form>
      </div>
    );
  }

  const firstPublicTest = qDraft.test_cases.find((t) => !t.is_hidden);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-section">
          {view === "exam" && (
            <>
              <button
                type="button"
                className={`btn-icon${!sidebarCollapsed ? " active" : ""}`}
                onClick={() => setSidebarCollapsed((v) => !v)}
                title={sidebarCollapsed ? "Show assessments sidebar" : "Hide assessments sidebar"}
                aria-label={sidebarCollapsed ? "Show assessments sidebar" : "Hide assessments sidebar"}
              >
                {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
              </button>
              <span className="divider-v" />
            </>
          )}
          <button
            type="button"
            className={`btn btn-ghost btn-sm${view === "dashboard" ? " active" : ""}`}
            style={{
              height: 28,
              padding: "0 8px",
              color: view === "dashboard" ? "var(--fg-default)" : "var(--fg-muted)",
              fontWeight: 600,
            }}
            onClick={() =>
              guardUnsaved(qDirty || settingsDirty, "Discard unsaved changes before returning to Dashboard?", () =>
                setView("dashboard"),
              )
            }
          >
            <LayoutDashboard size={14} /> Dashboard
          </button>
          {view === "exam" && selectedExam && (
            <>
              <span style={{ color: "var(--fg-subtle)" }}>/</span>
              <span className="topbar-title" style={{ maxWidth: 260, overflow: "hidden", textOverflow: "ellipsis" }}>
                {selectedExam.title}
              </span>
              <span className="tag mono">{selectedExam.code || "NO-CODE"}</span>
              <button
                type="button"
                className="btn-icon"
                onClick={() => handleCopyCode(selectedExam.code || selectedExam.id)}
                title="Copy exam code"
                aria-label="Copy exam code"
              >
                {copiedCode ? <Check size={14} style={{ color: "var(--success-fg)" }} /> : <Copy size={14} />}
              </button>
            </>
          )}
        </div>
        <div className="topbar-section">
          <button
            type="button"
            className="btn-icon"
            onClick={() => setCmdOpen(true)}
            title="Command palette (Ctrl+K)"
            aria-label="Open command palette"
          >
            <Search size={14} />
          </button>
          {lastSync && (
            <span className={`tag tag-plain mono tabular${staleLive ? " tag-warning" : ""}`}>
              {staleLive ? `Stale · ${lastSync}` : lastSync}
            </span>
          )}
          <button
            type="button"
            className={`live-btn${liveEnabled ? (staleLive ? " stale" : " on") : ""}`}
            onClick={() => setLiveEnabled((v) => !v)}
            title={staleLive ? "Last background sync failed. Will retry." : "Toggle 5s live updates"}
          >
            <Radio size={12} />
            {liveEnabled ? (staleLive ? "Stale" : "Live") : "Paused"}
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={() => {
              void refreshExams(true);
              if (selectedExamId) void refreshLiveData(selectedExamId);
            }}
            title="Refresh now"
            aria-label="Refresh now"
          >
            <RefreshCw size={14} />
          </button>
          {a11yControl}
          <button
            type="button"
            className="btn-icon"
            onClick={() => void handleSignOut()}
            title="Sign out"
            aria-label="Sign out"
          >
            <LogOut size={14} />
          </button>
        </div>
      </header>

      {view === "dashboard" ? (
        <main className="dashboard-scroll">
          <div className="dashboard-inner">
            <div className="dashboard-hero">
              <div>
                <div className="auth-brand" style={{ marginBottom: 4 }}>Faculty Portal</div>
                <h1>Assessments Dashboard</h1>
                <p>Overview of live examinations, candidate activity, and question banks.</p>
              </div>
              <button
                type="button"
                className="btn btn-primary btn-lg"
                onClick={() => setShowNewExamModal(true)}
              >
                <Plus size={15} /> New Assessment
              </button>
            </div>

            {(() => {
              const totalActive = exams.reduce((s, e) => s + e.active_count, 0);
              const totalSubmitted = exams.reduce((s, e) => s + e.submitted_count, 0);
              const totalHints = exams.reduce((s, e) => s + e.total_ai_prompts, 0);
              const publishedCount = exams.filter((e) => e.status === "PUBLISHED").length;
              const scoredExams = exams.filter((e) => e.avg_score !== null && e.total_points > 0);
              const avgPct = scoredExams.length
                ? scoredExams.reduce((s, e) => s + ((e.avg_score || 0) / e.total_points) * 100, 0) / scoredExams.length
                : null;
              return (
                <div className="dash-kpi-grid">
                  <div className="dash-kpi-card">
                    <span>Total Assessments</span>
                    <strong>{exams.length}</strong>
                  </div>
                  <div className="dash-kpi-card">
                    <span>Published</span>
                    <strong style={{ color: publishedCount > 0 ? "var(--success-fg)" : undefined }}>
                      {publishedCount}
                    </strong>
                  </div>
                  <div className="dash-kpi-card">
                    <span>Active Candidates</span>
                    <strong style={{ color: totalActive > 0 ? "var(--accent-fg)" : undefined }}>
                      {totalActive}
                    </strong>
                  </div>
                  <div className="dash-kpi-card">
                    <span>Submitted</span>
                    <strong>{totalSubmitted}</strong>
                  </div>
                  <div className="dash-kpi-card">
                    <span>Average Score</span>
                    <strong>{avgPct !== null ? `${avgPct.toFixed(0)}%` : "—"}</strong>
                  </div>
                  <div className="dash-kpi-card">
                    <span>AI Hints Logged</span>
                    <strong>{totalHints}</strong>
                  </div>
                </div>
              );
            })()}

            <div className="dash-filter-bar">
              <div className="toolbar-group">
                {(["ALL", "PUBLISHED", "DRAFT", "CLOSED"] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    className={`btn btn-sm${dashStatusFilter === st ? " btn-primary" : ""}`}
                    onClick={() => setDashStatusFilter(st)}
                  >
                    {st === "ALL" ? `All (${exams.length})` : st}
                  </button>
                ))}
              </div>
              <input
                className="input"
                style={{ width: 260, height: 30, padding: "0 10px" }}
                placeholder="Search title or exam code..."
                value={dashSearch}
                onChange={(e) => setDashSearch(e.target.value)}
              />
            </div>

            {loadingExams && exams.length === 0 ? (
              <TableSkeleton rows={5} cols={7} />
            ) : examsError && exams.length === 0 ? (
              <div className="panel-card empty-state">
                <p style={{ color: "var(--danger-fg)" }}>{examsError}</p>
                <button type="button" className="btn btn-sm" onClick={() => void refreshExams(true)}>
                  <RefreshCw size={12} /> Retry
                </button>
              </div>
            ) : (
              (() => {
                const q = dashSearch.trim().toLowerCase();
                const filtered = exams.filter((ex) => {
                  if (dashStatusFilter !== "ALL" && ex.status !== dashStatusFilter) return false;
                  if (q && !ex.title.toLowerCase().includes(q) && !(ex.code || "").toLowerCase().includes(q)) {
                    return false;
                  }
                  return true;
                });
                if (exams.length === 0) {
                  return (
                    <div className="panel-card empty-state">
                      <p>Create your first assessment to start authoring coding and MCQ questions.</p>
                      <button type="button" className="btn btn-primary" onClick={() => setShowNewExamModal(true)}>
                        <Plus size={14} /> Create First Assessment
                      </button>
                    </div>
                  );
                }
                if (filtered.length === 0) {
                  return (
                    <div className="panel-card empty-state">
                      <p>No assessments match your current filter.</p>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => {
                          setDashSearch("");
                          setDashStatusFilter("ALL");
                        }}
                      >
                        Clear filters
                      </button>
                    </div>
                  );
                }
                return (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>Assessment</th>
                          <th>Code</th>
                          <th>Status</th>
                          <th>Type</th>
                          <th>Content</th>
                          <th>Activity</th>
                          <th>Actions</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.map((ex) => (
                          <tr key={ex.id}>
                            <td>
                              <strong style={{ display: "block", fontSize: 13 }}>{ex.title}</strong>
                              <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>
                                {ex.duration_minutes} min · {ex.max_ai_prompts} hints max
                                {ex.shuffle_questions !== false ? " · Shuffled" : ""}
                              </span>
                            </td>
                            <td>
                              <div className="toolbar-group">
                                <span className="tag mono">{ex.code || ex.id.slice(0, 6)}</span>
                                <button
                                  type="button"
                                  className="btn-icon"
                                  style={{ width: 24, height: 24 }}
                                  aria-label={`Copy code ${ex.code}`}
                                  title="Copy code"
                                  onClick={() => handleCopyCode(ex.code || ex.id)}
                                >
                                  <Copy size={12} />
                                </button>
                              </div>
                            </td>
                            <td>
                              <span className={statusTagClass(ex.status)}>{ex.status}</span>
                            </td>
                            <td>
                              <span className={ex.is_graded ? "tag tag-danger" : "tag tag-accent"}>
                                {ex.is_graded ? "Graded" : "Practice"}
                              </span>
                            </td>
                            <td className="tabular">
                              {ex.question_count} Q · {ex.total_points} pts
                            </td>
                            <td className="tabular">
                              <span style={{ color: ex.active_count > 0 ? "var(--success-fg)" : "var(--fg-muted)" }}>
                                {ex.active_count} live
                              </span>{" "}
                              · {ex.submitted_count} submitted
                            </td>
                            <td>
                              <div className="toolbar-group">
                                <button
                                  type="button"
                                  className="btn btn-primary btn-sm"
                                  onClick={() => {
                                    setSelectedExamId(ex.id);
                                    setTab("questions");
                                    setView("exam");
                                  }}
                                >
                                  Open
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => {
                                    setSelectedExamId(ex.id);
                                    setTab("submissions");
                                    setView("exam");
                                  }}
                                >
                                  Results
                                </button>
                                <button
                                  type="button"
                                  className="btn btn-sm"
                                  onClick={() => {
                                    setSelectedExamId(ex.id);
                                    setTab("audit");
                                    setView("exam");
                                  }}
                                >
                                  Audit
                                </button>
                              </div>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              })()
            )}
          </div>
        </main>
      ) : (
      <div className="faculty-layout">
        {!sidebarCollapsed && (
          <>
            <aside className="faculty-sidebar" style={{ width: sidebarWidth }}>
              <div className="faculty-sidebar-head">
                <span>Assessments ({exams.length})</span>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  style={{ height: 24, padding: "0 7px" }}
                  onClick={() => setShowNewExamModal(true)}
                >
                  <Plus size={13} /> New
                </button>
              </div>
              <div className="exam-list" role="listbox" aria-label="Assessments">
                {loadingExams && exams.length === 0 ? (
                  <SidebarSkeleton />
                ) : examsError && exams.length === 0 ? (
                  <div className="empty-state" style={{ padding: "24px 12px" }}>
                    <p style={{ color: "var(--danger-fg)" }}>{examsError}</p>
                    <button type="button" className="btn btn-sm" onClick={() => void refreshExams(true)}>
                      <RefreshCw size={12} /> Retry
                    </button>
                  </div>
                ) : exams.length === 0 ? (
                  <div className="empty-state" style={{ padding: "28px 12px" }}>
                    <p>No assessments yet.</p>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      onClick={() => setShowNewExamModal(true)}
                    >
                      <Plus size={12} /> Create Assessment
                    </button>
                  </div>
                ) : (
                  exams.map((ex, idx) => (
                    <button
                      key={ex.id}
                      type="button"
                      role="option"
                      aria-selected={ex.id === selectedExamId}
                      className={`exam-item${ex.id === selectedExamId ? " active" : ""}`}
                      onClick={() => {
                        if (ex.id === selectedExamId) return;
                        guardUnsaved(
                          qDirty || settingsDirty,
                          "Discard unsaved changes before switching assessments?",
                          () => setSelectedExamId(ex.id),
                        );
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowDown" && idx < exams.length - 1) {
                          e.preventDefault();
                          (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                        } else if (e.key === "ArrowUp" && idx > 0) {
                          e.preventDefault();
                          (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                        }
                      }}
                    >
                      <div className="exam-item-title">{ex.title}</div>
                      <div className="exam-item-meta">
                        <span className="mono">{ex.code || ex.id.slice(0, 6)}</span>
                        <span className={statusTagClass(ex.status)}>{ex.status}</span>
                      </div>
                    </button>
                  ))
                )}
              </div>
            </aside>
            <SplitHandle
              onDelta={(d) => setSidebarWidth((w) => Math.min(420, Math.max(190, w + d)))}
              onReset={() => setSidebarWidth(250)}
            />
          </>
        )}

        <main className="faculty-main">
          {!selectedExam ? (
            <div className="empty-state">Create an assessment from the sidebar to begin.</div>
          ) : (
            <>
              {/* Live KPI Strip */}
              <div className="kpi-strip">
                <div className="kpi-cell">
                  <span>Active Now</span>
                  <strong style={{ color: selectedExam.active_count > 0 ? "var(--success-fg)" : undefined }}>
                    {selectedExam.active_count}
                  </strong>
                </div>
                <div className="kpi-cell">
                  <span>Submitted</span>
                  <strong>{selectedExam.submitted_count}</strong>
                </div>
                <div className="kpi-cell">
                  <span>Avg Score</span>
                  <strong>
                    {selectedExam.avg_score !== null ? `${selectedExam.avg_score.toFixed(1)} / ${selectedExam.total_points}` : "—"}
                  </strong>
                </div>
                <div className="kpi-cell">
                  <span>AI Hints Used</span>
                  <strong>{selectedExam.total_ai_prompts}</strong>
                </div>
                <div className="kpi-cell">
                  <span>Total Marks</span>
                  <strong>
                    {selectedExam.total_points} pts ({selectedExam.question_count} Q)
                  </strong>
                </div>
              </div>

              <div className="subnav">
                <div className="subnav-tabs" role="tablist" aria-label="Assessment sections">
                  {(
                    [
                      { id: "questions", label: "Questions", icon: <FileText size={13} /> },
                      { id: "submissions", label: `Submissions (${sessionsTotal})`, icon: <Users size={13} /> },
                      { id: "audit", label: `Audit Logs (${auditTotal})`, icon: <ShieldAlert size={13} /> },
                      { id: "settings", label: "Settings", icon: <Settings size={13} /> },
                    ] as { id: FacultyTab; label: string; icon: React.ReactNode }[]
                  ).map((item, idx, arr) => (
                    <button
                      key={item.id}
                      type="button"
                      role="tab"
                      aria-selected={tab === item.id}
                      className={`subnav-tab${tab === item.id ? " active" : ""}`}
                      onClick={() => setTab(item.id)}
                      onKeyDown={(e) => {
                        if (e.key === "ArrowRight") {
                          e.preventDefault();
                          const next = (idx + 1) % arr.length;
                          setTab(arr[next].id);
                          (e.currentTarget.parentElement?.children[next] as HTMLElement | undefined)?.focus();
                        } else if (e.key === "ArrowLeft") {
                          e.preventDefault();
                          const prev = (idx - 1 + arr.length) % arr.length;
                          setTab(arr[prev].id);
                          (e.currentTarget.parentElement?.children[prev] as HTMLElement | undefined)?.focus();
                        }
                      }}
                    >
                      {item.icon} {item.label}
                    </button>
                  ))}
                </div>
                <div className="toolbar-group">
                  {(qDirty || settingsDirty) && <span className="tag tag-warning">Unsaved</span>}
                  <select
                    className="select-sm"
                    aria-label="Assessment status"
                    value={selectedExam.status}
                    onChange={(e) => void handleQuickStatusChange(e.target.value as ExamStatus)}
                    title="Quick-change assessment status"
                  >
                    <option value="DRAFT">Draft</option>
                    <option value="PUBLISHED">Published</option>
                    <option value="CLOSED">Closed</option>
                  </select>
                </div>
              </div>

              {/* ---------- TAB 1: INLINE MARKDOWN QUESTION STUDIO ---------- */}
              {tab === "questions" && (
                <div className="studio-layout">
                  <div className="studio-qlist">
                    <div className="studio-qlist-head">
                      <div className="toolbar-group">
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => startNewQuestion("CODING")}
                        >
                          <Code2 size={12} /> Coding
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          style={{ flex: 1 }}
                          onClick={() => startNewQuestion("MCQ")}
                        >
                          <ListChecks size={12} /> MCQ
                        </button>
                      </div>
                      <button
                        type="button"
                        className="btn btn-sm btn-full"
                        onClick={() => setShowGenModal(true)}
                      >
                        <Sparkles size={12} /> Generate with AI
                      </button>
                    </div>
                    <div className="studio-qlist-scroll" role="listbox" aria-label="Questions">
                      {loadingQuestions && questions.length === 0 ? (
                        <QuestionListSkeleton />
                      ) : questionsError && questions.length === 0 ? (
                        <div className="empty-state" style={{ padding: "20px 10px" }}>
                          <p style={{ color: "var(--danger-fg)" }}>{questionsError}</p>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => void loadQuestions(selectedExam.id)}
                          >
                            <RefreshCw size={12} /> Retry
                          </button>
                        </div>
                      ) : (
                        <>
                          {questions.map((q, idx) => (
                            <button
                              key={q.id}
                              type="button"
                              role="option"
                              aria-selected={selectedQId === q.id}
                              className={`studio-qitem${selectedQId === q.id ? " active" : ""}`}
                              onClick={() => selectQuestion(q)}
                              onKeyDown={(e) => {
                                if (e.key === "ArrowDown" && idx < questions.length - 1) {
                                  e.preventDefault();
                                  (e.currentTarget.nextElementSibling as HTMLElement | null)?.focus();
                                } else if (e.key === "ArrowUp" && idx > 0) {
                                  e.preventDefault();
                                  (e.currentTarget.previousElementSibling as HTMLElement | null)?.focus();
                                }
                              }}
                            >
                              <div className="studio-qitem-top">
                                <span className="mono">
                                  Q{idx + 1} · {q.type}
                                </span>
                                <span className="tabular">{q.points}p</span>
                              </div>
                              <div className="studio-qitem-title">{q.title}</div>
                            </button>
                          ))}
                          {selectedQId === "NEW" && (
                            <div className="studio-qitem active">
                              <div className="studio-qitem-top">
                                <span className="mono">NEW · {qDraft.type}</span>
                                <span>{qDraft.points}p</span>
                              </div>
                              <div className="studio-qitem-title">{qDraft.title || "Untitled"}</div>
                            </div>
                          )}
                        </>
                      )}
                    </div>
                  </div>

                  {!selectedQId ? (
                    <div className="empty-state" style={{ flex: 1 }}>
                      <p>No question selected. Start authoring your assessment.</p>
                      <div className="toolbar-group" style={{ justifyContent: "center" }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => startNewQuestion("CODING")}
                        >
                          <Code2 size={12} /> Add Coding Problem
                        </button>
                        <button type="button" className="btn btn-sm" onClick={() => startNewQuestion("MCQ")}>
                          <ListChecks size={12} /> Add MCQ
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      {/* Editor Column */}
                      <div className="studio-editor-col">
                        <div className="studio-meta-bar">
                          <input
                            className="input-sm"
                            style={{ flex: 1, minWidth: 160, fontWeight: 600 }}
                            placeholder="Question title"
                            value={qDraft.title}
                            onChange={(e) => patchDraft({ title: e.target.value })}
                          />
                          <select
                            className="select-sm"
                            value={qDraft.type}
                            onChange={(e) => {
                              const nextType = e.target.value as QuestionType;
                              patchDraft({
                                type: nextType,
                                options:
                                  nextType === "MCQ" && qDraft.options.length === 0
                                    ? emptyQuestionDraft(qDraft.order_index, "MCQ").options
                                    : qDraft.options,
                                test_cases:
                                  nextType === "CODING" && qDraft.test_cases.length === 0
                                    ? emptyQuestionDraft(qDraft.order_index, "CODING").test_cases
                                    : qDraft.test_cases,
                              });
                              setStudioTab("markdown");
                            }}
                          >
                            <option value="CODING">CODING</option>
                            <option value="MCQ">MCQ</option>
                          </select>
                          <input
                            type="number"
                            min={0}
                            className="input-sm tabular"
                            style={{ width: 62 }}
                            value={qDraft.points}
                            onChange={(e) => patchDraft({ points: Number(e.target.value) })}
                            title="Points"
                          />
                          {selectedQId !== "NEW" && (
                            <button
                              type="button"
                              className="btn-icon"
                              onClick={() => void handleDeleteCurrentQuestion(selectedQId)}
                              title="Delete question"
                            >
                              <Trash2 size={14} style={{ color: "var(--danger-fg)" }} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn btn-success btn-sm"
                            disabled={savingQuestion}
                            onClick={() => void handleSaveCurrentQuestion()}
                          >
                            <Save size={12} />
                            {savingQuestion ? "Saving..." : qDirty ? "Save*" : "Saved"}
                          </button>
                        </div>

                        <div className="studio-subtabs">
                          <div className="subnav-tabs" role="tablist" aria-label="Question editor mode">
                            <button
                              type="button"
                              role="tab"
                              aria-selected={studioTab === "markdown"}
                              className={`subnav-tab${studioTab === "markdown" ? " active" : ""}`}
                              onClick={() => setStudioTab("markdown")}
                            >
                              Markdown
                            </button>
                            {qDraft.type === "CODING" && (
                              <button
                                type="button"
                                role="tab"
                                aria-selected={studioTab === "starter"}
                                className={`subnav-tab${studioTab === "starter" ? " active" : ""}`}
                                onClick={() => setStudioTab("starter")}
                              >
                                <FileCode2 size={12} /> Starter
                              </button>
                            )}
                            <button
                              type="button"
                              role="tab"
                              aria-selected={studioTab === "cases"}
                              className={`subnav-tab${studioTab === "cases" ? " active" : ""}`}
                              onClick={() => setStudioTab("cases")}
                            >
                              {qDraft.type === "MCQ"
                                ? `Options (${qDraft.options.length})`
                                : `Tests (${qDraft.test_cases.length})`}
                            </button>
                          </div>
                          <button
                            type="button"
                            className={`btn-icon${showPreview ? " active" : ""}`}
                            onClick={() => setShowPreview((v) => !v)}
                            title={showPreview ? "Hide preview" : "Show preview"}
                            aria-label={showPreview ? "Hide preview" : "Show preview"}
                          >
                            {showPreview ? <EyeOff size={14} /> : <Eye size={14} />}
                          </button>
                        </div>

                        {studioTab === "markdown" && (
                          <>
                            <div className="md-toolbar">
                              <button type="button" className="btn-icon" title="Heading" onClick={() => wrapMarkdown("## ", "", "Heading")}>
                                <Heading2 size={14} />
                              </button>
                              <button type="button" className="btn-icon" title="Bold (Ctrl+B)" onClick={() => wrapMarkdown("**", "**", "bold text")}>
                                <Bold size={13} />
                              </button>
                              <button type="button" className="btn-icon" title="Inline code" onClick={() => wrapMarkdown("`", "`", "code")}>
                                <Code2 size={14} />
                              </button>
                              <button type="button" className="btn-icon" title="List" onClick={() => insertMarkdown("- Item 1\n- Item 2\n")}>
                                <List size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn-icon"
                                title="Table"
                                onClick={() => insertMarkdown("| Input | Output |\n| --- | --- |\n| `a` | `b` |\n")}
                              >
                                <Table size={14} />
                              </button>
                              <button
                                type="button"
                                className="btn-icon"
                                title="Code block"
                                onClick={() => wrapMarkdown("```\n", "\n```", "example")}
                              >
                                <FileCode2 size={14} />
                              </button>
                            </div>
                            <textarea
                              ref={mdRef}
                              className="md-editor-area"
                              placeholder="Write the problem statement in Markdown..."
                              value={qDraft.prompt}
                              onChange={(e) => patchDraft({ prompt: e.target.value })}
                              onKeyDown={(e) => {
                                if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "b") {
                                  e.preventDefault();
                                  wrapMarkdown("**", "**", "bold text");
                                }
                              }}
                            />
                          </>
                        )}

                        {studioTab === "starter" && qDraft.type === "CODING" && (
                          <div style={{ display: "flex", flexDirection: "column", flex: 1, minHeight: 0 }}>
                            <div className="studio-meta-bar">
                              <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>Default Language</span>
                              <select
                                className="select-sm"
                                value={qDraft.default_language_id}
                                onChange={(e) => patchDraft({ default_language_id: Number(e.target.value) })}
                              >
                                {LANGUAGES.map((l) => (
                                  <option key={l.id} value={l.id}>
                                    {l.label}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <textarea
                              className="md-editor-area"
                              placeholder="Optional starter code shown in the editor..."
                              value={qDraft.starter_code}
                              onChange={(e) => patchDraft({ starter_code: e.target.value })}
                            />
                          </div>
                        )}

                        {studioTab === "cases" && qDraft.type === "MCQ" && (
                          <div className="studio-subpane-scroll">
                            <div className="panel-card-head">
                              <h3>Answer Options</h3>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setQDraft((prev) => ({
                                    ...prev,
                                    options: [
                                      ...prev.options,
                                      {
                                        order_index: prev.options.length + 1,
                                        label: String.fromCharCode(65 + prev.options.length),
                                        body: "",
                                        is_correct: false,
                                      },
                                    ],
                                  }));
                                  setQDirty(true);
                                }}
                              >
                                <Plus size={12} /> Option
                              </button>
                            </div>
                            {qDraft.options.map((opt, idx) => (
                              <div
                                key={idx}
                                className="compact-row"
                                style={{ display: "grid", gridTemplateColumns: "36px 1fr auto auto", gap: 8, alignItems: "center" }}
                              >
                                <input
                                  className="input-sm mono"
                                  style={{ textAlign: "center" }}
                                  value={opt.label}
                                  onChange={(e) => updateOption(idx, { label: e.target.value })}
                                />
                                <input
                                  className="input-sm"
                                  placeholder="Option text"
                                  value={opt.body}
                                  onChange={(e) => updateOption(idx, { body: e.target.value })}
                                />
                                <label className="checkbox-row">
                                  <input
                                    type="radio"
                                    name="correct-opt"
                                    checked={Boolean(opt.is_correct)}
                                    onChange={() => updateOption(idx, { is_correct: true })}
                                  />
                                  Correct
                                </label>
                                <button
                                  type="button"
                                  className="btn-icon"
                                  onClick={() => {
                                    setQDraft((prev) => ({
                                      ...prev,
                                      options: prev.options.filter((_, i) => i !== idx),
                                    }));
                                    setQDirty(true);
                                  }}
                                >
                                  <Trash2 size={13} />
                                </button>
                              </div>
                            ))}
                          </div>
                        )}

                        {studioTab === "cases" && qDraft.type === "CODING" && (
                          <div className="studio-subpane-scroll">
                            <div className="panel-card-head">
                              <h3>Test Cases</h3>
                              <button
                                type="button"
                                className="btn btn-sm"
                                onClick={() => {
                                  setQDraft((prev) => ({
                                    ...prev,
                                    test_cases: [
                                      ...prev.test_cases,
                                      {
                                        order_index: prev.test_cases.length + 1,
                                        input: "",
                                        expected_output: "",
                                        is_hidden: true,
                                        points: 5,
                                      },
                                    ],
                                  }));
                                  setQDirty(true);
                                }}
                              >
                                <Plus size={12} /> Test Case
                              </button>
                            </div>
                            {qDraft.test_cases.map((tc, idx) => (
                              <div key={idx} className="compact-row">
                                <div className="form-grid-2" style={{ marginBottom: 8 }}>
                                  <div>
                                    <div style={{ fontSize: 10.5, color: "var(--fg-muted)", marginBottom: 3 }}>INPUT</div>
                                    <textarea
                                      className="textarea mono"
                                      rows={2}
                                      value={tc.input}
                                      onChange={(e) => updateTestCase(idx, { input: e.target.value })}
                                    />
                                  </div>
                                  <div>
                                    <div style={{ fontSize: 10.5, color: "var(--fg-muted)", marginBottom: 3 }}>EXPECTED OUTPUT</div>
                                    <textarea
                                      className="textarea mono"
                                      rows={2}
                                      value={tc.expected_output}
                                      onChange={(e) => updateTestCase(idx, { expected_output: e.target.value })}
                                    />
                                  </div>
                                </div>
                                <div className="toolbar-group" style={{ justifyContent: "space-between" }}>
                                  <div className="toolbar-group">
                                    <label className="checkbox-row">
                                      <input
                                        type="checkbox"
                                        checked={tc.is_hidden}
                                        onChange={(e) => updateTestCase(idx, { is_hidden: e.target.checked })}
                                      />
                                      Hidden
                                    </label>
                                    <input
                                      type="number"
                                      min={0}
                                      className="input-sm tabular"
                                      style={{ width: 64 }}
                                      value={tc.points}
                                      onChange={(e) => updateTestCase(idx, { points: Number(e.target.value) })}
                                    />
                                    <span style={{ fontSize: 11, color: "var(--fg-muted)" }}>pts</span>
                                  </div>
                                  <button
                                    type="button"
                                    className="btn-icon"
                                    onClick={() => {
                                      setQDraft((prev) => ({
                                        ...prev,
                                        test_cases: prev.test_cases.filter((_, i) => i !== idx),
                                      }));
                                      setQDirty(true);
                                    }}
                                  >
                                    <Trash2 size={13} />
                                  </button>
                                </div>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>

                      {showPreview && (
                        <>
                          <SplitHandle
                            onDelta={(d) => setPreviewWidth((w) => Math.min(640, Math.max(240, w - d)))}
                            onReset={() => setPreviewWidth(380)}
                          />
                          <div className="studio-preview-col" style={{ width: previewWidth }}>
                            <div className="studio-preview-head">
                              <span>Student Preview</span>
                              <span className="tag tag-accent">{qDraft.points} pts</span>
                            </div>
                            <div className="studio-preview-scroll">
                              <h2 style={{ margin: "0 0 10px", fontSize: 17 }}>{qDraft.title || "Untitled"}</h2>
                              <MarkdownText text={qDraft.prompt} />
                              {qDraft.type === "MCQ" &&
                                qDraft.options.map((o, i) => (
                                  <div key={i} className={`preview-opt${o.is_correct ? " correct" : ""}`}>
                                    <span className="tag mono">{o.label}</span>
                                    <span>{o.body || "(empty)"}</span>
                                  </div>
                                ))}
                              {qDraft.type === "CODING" && firstPublicTest && (
                                <>
                                  <div className="preview-io">
                                    <div className="preview-io-head">Sample Input</div>
                                    <pre>{firstPublicTest.input || "(empty)"}</pre>
                                  </div>
                                  <div className="preview-io">
                                    <div className="preview-io-head">Sample Output</div>
                                    <pre>{firstPublicTest.expected_output || "(empty)"}</pre>
                                  </div>
                                </>
                              )}
                            </div>
                          </div>
                        </>
                      )}
                    </>
                  )}
                </div>
              )}

              {/* ---------- TAB 2: SUBMISSIONS (LIVE) ---------- */}
              {tab === "submissions" && (
                <div className="faculty-scroll">
                  <div className="panel-card-head">
                    <h2>Live Sessions & Submissions</h2>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void refreshLiveData(selectedExam.id)}
                    >
                      <RefreshCw size={12} /> Refresh
                    </button>
                  </div>
                  {loadingLive && sessions.length === 0 ? (
                    <TableSkeleton rows={5} cols={7} />
                  ) : liveError && sessions.length === 0 ? (
                    <div className="panel-card empty-state">
                      <p style={{ color: "var(--danger-fg)" }}>{liveError}</p>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void refreshLiveData(selectedExam.id)}
                      >
                        <RefreshCw size={12} /> Retry
                      </button>
                    </div>
                  ) : sessions.length === 0 ? (
                    <div className="panel-card empty-state">
                      <p>No students have joined this assessment yet.</p>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleCopyCode(selectedExam.code || selectedExam.id)}
                      >
                        <Copy size={12} /> Copy Exam Code ({selectedExam.code || selectedExam.id.slice(0, 6)})
                      </button>
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Roll No.</th>
                            <th>Terminal</th>
                            <th>Status</th>
                            <th>AI Hints</th>
                            <th>Score</th>
                            <th>Updated</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {sessions.map((s) => (
                            <tr key={s.id}>
                              <td className="mono">{s.roll_number}</td>
                              <td className="mono" style={{ color: "var(--fg-muted)" }}>
                                {s.client_ip} ({s.windows_user || "—"})
                              </td>
                              <td>
                                <span className={statusTagClass(s.status)}>{s.status}</span>
                              </td>
                              <td className="tabular">
                                {s.ai_prompts_used} / {selectedExam.max_ai_prompts}
                              </td>
                              <td className="tabular">
                                {s.score !== null && s.max_score !== null
                                  ? `${s.score.toFixed(1)} / ${s.max_score.toFixed(1)}`
                                  : "—"}
                              </td>
                              <td style={{ color: "var(--fg-muted)" }}>{formatDateTime(s.updated_at)}</td>
                              <td>
                                <div className="toolbar-group">
                                  <button
                                    type="button"
                                    className="btn btn-primary btn-sm"
                                    disabled={gradingId === s.id}
                                    onClick={() => void handleGradeSession(s.id)}
                                  >
                                    {gradingId === s.id ? "Grading..." : "Grade"}
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-sm"
                                    onClick={() => {
                                      setLastGradeResult(null);
                                      setInspectSession(s);
                                    }}
                                  >
                                    View
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-danger btn-sm"
                                    onClick={() => void handleUnlockSession(s.id)}
                                  >
                                    Reset
                                  </button>
                                </div>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {sessionsTotal > PAGE_SIZE && (
                    <div className="toolbar-group" style={{ justifyContent: "space-between", marginTop: 12 }}>
                      <span className="tag tag-plain tabular">
                        Showing {sessionsOffset + 1}–{Math.min(sessionsOffset + PAGE_SIZE, sessionsTotal)} of {sessionsTotal}
                      </span>
                      <div className="toolbar-group">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={sessionsOffset === 0}
                          onClick={() => setSessionsOffset((o) => Math.max(0, o - PAGE_SIZE))}
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={sessionsOffset + PAGE_SIZE >= sessionsTotal}
                          onClick={() => setSessionsOffset((o) => o + PAGE_SIZE)}
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ---------- TAB 3: AUDIT LOGS (LIVE) ---------- */}
              {tab === "audit" && (
                <div className="faculty-scroll">
                  <div className="panel-card-head">
                    <h2>AI Interaction Audit Logs</h2>
                    <input
                      className="input"
                      style={{ width: 260, height: 28, padding: "0 9px" }}
                      placeholder="Search logs..."
                      value={auditFilter}
                      onChange={(e) => setAuditFilter(e.target.value)}
                    />
                  </div>
                  {loadingLive && auditLogs.length === 0 ? (
                    <TableSkeleton rows={5} cols={5} />
                  ) : liveError && auditLogs.length === 0 ? (
                    <div className="panel-card empty-state">
                      <p style={{ color: "var(--danger-fg)" }}>{liveError}</p>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => void refreshLiveData(selectedExam.id)}
                      >
                        <RefreshCw size={12} /> Retry
                      </button>
                    </div>
                  ) : auditLogs.length === 0 ? (
                    <div className="panel-card empty-state">
                      <p>{auditFilter.trim() ? "No audit logs match your search." : "No AI interactions recorded yet."}</p>
                      {auditFilter.trim() && (
                        <button type="button" className="btn btn-sm" onClick={() => setAuditFilter("")}>
                          Clear search
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="table-wrap">
                      <table className="data-table">
                        <thead>
                          <tr>
                            <th>Roll No.</th>
                            <th>Question</th>
                            <th>Prompt</th>
                            <th>Response</th>
                            <th>Time</th>
                          </tr>
                        </thead>
                        <tbody>
                          {auditLogs.map((l) => (
                            <tr key={l.id}>
                              <td className="mono">{l.roll_number}</td>
                              <td style={{ color: "var(--fg-muted)" }}>{l.question_title || "—"}</td>
                              <td style={{ maxWidth: 280, whiteSpace: "pre-wrap" }}>{l.prompt}</td>
                              <td style={{ maxWidth: 420, whiteSpace: "pre-wrap" }}>{l.response}</td>
                              <td style={{ whiteSpace: "nowrap", color: "var(--fg-muted)" }}>
                                {formatDateTime(l.created_at)}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                  {auditTotal > PAGE_SIZE && (
                    <div className="toolbar-group" style={{ justifyContent: "space-between", marginTop: 12 }}>
                      <span className="tag tag-plain tabular">
                        Showing {auditOffset + 1}–{Math.min(auditOffset + PAGE_SIZE, auditTotal)} of {auditTotal}
                      </span>
                      <div className="toolbar-group">
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={auditOffset === 0}
                          onClick={() => setAuditOffset((o) => Math.max(0, o - PAGE_SIZE))}
                        >
                          Previous
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={auditOffset + PAGE_SIZE >= auditTotal}
                          onClick={() => setAuditOffset((o) => o + PAGE_SIZE)}
                        >
                          Next
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}

              {/* ---------- TAB 4: SETTINGS & SCHEDULE ---------- */}
              {tab === "settings" && (
                <div className="faculty-scroll">
                  <form className="panel-card" style={{ maxWidth: 740 }} onSubmit={handleSaveExamSettings} noValidate>
                    <div className="panel-card-head">
                      <h3>Assessment Configuration</h3>
                      <span className={editExam.is_graded ? "tag tag-danger" : "tag tag-accent"}>
                        {editExam.is_graded ? "Graded" : "Practice"}
                      </span>
                    </div>

                    <div className="form-grid-2">
                      <div className="field">
                        <label htmlFor="edit-exam-title">Title</label>
                        <input
                          ref={editExamTitleRef}
                          id="edit-exam-title"
                          className="input"
                          value={editExam.title}
                          aria-invalid={Boolean(editExamTouched && editExamTitleError)}
                          aria-describedby={editExamTitleError ? "edit-exam-title-err" : undefined}
                          onChange={(e) => {
                            const val = e.target.value;
                            patchEditExam({ title: val });
                            if (editExamTouched) {
                              setEditExamTitleError(val.trim() ? "" : "Assessment title cannot be empty.");
                            }
                          }}
                          onBlur={() => {
                            setEditExamTouched(true);
                            setEditExamTitleError(editExam.title.trim() ? "" : "Assessment title cannot be empty.");
                          }}
                          required
                        />
                        {editExamTouched && editExamTitleError && (
                          <div id="edit-exam-title-err" className="field-error" role="alert">
                            {editExamTitleError}
                          </div>
                        )}
                      </div>
                      <div className="field">
                        <label htmlFor="edit-exam-code">Short Exam Code</label>
                        <input
                          id="edit-exam-code"
                          className="input mono"
                          maxLength={16}
                          placeholder="e.g., DSA-MID"
                          value={editExam.code}
                          onChange={(e) => patchEditExam({ code: e.target.value.toUpperCase() })}
                        />
                      </div>
                    </div>

                    <div className="field">
                      <label htmlFor="edit-exam-desc">Instructions (Markdown, shown in pre-exam lobby)</label>
                      <textarea
                        id="edit-exam-desc"
                        className="textarea mono"
                        rows={5}
                        value={editExam.description}
                        onChange={(e) => patchEditExam({ description: e.target.value })}
                      />
                    </div>

                    <div className="form-grid-3">
                      <div className="field">
                        <label htmlFor="edit-exam-status">Status</label>
                        <select
                          id="edit-exam-status"
                          className="select"
                          value={editExam.status}
                          onChange={(e) => patchEditExam({ status: e.target.value as ExamStatus })}
                        >
                          <option value="DRAFT">Draft</option>
                          <option value="PUBLISHED">Published</option>
                          <option value="CLOSED">Closed</option>
                        </select>
                      </div>
                      <div className="field">
                        <label htmlFor="edit-exam-duration">Duration (min)</label>
                        <input
                          id="edit-exam-duration"
                          type="number"
                          min={1}
                          className="input tabular"
                          value={editExam.duration_minutes}
                          onChange={(e) => patchEditExam({ duration_minutes: Number(e.target.value) })}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="edit-exam-prompts">Max AI Hints</label>
                        <input
                          id="edit-exam-prompts"
                          type="number"
                          min={0}
                          className="input tabular"
                          value={editExam.max_ai_prompts}
                          onChange={(e) => patchEditExam({ max_ai_prompts: Number(e.target.value) })}
                        />
                      </div>
                    </div>

                    <div className="form-grid-2">
                      <div className="field">
                        <label htmlFor="edit-exam-starts">Opens At (optional)</label>
                        <input
                          id="edit-exam-starts"
                          type="datetime-local"
                          className="input"
                          value={editExam.starts_at}
                          onChange={(e) => patchEditExam({ starts_at: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label htmlFor="edit-exam-ends">Closes At (optional)</label>
                        <input
                          id="edit-exam-ends"
                          type="datetime-local"
                          className="input"
                          value={editExam.ends_at}
                          onChange={(e) => patchEditExam({ ends_at: e.target.value })}
                        />
                      </div>
                    </div>

                    <div className="field">
                      <label>Allowed Coding Languages</label>
                      <div className="toolbar-group" style={{ gap: 14, paddingTop: 4 }}>
                        {LANGUAGES.map((lang) => (
                          <label key={lang.id} className="checkbox-row">
                            <input
                              type="checkbox"
                              checked={editExam.allowed_language_ids.includes(lang.id)}
                              onChange={() =>
                                patchEditExam({
                                  allowed_language_ids: toggleLanguage(editExam.allowed_language_ids, lang.id),
                                })
                              }
                            />
                            {lang.label}
                          </label>
                        ))}
                      </div>
                    </div>

                    <div className="field">
                      <div className="toolbar-group" style={{ gap: 18 }}>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={editExam.shuffle_questions}
                            onChange={(e) => patchEditExam({ shuffle_questions: e.target.checked })}
                          />
                          Shuffle question order per candidate
                        </label>
                        <label className="checkbox-row">
                          <input
                            type="checkbox"
                            checked={editExam.shuffle_options}
                            onChange={(e) => patchEditExam({ shuffle_options: e.target.checked })}
                          />
                          Shuffle MCQ options per candidate
                        </label>
                      </div>
                    </div>

                    <div className="field">
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={editExam.is_graded}
                          onChange={(e) => patchEditExam({ is_graded: e.target.checked })}
                        />
                        Graded exam (requires Exam_Kiosk account and enforces strict server deadline)
                      </label>
                    </div>

                    <div className="toolbar-group" style={{ justifyContent: "space-between", marginTop: 18 }}>
                      <button
                        type="button"
                        className="btn btn-danger"
                        onClick={() => {
                          setDeleteConfirmText("");
                          setDeleteExamModalOpen(true);
                        }}
                      >
                        <Trash2 size={13} /> Delete
                      </button>
                      <button type="submit" className="btn btn-primary" aria-busy={savingExam} disabled={savingExam}>
                        <Save size={13} /> {savingExam ? "Saving..." : settingsDirty ? "Save Settings*" : "Save Settings"}
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </>
          )}
        </main>
      </div>
      )}

      {/* Modal: New Assessment */}
      {showNewExamModal && (
        <Modal
          title="New Assessment"
          onClose={() => !creatingExam && setShowNewExamModal(false)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                disabled={creatingExam}
                onClick={() => setShowNewExamModal(false)}
              >
                Cancel
              </button>
              <button
                type="submit"
                form="new-exam-form"
                className="btn btn-primary"
                aria-busy={creatingExam}
                disabled={creatingExam}
              >
                {creatingExam ? "Creating..." : "Create Assessment"}
              </button>
            </>
          }
        >
          <form id="new-exam-form" onSubmit={handleCreateExam} noValidate>
            <div className="form-grid-2">
              <div className="field">
                <label htmlFor="new-exam-title">Title</label>
                <input
                  ref={newExamTitleRef}
                  id="new-exam-title"
                  className="input"
                  placeholder="Data Structures Midterm"
                  value={newExam.title}
                  aria-invalid={Boolean(newExamTouched && newExamTitleError)}
                  aria-describedby={newExamTitleError ? "new-exam-title-err" : undefined}
                  onChange={(e) => {
                    const val = e.target.value;
                    setNewExam({ ...newExam, title: val });
                    if (newExamTouched) {
                      setNewExamTitleError(val.trim() ? "" : "Enter a title for this assessment.");
                    }
                  }}
                  onBlur={() => {
                    setNewExamTouched(true);
                    setNewExamTitleError(newExam.title.trim() ? "" : "Enter a title for this assessment.");
                  }}
                  required
                />
                {newExamTouched && newExamTitleError && (
                  <div id="new-exam-title-err" className="field-error" role="alert">
                    {newExamTitleError}
                  </div>
                )}
              </div>
              <div className="field">
                <label htmlFor="new-exam-code">Code (auto if blank)</label>
                <input
                  id="new-exam-code"
                  className="input mono"
                  maxLength={16}
                  placeholder="DSA-MID"
                  value={newExam.code}
                  onChange={(e) => setNewExam({ ...newExam, code: e.target.value.toUpperCase() })}
                />
              </div>
            </div>
            <div className="field">
              <label htmlFor="new-exam-desc">Lobby Instructions (Markdown)</label>
              <textarea
                id="new-exam-desc"
                className="textarea mono"
                rows={3}
                value={newExam.description}
                onChange={(e) => setNewExam({ ...newExam, description: e.target.value })}
              />
            </div>
            <div className="form-grid-3">
              <div className="field">
                <label htmlFor="new-exam-status">Status</label>
                <select
                  id="new-exam-status"
                  className="select"
                  value={newExam.status}
                  onChange={(e) => setNewExam({ ...newExam, status: e.target.value as ExamStatus })}
                >
                  <option value="DRAFT">Draft</option>
                  <option value="PUBLISHED">Published</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="new-exam-duration">Duration (min)</label>
                <input
                  id="new-exam-duration"
                  type="number"
                  min={1}
                  className="input tabular"
                  value={newExam.duration_minutes}
                  onChange={(e) => setNewExam({ ...newExam, duration_minutes: Number(e.target.value) })}
                />
              </div>
              <div className="field">
                <label htmlFor="new-exam-prompts">Max AI Hints</label>
                <input
                  id="new-exam-prompts"
                  type="number"
                  min={0}
                  className="input tabular"
                  value={newExam.max_ai_prompts}
                  onChange={(e) => setNewExam({ ...newExam, max_ai_prompts: Number(e.target.value) })}
                />
              </div>
            </div>
            <div className="form-grid-2">
              <div className="field">
                <label htmlFor="new-exam-starts">Opens At (optional)</label>
                <input
                  id="new-exam-starts"
                  type="datetime-local"
                  className="input"
                  value={newExam.starts_at}
                  onChange={(e) => setNewExam({ ...newExam, starts_at: e.target.value })}
                />
              </div>
              <div className="field">
                <label htmlFor="new-exam-ends">Closes At (optional)</label>
                <input
                  id="new-exam-ends"
                  type="datetime-local"
                  className="input"
                  value={newExam.ends_at}
                  onChange={(e) => setNewExam({ ...newExam, ends_at: e.target.value })}
                />
              </div>
            </div>
            <div className="field">
              <label>Allowed Coding Languages</label>
              <div className="toolbar-group" style={{ gap: 12, paddingTop: 4 }}>
                {LANGUAGES.map((lang) => (
                  <label key={lang.id} className="checkbox-row">
                    <input
                      type="checkbox"
                      checked={newExam.allowed_language_ids.includes(lang.id)}
                      onChange={() =>
                        setNewExam({
                          ...newExam,
                          allowed_language_ids: toggleLanguage(newExam.allowed_language_ids, lang.id),
                        })
                      }
                    />
                    {lang.label}
                  </label>
                ))}
              </div>
            </div>
            <div className="toolbar-group" style={{ gap: 16, marginBottom: 10 }}>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={newExam.shuffle_questions}
                  onChange={(e) => setNewExam({ ...newExam, shuffle_questions: e.target.checked })}
                />
                Shuffle questions
              </label>
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={newExam.shuffle_options}
                  onChange={(e) => setNewExam({ ...newExam, shuffle_options: e.target.checked })}
                />
                Shuffle MCQ options
              </label>
            </div>
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={newExam.is_graded}
                onChange={(e) => setNewExam({ ...newExam, is_graded: e.target.checked })}
              />
              Graded exam (kiosk account + strict deadline)
            </label>
          </form>
        </Modal>
      )}

      {/* Modal: AI Question Generator */}
      {showGenModal && (
        <Modal
          title="Generate Questions with AI"
          wide
          onClose={() => !generating && !savingGenerated && setShowGenModal(false)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                disabled={savingGenerated}
                onClick={() => setShowGenModal(false)}
              >
                Close
              </button>
              <button
                type="button"
                className="btn btn-success"
                aria-busy={savingGenerated}
                disabled={savingGenerated || genDrafts.filter((d) => d.selected).length === 0}
                onClick={() => void handleImportGenerated()}
              >
                {savingGenerated ? "Adding..." : `Add Selected (${genDrafts.filter((d) => d.selected).length})`}
              </button>
            </>
          }
        >
          <form onSubmit={handleGenerateAI} className="panel-card" style={{ background: "var(--bg-canvas)" }}>
            <div className="field">
              <label htmlFor="gen-topic">Topic / Syllabus Area</label>
              <input
                id="gen-topic"
                className="input"
                placeholder="e.g., Graph BFS/DFS, SQL joins, Sliding window"
                value={genForm.topic}
                onChange={(e) => setGenForm({ ...genForm, topic: e.target.value })}
                required
              />
            </div>
            <div className="form-grid-3">
              <div className="field">
                <label htmlFor="gen-type">Type</label>
                <select
                  id="gen-type"
                  className="select"
                  value={genForm.type}
                  onChange={(e) =>
                    setGenForm({ ...genForm, type: e.target.value as "CODING" | "MCQ" | "MIXED" })
                  }
                >
                  <option value="MIXED">Mixed</option>
                  <option value="CODING">Coding only</option>
                  <option value="MCQ">MCQ only</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="gen-diff">Difficulty</label>
                <select
                  id="gen-diff"
                  className="select"
                  value={genForm.difficulty}
                  onChange={(e) =>
                    setGenForm({ ...genForm, difficulty: e.target.value as "EASY" | "MEDIUM" | "HARD" })
                  }
                >
                  <option value="EASY">Easy</option>
                  <option value="MEDIUM">Medium</option>
                  <option value="HARD">Hard</option>
                </select>
              </div>
              <div className="field">
                <label htmlFor="gen-count">Count (1–20)</label>
                <input
                  id="gen-count"
                  type="number"
                  min={1}
                  max={20}
                  className="input tabular"
                  value={genForm.count}
                  onChange={(e) => setGenForm({ ...genForm, count: Number(e.target.value) })}
                />
              </div>
            </div>
            {genForm.type !== "MCQ" && (
              <div className="form-grid-2" style={{ marginBottom: 12 }}>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="gen-lang">Default Language</label>
                  <select
                    id="gen-lang"
                    className="select"
                    value={genForm.default_language_id}
                    onChange={(e) => setGenForm({ ...genForm, default_language_id: Number(e.target.value) })}
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field" style={{ marginBottom: 0 }}>
                  <label htmlFor="gen-tests-count">Test Cases per Coding Q (1–10)</label>
                  <input
                    id="gen-tests-count"
                    type="number"
                    min={1}
                    max={10}
                    className="input tabular"
                    value={genForm.test_cases_count}
                    onChange={(e) => setGenForm({ ...genForm, test_cases_count: Number(e.target.value) })}
                  />
                </div>
              </div>
            )}
            <div className="toolbar-group" style={{ justifyContent: "space-between" }}>
              <span style={{ fontSize: 11.5, color: "var(--fg-muted)" }}>
                {questions.length > 0
                  ? `Aware of ${questions.length} existing question(s) to avoid duplicates.`
                  : "Generates fresh questions with neutral titles and headings."}
              </span>
              <button type="submit" className="btn btn-primary" aria-busy={generating} disabled={generating}>
                <Sparkles size={13} />
                {generating ? "Generating..." : "Generate Drafts"}
              </button>
            </div>
          </form>

          {genDrafts.length > 0 && (
            <>
              <div className="panel-card-head" style={{ marginBottom: 8 }}>
                <h3>Generated Drafts</h3>
                {genModel && <span className="tag mono">{genModel}</span>}
              </div>
              {genDrafts.map((d, idx) => {
                const isValid = Boolean(d.title?.trim() && d.prompt?.trim());
                const hasCorrect = d.type !== "MCQ" || d.options.some((o) => o.is_correct);
                return (
                <div key={idx} className="compact-row">
                  <label className="checkbox-row" style={{ alignItems: "flex-start", width: "100%" }}>
                    <input
                      type="checkbox"
                      style={{ marginTop: 3 }}
                      checked={d.selected && isValid}
                      disabled={!isValid}
                      onChange={(e) =>
                        setGenDrafts((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item)),
                        )
                      }
                    />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <div className="toolbar-group" style={{ marginBottom: 6, flexWrap: "wrap" }}>
                        <span className={d.type === "MCQ" ? "tag tag-accent" : "tag tag-success"}>{d.type}</span>
                        <strong>{d.title || "Untitled draft"}</strong>
                        <span className="tag tabular">{d.points} pts</span>
                        {!isValid && <span className="tag tag-danger">Missing title or prompt</span>}
                        {!hasCorrect && <span className="tag tag-warning">No correct option marked</span>}
                      </div>
                      <MarkdownText text={d.prompt} />
                      {d.type === "MCQ" && d.options.length > 0 && (
                        <div style={{ marginTop: 8, display: "grid", gap: 4 }}>
                          {d.options.map((opt, oi) => (
                            <div
                              key={oi}
                              style={{
                                fontSize: 12.5,
                                padding: "4px 8px",
                                border: "1px solid var(--border)",
                                background: opt.is_correct ? "var(--accent-soft)" : "var(--bg-canvas)",
                                display: "flex",
                                gap: 8,
                                alignItems: "baseline",
                              }}
                            >
                              <strong className="mono">{opt.label || String.fromCharCode(65 + oi)}.</strong>
                              <span style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>{opt.body}</span>
                              {opt.is_correct && <span className="tag tag-success">Correct</span>}
                            </div>
                          ))}
                        </div>
                      )}
                      {d.type === "CODING" && (
                        <div className="toolbar-group" style={{ marginTop: 6, fontSize: 12, color: "var(--fg-muted)" }}>
                          <span>{getLang(d.default_language_id).label}</span>
                          <span>·</span>
                          <span className="tabular">{d.test_cases.length} test case(s)</span>
                        </div>
                      )}
                    </div>
                  </label>
                </div>
                );
              })}
            </>
          )}
        </Modal>
      )}

      {/* Modal: Inspect Submission */}
      {inspectSession && (
        <Modal
          title={`Submission · ${inspectSession.roll_number}`}
          wide
          onClose={() => setInspectSession(null)}
          footer={
            <>
              <button
                type="button"
                className="btn btn-primary"
                aria-busy={gradingId === inspectSession.id}
                disabled={gradingId === inspectSession.id}
                onClick={() => void handleGradeSession(inspectSession.id)}
              >
                {gradingId === inspectSession.id ? "Grading..." : "Run Auto-Grader"}
              </button>
              <button type="button" className="btn" onClick={() => setInspectSession(null)}>
                Close
              </button>
            </>
          }
        >
          {lastGradeResult && lastGradeResult.session_id === inspectSession.id && (
            <div className="panel-card" style={{ background: "var(--bg-canvas)" }}>
              <div className="panel-card-head">
                <h3>Grading Breakdown</h3>
                <span className="tag tag-success tabular">
                  {lastGradeResult.score.toFixed(1)} / {lastGradeResult.max_score.toFixed(1)}
                </span>
              </div>
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th>Question</th>
                      <th>Type</th>
                      <th>Status</th>
                      <th>Tests</th>
                      <th>Score</th>
                    </tr>
                  </thead>
                  <tbody>
                    {lastGradeResult.results.map((r) => (
                      <tr key={r.question_id}>
                        <td>{r.title}</td>
                        <td>
                          <span className="tag">{r.type}</span>
                        </td>
                        <td>
                          <span className={statusTagClass(r.status)}>{r.status}</span>
                        </td>
                        <td className="tabular">
                          {r.passed_tests} / {r.total_tests}
                        </td>
                        <td className="tabular">
                          {r.score_awarded.toFixed(1)} / {r.max_points}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {questions.map((q, idx) => {
            const ans = inspectSession.answers?.[q.id];
            const selectedOpt = q.options?.find((o) => o.id === ans?.selected_option_id);
            return (
              <div key={q.id} className="panel-card" style={{ background: "var(--bg-canvas)" }}>
                <div className="panel-card-head">
                  <h3>
                    Q{idx + 1}. {q.title}
                  </h3>
                  <span className={q.type === "MCQ" ? "tag tag-accent" : "tag tag-success"}>{q.type}</span>
                </div>
                {q.type === "MCQ" ? (
                  <div style={{ fontSize: 13 }}>
                    {selectedOpt ? (
                      <span className={selectedOpt.is_correct ? "tag tag-success" : "tag tag-danger"}>
                        {selectedOpt.label}: {selectedOpt.body}
                      </span>
                    ) : (
                      <span style={{ color: "var(--fg-subtle)" }}>Unanswered</span>
                    )}
                  </div>
                ) : (
                  <pre
                    className="console-pre"
                    style={{
                      background: "var(--bg-inset)",
                      padding: 10,
                      border: "1px solid var(--border-default)",
                    }}
                  >
                    {ans?.code || "(no code submitted)"}
                  </pre>
                )}
              </div>
            );
          })}
        </Modal>
      )}

      {/* Modal: Unsaved Changes Guard */}
      {pendingNav && (
        <Modal
          title="Unsaved Changes"
          onClose={() => setPendingNav(null)}
          footer={
            <>
              <button type="button" className="btn" onClick={() => setPendingNav(null)}>
                Stay &amp; Edit
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const action = pendingNav.run;
                  setPendingNav(null);
                  setQDirty(false);
                  setSettingsDirty(false);
                  action();
                }}
              >
                Discard Changes
              </button>
            </>
          }
        >
          <p style={{ margin: 0, color: "var(--fg-muted)" }}>{pendingNav.label}</p>
        </Modal>
      )}

      {/* Modal: High-Stakes Delete Assessment (type-to-confirm) */}
      {deleteExamModalOpen && selectedExam && (
        <Modal
          title="Delete Assessment Permanently"
          onClose={() => !deletingExam && setDeleteExamModalOpen(false)}
          footer={
            <>
              <button
                type="button"
                className="btn"
                disabled={deletingExam}
                onClick={() => setDeleteExamModalOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-danger"
                aria-busy={deletingExam}
                disabled={
                  deletingExam ||
                  (deleteConfirmText.trim().toLowerCase() !== (selectedExam.code || "").trim().toLowerCase() &&
                    deleteConfirmText.trim().toLowerCase() !== selectedExam.title.trim().toLowerCase())
                }
                onClick={() => void handleDeleteExam()}
              >
                {deletingExam ? "Deleting..." : "Permanently Delete"}
              </button>
            </>
          }
        >
          <div className="alert alert-danger" role="alert">
            This permanently deletes <strong>{selectedExam.title}</strong>, including all{" "}
            <strong>{selectedExam.question_count}</strong> question(s),{" "}
            <strong>{selectedExam.session_count}</strong> student session(s), graded results, and AI audit logs. This
            cannot be undone.
          </div>
          <div className="field" style={{ marginBottom: 0 }}>
            <label htmlFor="delete-confirm-input">
              Type <span className="mono">{selectedExam.code || selectedExam.title}</span> to confirm
            </label>
            <input
              id="delete-confirm-input"
              className="input mono"
              placeholder={selectedExam.code || selectedExam.title}
              value={deleteConfirmText}
              onChange={(e) => setDeleteConfirmText(e.target.value)}
            />
          </div>
        </Modal>
      )}

      {/* Modal: Graceful Mid-Session Re-Authentication */}
      {reauthOpen && (
        <Modal
          title="Session Expired"
          onClose={() => {}}
          footer={
            <button
              type="submit"
              form="reauth-form"
              className="btn btn-primary"
              aria-busy={reauthing}
              disabled={reauthing}
            >
              {reauthing ? "Verifying..." : "Restore Session"}
            </button>
          }
        >
          <p style={{ margin: "0 0 12px", color: "var(--fg-muted)" }}>
            Your faculty session expired. Re-enter your access key to continue without losing unsaved edits.
          </p>
          <form id="reauth-form" onSubmit={handleReauth} autoComplete="off">
            <div className="field" style={{ marginBottom: 0 }}>
              <label htmlFor="reauth-key-input">Access Key</label>
              <input
                id="reauth-key-input"
                name="uep-reauth-key"
                type="password"
                className="input"
                autoComplete="new-password"
                autoCorrect="off"
                autoCapitalize="none"
                spellCheck={false}
                value={reauthKey}
                onChange={(e) => setReauthKey(e.target.value)}
                required
              />
            </div>
            {reauthError && (
              <div className="field-error" role="alert">
                {reauthError}
              </div>
            )}
          </form>
        </Modal>
      )}

      <CommandPalette
        open={cmdOpen}
        onClose={() => setCmdOpen(false)}
        commands={((): CommandItem[] => {
          const items: CommandItem[] = [
            {
              id: "new-exam",
              label: "New Assessment",
              group: "Create",
              icon: <Plus size={13} />,
              run: () => setShowNewExamModal(true),
            },
            {
              id: "toggle-sidebar",
              label: sidebarCollapsed ? "Show Assessments Sidebar" : "Hide Assessments Sidebar",
              group: "View",
              icon: <PanelLeftOpen size={13} />,
              run: () => setSidebarCollapsed((v) => !v),
            },
            {
              id: "toggle-preview",
              label: showPreview ? "Hide Student Preview" : "Show Student Preview",
              group: "View",
              icon: <Eye size={13} />,
              run: () => setShowPreview((v) => !v),
            },
            {
              id: "toggle-live",
              label: liveEnabled ? "Pause Live Updates" : "Resume Live Updates",
              group: "View",
              icon: <Radio size={13} />,
              run: () => setLiveEnabled((v) => !v),
            },
            {
              id: "cycle-theme",
              label: `Switch Theme (Current: ${prefs.theme})`,
              group: "View",
              run: cycleTheme,
            },
            {
              id: "font-inc",
              label: `Increase Text Size (${Math.round(prefs.fontScale * 100)}%)`,
              group: "Accessibility",
              run: () => stepFontScale(0.1),
            },
            {
              id: "font-dec",
              label: "Decrease Text Size",
              group: "Accessibility",
              run: () => stepFontScale(-0.1),
            },
            {
              id: "go-dashboard",
              label: "Go to Assessments Dashboard",
              group: "View",
              icon: <LayoutDashboard size={13} />,
              run: () =>
                guardUnsaved(qDirty || settingsDirty, "Discard unsaved changes before returning to Dashboard?", () =>
                  setView("dashboard"),
                ),
            },
          ];
          if (selectedExam) {
            items.push(
              {
                id: "copy-code",
                label: "Copy Exam Code",
                group: "Exam",
                hint: selectedExam.code,
                icon: <Copy size={13} />,
                run: () => handleCopyCode(selectedExam.code || selectedExam.id),
              },
              {
                id: "add-coding",
                label: "New Coding Question",
                group: "Create",
                icon: <Code2 size={13} />,
                run: () => {
                  setView("exam");
                  setTab("questions");
                  startNewQuestion("CODING");
                },
              },
              {
                id: "add-mcq",
                label: "New MCQ Question",
                group: "Create",
                icon: <ListChecks size={13} />,
                run: () => {
                  setView("exam");
                  setTab("questions");
                  startNewQuestion("MCQ");
                },
              },
              {
                id: "ai-gen",
                label: "Generate Questions with AI",
                group: "Create",
                icon: <Sparkles size={13} />,
                run: () => {
                  setView("exam");
                  setTab("questions");
                  setShowGenModal(true);
                },
              },
              {
                id: "tab-questions",
                label: "Go to Questions",
                group: "Tab",
                icon: <FileText size={13} />,
                run: () => {
                  setView("exam");
                  setTab("questions");
                },
              },
              {
                id: "tab-submissions",
                label: "Go to Submissions",
                group: "Tab",
                icon: <Users size={13} />,
                run: () => {
                  setView("exam");
                  setTab("submissions");
                },
              },
              {
                id: "tab-audit",
                label: "Go to Audit Logs",
                group: "Tab",
                icon: <ShieldAlert size={13} />,
                run: () => {
                  setView("exam");
                  setTab("audit");
                },
              },
              {
                id: "tab-settings",
                label: "Go to Settings",
                group: "Tab",
                icon: <Settings size={13} />,
                run: () => {
                  setView("exam");
                  setTab("settings");
                },
              },
            );
          }
          for (const ex of exams) {
            items.push({
              id: `exam-${ex.id}`,
              label: ex.title,
              group: "Switch",
              hint: ex.code,
              run: () => {
                guardUnsaved(qDirty || settingsDirty, "Discard unsaved changes before switching assessments?", () => {
                  setSelectedExamId(ex.id);
                  setView("exam");
                });
              },
            });
          }
          return items;
        })()}
      />

      <ToastStack items={toasts} onDismiss={dismissToast} />
    </div>
  );
}
