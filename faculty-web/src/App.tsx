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
  List,
  ListChecks,
  LogOut,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Radio,
  RefreshCw,
  Save,
  Settings,
  ShieldAlert,
  Sparkles,
  Table,
  Trash2,
  Users,
  X,
} from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";
import {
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
  verifyFacultyKey,
  type QuestionPayload,
} from "./api";
import { MarkdownText } from "./components/MarkdownText";
import { SplitHandle } from "./components/SplitHandle";
import {
  formatDateTime,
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

const FACULTY_KEY_STORAGE = "exam_platform_faculty_key";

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

export default function App() {
  const [facultyKey, setFacultyKey] = useState(() => sessionStorage.getItem(FACULTY_KEY_STORAGE) || "");
  const [keyInput, setKeyInput] = useState("");
  const [authed, setAuthed] = useState(false);
  const [authError, setAuthError] = useState("");
  const [checkingAuth, setCheckingAuth] = useState(false);

  // Flexible layout state
  const [sidebarWidth, setSidebarWidth] = useState(250);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [previewWidth, setPreviewWidth] = useState(380);
  const [showPreview, setShowPreview] = useState(true);

  // Live refresh state
  const [liveEnabled, setLiveEnabled] = useState(true);
  const [lastSync, setLastSync] = useState<string>("");

  const [exams, setExams] = useState<ExamSummary[]>([]);
  const [selectedExamId, setSelectedExamId] = useState<string | null>(null);
  const [tab, setTab] = useState<FacultyTab>("questions");

  const [questions, setQuestions] = useState<Question[]>([]);
  const [sessions, setSessions] = useState<FacultySession[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [auditFilter, setAuditFilter] = useState("");

  // Inline Markdown Question Studio state
  const [selectedQId, setSelectedQId] = useState<string | "NEW" | null>(null);
  const [studioTab, setStudioTab] = useState<StudioSubTab>("markdown");
  const [qDraft, setQDraft] = useState<QuestionPayload>(() => emptyQuestionDraft(1));
  const [qDirty, setQDirty] = useState(false);
  const [savingQuestion, setSavingQuestion] = useState(false);
  const mdRef = useRef<HTMLTextAreaElement | null>(null);

  const [banner, setBanner] = useState<{ type: "success" | "danger"; text: string } | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);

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

  const flash = useCallback((type: "success" | "danger", text: string) => {
    setBanner({ type, text });
    window.setTimeout(() => setBanner((b) => (b?.text === text ? null : b)), 3500);
  }, []);

  const refreshExams = useCallback(async (key: string, preserve = true) => {
    const list = await facultyListExams(key);
    setExams(list);
    setSelectedExamId((prev) => {
      if (list.length === 0) return null;
      if (preserve && prev && list.some((e) => e.id === prev)) return prev;
      return list[0].id;
    });
    setLastSync(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  }, []);

  const refreshLiveData = useCallback(async (key: string, examId: string) => {
    const [ss, logs] = await Promise.all([
      facultyListSessions(key, examId),
      facultyListAuditLogs(key, examId),
    ]);
    setSessions(ss);
    setAuditLogs(logs);
    setLastSync(new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }));
  }, []);

  const loadQuestions = useCallback(async (key: string, examId: string) => {
    const qs = await facultyListQuestions(key, examId);
    setQuestions(qs);
    if (qs.length > 0) {
      setSelectedQId(qs[0].id);
      setQDraft(questionToPayload(qs[0]));
      setQDirty(false);
    } else {
      setSelectedQId(null);
      setQDraft(emptyQuestionDraft(1));
      setQDirty(false);
    }
  }, []);

  // Verify saved key on mount
  useEffect(() => {
    if (!facultyKey) return;
    let cancelled = false;
    setCheckingAuth(true);
    verifyFacultyKey(facultyKey)
      .then((ok) => {
        if (cancelled) return;
        if (ok) {
          setAuthed(true);
          void refreshExams(facultyKey, false);
        } else {
          sessionStorage.removeItem(FACULTY_KEY_STORAGE);
          setFacultyKey("");
        }
      })
      .catch(() => {
        if (!cancelled) setAuthError("Unable to reach backend API.");
      })
      .finally(() => {
        if (!cancelled) setCheckingAuth(false);
      });
    return () => {
      cancelled = true;
    };
  }, [facultyKey, refreshExams]);

  // Load selected exam details when exam changes
  useEffect(() => {
    if (!authed || !facultyKey || !selectedExamId) return;
    void loadQuestions(facultyKey, selectedExamId);
    void refreshLiveData(facultyKey, selectedExamId);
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
        starts_at: toLocalDatetimeInput(exam.starts_at),
        ends_at: toLocalDatetimeInput(exam.ends_at),
      });
    }
  }, [authed, facultyKey, selectedExamId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Live 5-second auto-polling for exams KPIs, active sessions, and AI audit logs
  useEffect(() => {
    if (!authed || !facultyKey || !liveEnabled) return;
    const id = window.setInterval(() => {
      void refreshExams(facultyKey, true);
      if (selectedExamId) {
        void refreshLiveData(facultyKey, selectedExamId);
      }
    }, 5000);
    return () => window.clearInterval(id);
  }, [authed, facultyKey, selectedExamId, liveEnabled, refreshExams, refreshLiveData]);

  // Implicit Ctrl+S to save current question in studio
  const saveQuestionRef = useRef<() => Promise<void>>(async () => {});
  useEffect(() => {
    if (!authed || tab !== "questions") return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (selectedQId) void saveQuestionRef.current();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [authed, tab, selectedQId]);

  async function handleSignIn(e: React.FormEvent) {
    e.preventDefault();
    setAuthError("");
    const trimmed = keyInput.trim();
    if (!trimmed) return;
    setCheckingAuth(true);
    try {
      const ok = await verifyFacultyKey(trimmed);
      if (!ok) {
        setAuthError("Invalid faculty access key.");
        return;
      }
      sessionStorage.setItem(FACULTY_KEY_STORAGE, trimmed);
      setFacultyKey(trimmed);
      setAuthed(true);
    } catch {
      setAuthError("Unable to reach backend API.");
    } finally {
      setCheckingAuth(false);
    }
  }

  function handleSignOut() {
    sessionStorage.removeItem(FACULTY_KEY_STORAGE);
    setFacultyKey("");
    setAuthed(false);
    setKeyInput("");
  }

  async function handleCreateExam(e: React.FormEvent) {
    e.preventDefault();
    try {
      const created = await facultyCreateExam(facultyKey, {
        ...newExam,
        starts_at: fromLocalDatetimeInput(newExam.starts_at),
        ends_at: fromLocalDatetimeInput(newExam.ends_at),
      });
      setShowNewExamModal(false);
      setNewExam({
        code: "",
        title: "",
        description: "## Instructions\n- Read every problem carefully.\n- Your progress is saved automatically.",
        is_graded: false,
        status: "PUBLISHED",
        duration_minutes: 60,
        max_ai_prompts: 5,
        allowed_language_ids: LANGUAGES.map((l) => l.id),
        starts_at: "",
        ends_at: "",
      });
      await refreshExams(facultyKey, true);
      setSelectedExamId(created.id);
      setTab("questions");
      flash("success", `Created "${created.title}" (${created.code}).`);
    } catch (err: any) {
      flash("danger", err.message || "Failed to create exam");
    }
  }

  async function handleSaveExamSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedExamId) return;
    try {
      await facultyUpdateExam(facultyKey, selectedExamId, {
        ...editExam,
        starts_at: fromLocalDatetimeInput(editExam.starts_at),
        ends_at: fromLocalDatetimeInput(editExam.ends_at),
      });
      await refreshExams(facultyKey, true);
      flash("success", "Settings saved.");
    } catch (err: any) {
      flash("danger", err.message || "Failed to update settings");
    }
  }

  async function handleDeleteExam() {
    if (!selectedExam) return;
    try {
      await facultyDeleteExam(facultyKey, selectedExam.id);
      await refreshExams(facultyKey, false);
      setQuestions([]);
      setSessions([]);
      setAuditLogs([]);
      flash("success", `Deleted "${selectedExam.title}".`);
    } catch (err: any) {
      flash("danger", err.message || "Failed to delete exam");
    }
  }

  function startNewQuestion(type: QuestionType) {
    setSelectedQId("NEW");
    setQDraft(emptyQuestionDraft(questions.length + 1, type));
    setStudioTab("markdown");
    setQDirty(true);
  }

  function selectQuestion(q: Question) {
    setSelectedQId(q.id);
    setQDraft(questionToPayload(q));
    setStudioTab("markdown");
    setQDirty(false);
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
        saved = await facultyCreateQuestion(facultyKey, selectedExamId, qDraft);
        flash("success", "Question created.");
      } else {
        saved = await facultyUpdateQuestion(facultyKey, selectedQId, qDraft);
        flash("success", "Question saved.");
      }
      const qs = await facultyListQuestions(facultyKey, selectedExamId);
      setQuestions(qs);
      setSelectedQId(saved.id);
      setQDraft(questionToPayload(saved));
      setQDirty(false);
      void refreshExams(facultyKey, true);
    } catch (err: any) {
      flash("danger", err.message || "Failed to save question");
    } finally {
      setSavingQuestion(false);
    }
  }
  saveQuestionRef.current = handleSaveCurrentQuestion;

  async function handleDeleteCurrentQuestion(qId: string) {
    if (!selectedExamId) return;
    try {
      await facultyDeleteQuestion(facultyKey, qId);
      await loadQuestions(facultyKey, selectedExamId);
      void refreshExams(facultyKey, true);
      flash("success", "Question deleted.");
    } catch (err: any) {
      flash("danger", err.message || "Failed to delete question");
    }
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
      const res = await facultyGenerateQuestions(facultyKey, genForm);
      setGenModel(res.model);
      setGenDrafts(res.questions.map((q) => ({ ...q, selected: true })));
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
    setSavingGenerated(true);
    try {
      let nextOrder = questions.length + 1;
      for (const d of chosen) {
        await facultyCreateQuestion(facultyKey, selectedExamId, {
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
      await loadQuestions(facultyKey, selectedExamId);
      void refreshExams(facultyKey, true);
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
      const res = await facultyGradeSession(facultyKey, sessionId);
      setLastGradeResult(res);
      setInspectSession(sessions.find((s) => s.id === sessionId) || null);
      await refreshLiveData(facultyKey, selectedExamId);
      void refreshExams(facultyKey, true);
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
      await facultyUnlockSession(facultyKey, sessionId);
      await refreshLiveData(facultyKey, selectedExamId);
      void refreshExams(facultyKey, true);
      flash("success", "Session unlocked and reset.");
    } catch (err: any) {
      flash("danger", err.message || "Failed to unlock session");
    }
  }

  function handleCopyCode(code: string) {
    void navigator.clipboard?.writeText(code);
    setCopiedCode(true);
    window.setTimeout(() => setCopiedCode(false), 1600);
  }

  if (!authed) {
    return (
      <div className="center-screen">
        <form className="auth-card" onSubmit={handleSignIn}>
          <div className="auth-brand">University Assessment Platform</div>
          <h1>Faculty Console</h1>
          <p className="auth-subtitle">Sign in with your instructor access key.</p>
          <div className="field">
            <label htmlFor="faculty-key">Access Key</label>
            <input
              id="faculty-key"
              type="password"
              className="input"
              placeholder="Enter access key"
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              autoFocus
              required
            />
          </div>
          {authError && <div className="alert alert-danger">{authError}</div>}
          <button type="submit" className="btn btn-primary btn-lg btn-full" disabled={checkingAuth}>
            {checkingAuth ? "Verifying..." : "Sign In"}
          </button>
        </form>
      </div>
    );
  }

  const filteredLogs = auditLogs.filter((l) => {
    const q = auditFilter.trim().toLowerCase();
    if (!q) return true;
    return (
      l.roll_number.toLowerCase().includes(q) ||
      l.question_title.toLowerCase().includes(q) ||
      l.prompt.toLowerCase().includes(q) ||
      l.response.toLowerCase().includes(q)
    );
  });

  const firstPublicTest = qDraft.test_cases.find((t) => !t.is_hidden);

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-section">
          <button
            type="button"
            className={`btn-icon${!sidebarCollapsed ? " active" : ""}`}
            onClick={() => setSidebarCollapsed((v) => !v)}
            title={sidebarCollapsed ? "Show assessments sidebar" : "Hide assessments sidebar"}
          >
            {sidebarCollapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
          </button>
          <span className="divider-v" />
          <span className="topbar-title">Faculty Console</span>
          {selectedExam && (
            <>
              <span className="divider-v" />
              <span className="tag mono">{selectedExam.code || "NO-CODE"}</span>
              <button
                type="button"
                className="btn-icon"
                onClick={() => handleCopyCode(selectedExam.code || selectedExam.id)}
                title="Copy exam code"
              >
                {copiedCode ? <Check size={14} style={{ color: "var(--success-fg)" }} /> : <Copy size={14} />}
              </button>
            </>
          )}
        </div>
        <div className="topbar-section">
          {lastSync && <span className="tag tag-plain mono tabular">{lastSync}</span>}
          <button
            type="button"
            className={`live-btn${liveEnabled ? " on" : ""}`}
            onClick={() => setLiveEnabled((v) => !v)}
            title="Toggle 5s live updates"
          >
            <Radio size={12} />
            {liveEnabled ? "Live" : "Paused"}
          </button>
          <button
            type="button"
            className="btn-icon"
            onClick={() => {
              void refreshExams(facultyKey, true);
              if (selectedExamId) void refreshLiveData(facultyKey, selectedExamId);
            }}
            title="Refresh now"
          >
            <RefreshCw size={14} />
          </button>
          <button type="button" className="btn-icon" onClick={handleSignOut} title="Sign out">
            <LogOut size={14} />
          </button>
        </div>
      </header>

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
              <div className="exam-list">
                {exams.map((ex) => (
                  <button
                    key={ex.id}
                    type="button"
                    className={`exam-item${ex.id === selectedExamId ? " active" : ""}`}
                    onClick={() => setSelectedExamId(ex.id)}
                  >
                    <div className="exam-item-title">{ex.title}</div>
                    <div className="exam-item-meta">
                      <span className="mono">{ex.code || ex.id.slice(0, 6)}</span>
                      <span className={statusTagClass(ex.status)}>{ex.status}</span>
                    </div>
                  </button>
                ))}
                {exams.length === 0 && <div className="empty-state">No assessments yet.</div>}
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
                <div className="subnav-tabs">
                  <button
                    type="button"
                    className={`subnav-tab${tab === "questions" ? " active" : ""}`}
                    onClick={() => setTab("questions")}
                  >
                    <FileText size={13} /> Questions
                  </button>
                  <button
                    type="button"
                    className={`subnav-tab${tab === "submissions" ? " active" : ""}`}
                    onClick={() => setTab("submissions")}
                  >
                    <Users size={13} /> Submissions ({sessions.length})
                  </button>
                  <button
                    type="button"
                    className={`subnav-tab${tab === "audit" ? " active" : ""}`}
                    onClick={() => setTab("audit")}
                  >
                    <ShieldAlert size={13} /> Audit Logs ({auditLogs.length})
                  </button>
                  <button
                    type="button"
                    className={`subnav-tab${tab === "settings" ? " active" : ""}`}
                    onClick={() => setTab("settings")}
                  >
                    <Settings size={13} /> Settings
                  </button>
                </div>
                {banner && (
                  <span className={banner.type === "success" ? "tag tag-success" : "tag tag-danger"}>
                    {banner.text}
                  </span>
                )}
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
                    <div className="studio-qlist-scroll">
                      {questions.map((q, idx) => (
                        <button
                          key={q.id}
                          type="button"
                          className={`studio-qitem${selectedQId === q.id ? " active" : ""}`}
                          onClick={() => selectQuestion(q)}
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
                    </div>
                  </div>

                  {!selectedQId ? (
                    <div className="empty-state" style={{ flex: 1 }}>
                      Select a question, or add a Coding / MCQ / AI-generated problem.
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
                          <div className="subnav-tabs">
                            <button
                              type="button"
                              className={`subnav-tab${studioTab === "markdown" ? " active" : ""}`}
                              onClick={() => setStudioTab("markdown")}
                            >
                              Markdown
                            </button>
                            {qDraft.type === "CODING" && (
                              <button
                                type="button"
                                className={`subnav-tab${studioTab === "starter" ? " active" : ""}`}
                                onClick={() => setStudioTab("starter")}
                              >
                                <FileCode2 size={12} /> Starter
                              </button>
                            )}
                            <button
                              type="button"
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
                      onClick={() => void refreshLiveData(facultyKey, selectedExam.id)}
                    >
                      <RefreshCw size={12} /> Refresh
                    </button>
                  </div>
                  {sessions.length === 0 ? (
                    <div className="panel-card empty-state">No students have joined this assessment yet.</div>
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
                      placeholder="Filter logs..."
                      value={auditFilter}
                      onChange={(e) => setAuditFilter(e.target.value)}
                    />
                  </div>
                  {filteredLogs.length === 0 ? (
                    <div className="panel-card empty-state">No AI interactions recorded.</div>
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
                          {filteredLogs.map((l) => (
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
                </div>
              )}

              {/* ---------- TAB 4: SETTINGS & SCHEDULE ---------- */}
              {tab === "settings" && (
                <div className="faculty-scroll">
                  <form className="panel-card" style={{ maxWidth: 740 }} onSubmit={handleSaveExamSettings}>
                    <div className="panel-card-head">
                      <h3>Assessment Configuration</h3>
                      <span className={editExam.is_graded ? "tag tag-danger" : "tag tag-accent"}>
                        {editExam.is_graded ? "Graded" : "Practice"}
                      </span>
                    </div>

                    <div className="form-grid-2">
                      <div className="field">
                        <label>Title</label>
                        <input
                          className="input"
                          value={editExam.title}
                          onChange={(e) => setEditExam({ ...editExam, title: e.target.value })}
                          required
                        />
                      </div>
                      <div className="field">
                        <label>Short Exam Code</label>
                        <input
                          className="input mono"
                          maxLength={16}
                          placeholder="e.g., DSA-MID"
                          value={editExam.code}
                          onChange={(e) => setEditExam({ ...editExam, code: e.target.value.toUpperCase() })}
                        />
                      </div>
                    </div>

                    <div className="field">
                      <label>Instructions (Markdown, shown in pre-exam lobby)</label>
                      <textarea
                        className="textarea mono"
                        rows={5}
                        value={editExam.description}
                        onChange={(e) => setEditExam({ ...editExam, description: e.target.value })}
                      />
                    </div>

                    <div className="form-grid-3">
                      <div className="field">
                        <label>Status</label>
                        <select
                          className="select"
                          value={editExam.status}
                          onChange={(e) => setEditExam({ ...editExam, status: e.target.value as ExamStatus })}
                        >
                          <option value="DRAFT">Draft</option>
                          <option value="PUBLISHED">Published</option>
                          <option value="CLOSED">Closed</option>
                        </select>
                      </div>
                      <div className="field">
                        <label>Duration (min)</label>
                        <input
                          type="number"
                          min={1}
                          className="input tabular"
                          value={editExam.duration_minutes}
                          onChange={(e) => setEditExam({ ...editExam, duration_minutes: Number(e.target.value) })}
                        />
                      </div>
                      <div className="field">
                        <label>Max AI Hints</label>
                        <input
                          type="number"
                          min={0}
                          className="input tabular"
                          value={editExam.max_ai_prompts}
                          onChange={(e) => setEditExam({ ...editExam, max_ai_prompts: Number(e.target.value) })}
                        />
                      </div>
                    </div>

                    <div className="form-grid-2">
                      <div className="field">
                        <label>Opens At (optional)</label>
                        <input
                          type="datetime-local"
                          className="input"
                          value={editExam.starts_at}
                          onChange={(e) => setEditExam({ ...editExam, starts_at: e.target.value })}
                        />
                      </div>
                      <div className="field">
                        <label>Closes At (optional)</label>
                        <input
                          type="datetime-local"
                          className="input"
                          value={editExam.ends_at}
                          onChange={(e) => setEditExam({ ...editExam, ends_at: e.target.value })}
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
                                setEditExam({
                                  ...editExam,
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
                      <label className="checkbox-row">
                        <input
                          type="checkbox"
                          checked={editExam.is_graded}
                          onChange={(e) => setEditExam({ ...editExam, is_graded: e.target.checked })}
                        />
                        Graded exam (requires Exam_Kiosk account and enforces strict server deadline)
                      </label>
                    </div>

                    <div className="toolbar-group" style={{ justifyContent: "space-between", marginTop: 18 }}>
                      <button type="button" className="btn btn-danger" onClick={() => void handleDeleteExam()}>
                        <Trash2 size={13} /> Delete
                      </button>
                      <button type="submit" className="btn btn-primary">
                        <Save size={13} /> Save Settings
                      </button>
                    </div>
                  </form>
                </div>
              )}
            </>
          )}
        </main>
      </div>

      {/* Modal: New Assessment */}
      {showNewExamModal && (
        <div className="modal-backdrop" onClick={() => setShowNewExamModal(false)}>
          <form className="modal-card" onClick={(e) => e.stopPropagation()} onSubmit={handleCreateExam}>
            <div className="modal-head">
              <h3>New Assessment</h3>
              <button type="button" className="btn-icon" onClick={() => setShowNewExamModal(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <div className="form-grid-2">
                <div className="field">
                  <label>Title</label>
                  <input
                    className="input"
                    placeholder="Data Structures Midterm"
                    value={newExam.title}
                    onChange={(e) => setNewExam({ ...newExam, title: e.target.value })}
                    required
                  />
                </div>
                <div className="field">
                  <label>Code (auto if blank)</label>
                  <input
                    className="input mono"
                    maxLength={16}
                    placeholder="DSA-MID"
                    value={newExam.code}
                    onChange={(e) => setNewExam({ ...newExam, code: e.target.value.toUpperCase() })}
                  />
                </div>
              </div>
              <div className="field">
                <label>Lobby Instructions (Markdown)</label>
                <textarea
                  className="textarea mono"
                  rows={3}
                  value={newExam.description}
                  onChange={(e) => setNewExam({ ...newExam, description: e.target.value })}
                />
              </div>
              <div className="form-grid-3">
                <div className="field">
                  <label>Status</label>
                  <select
                    className="select"
                    value={newExam.status}
                    onChange={(e) => setNewExam({ ...newExam, status: e.target.value as ExamStatus })}
                  >
                    <option value="DRAFT">Draft</option>
                    <option value="PUBLISHED">Published</option>
                  </select>
                </div>
                <div className="field">
                  <label>Duration (min)</label>
                  <input
                    type="number"
                    min={1}
                    className="input tabular"
                    value={newExam.duration_minutes}
                    onChange={(e) => setNewExam({ ...newExam, duration_minutes: Number(e.target.value) })}
                  />
                </div>
                <div className="field">
                  <label>Max AI Hints</label>
                  <input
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
                  <label>Opens At (optional)</label>
                  <input
                    type="datetime-local"
                    className="input"
                    value={newExam.starts_at}
                    onChange={(e) => setNewExam({ ...newExam, starts_at: e.target.value })}
                  />
                </div>
                <div className="field">
                  <label>Closes At (optional)</label>
                  <input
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
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={newExam.is_graded}
                  onChange={(e) => setNewExam({ ...newExam, is_graded: e.target.checked })}
                />
                Graded exam (kiosk account + strict deadline)
              </label>
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setShowNewExamModal(false)}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary">
                Create Assessment
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal: AI Question Generator */}
      {showGenModal && (
        <div className="modal-backdrop" onClick={() => setShowGenModal(false)}>
          <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>Generate Questions with AI</h3>
              <button type="button" className="btn-icon" onClick={() => setShowGenModal(false)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
              <form onSubmit={handleGenerateAI} className="panel-card" style={{ background: "var(--bg-canvas)" }}>
                <div className="field">
                  <label>Topic / Syllabus Area</label>
                  <input
                    className="input"
                    placeholder="e.g., Graph BFS/DFS, SQL joins, Sliding window"
                    value={genForm.topic}
                    onChange={(e) => setGenForm({ ...genForm, topic: e.target.value })}
                    required
                  />
                </div>
                <div className="form-grid-3">
                  <div className="field">
                    <label>Type</label>
                    <select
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
                    <label>Difficulty</label>
                    <select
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
                    <label>Count (1–5)</label>
                    <input
                      type="number"
                      min={1}
                      max={5}
                      className="input tabular"
                      value={genForm.count}
                      onChange={(e) => setGenForm({ ...genForm, count: Number(e.target.value) })}
                    />
                  </div>
                </div>
                <div className="toolbar-group" style={{ justifyContent: "space-between" }}>
                  <select
                    className="select-sm"
                    value={genForm.default_language_id}
                    onChange={(e) => setGenForm({ ...genForm, default_language_id: Number(e.target.value) })}
                  >
                    {LANGUAGES.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                  <button type="submit" className="btn btn-primary" disabled={generating}>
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
                  {genDrafts.map((d, idx) => (
                    <div key={idx} className="compact-row">
                      <label className="checkbox-row" style={{ alignItems: "flex-start", width: "100%" }}>
                        <input
                          type="checkbox"
                          style={{ marginTop: 3 }}
                          checked={d.selected}
                          onChange={(e) =>
                            setGenDrafts((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, selected: e.target.checked } : item)),
                            )
                          }
                        />
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <div className="toolbar-group" style={{ marginBottom: 6 }}>
                            <span className={d.type === "MCQ" ? "tag tag-accent" : "tag tag-success"}>{d.type}</span>
                            <strong>{d.title}</strong>
                            <span className="tag tabular">{d.points} pts</span>
                          </div>
                          <MarkdownText text={d.prompt} />
                        </div>
                      </label>
                    </div>
                  ))}
                </>
              )}
            </div>
            <div className="modal-foot">
              <button type="button" className="btn" onClick={() => setShowGenModal(false)}>
                Close
              </button>
              <button
                type="button"
                className="btn btn-success"
                disabled={savingGenerated || genDrafts.filter((d) => d.selected).length === 0}
                onClick={() => void handleImportGenerated()}
              >
                {savingGenerated ? "Adding..." : `Add Selected (${genDrafts.filter((d) => d.selected).length})`}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Inspect Submission */}
      {inspectSession && (
        <div className="modal-backdrop" onClick={() => setInspectSession(null)}>
          <div className="modal-card wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>
                Submission · <span className="mono">{inspectSession.roll_number}</span>
              </h3>
              <button type="button" className="btn-icon" onClick={() => setInspectSession(null)}>
                <X size={15} />
              </button>
            </div>
            <div className="modal-body">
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
            </div>
            <div className="modal-foot">
              <button
                type="button"
                className="btn btn-primary"
                disabled={gradingId === inspectSession.id}
                onClick={() => void handleGradeSession(inspectSession.id)}
              >
                {gradingId === inspectSession.id ? "Grading..." : "Run Auto-Grader"}
              </button>
              <button type="button" className="btn" onClick={() => setInspectSession(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
