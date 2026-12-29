import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, ArrowLeft, ArrowRight, Clock, ShieldCheck } from "lucide-react";
import React, { useEffect, useRef, useState } from "react";
import { previewExam, studentLogin } from "./api";
import { A11yMenu } from "./components/A11yMenu";
import { MarkdownText } from "./components/MarkdownText";
import { StudentExamView } from "./components/StudentExamView";
import { usePreferences } from "./theme";
import { formatCountdown, LANGUAGES, type ExamPreviewResponse, type LoginResponse } from "./types";

function formatWindow(iso: string | null): string {
  if (!iso) return "Anytime";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

export default function App() {
  const {
    prefs,
    resolvedTheme,
    setTheme,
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

  const [windowsUser, setWindowsUser] = useState("");
  const [examCode, setExamCode] = useState(() => {
    try {
      return sessionStorage.getItem("uep_last_exam_code") || "";
    } catch {
      return "";
    }
  });
  const [rollNumber, setRollNumber] = useState(() => {
    try {
      return sessionStorage.getItem("uep_last_roll") || "";
    } catch {
      return "";
    }
  });
  const [fieldErrors, setFieldErrors] = useState<{ examCode?: string; rollNumber?: string }>({});
  const [touched, setTouched] = useState<{ examCode?: boolean; rollNumber?: boolean }>({});
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const examCodeRef = useRef<HTMLInputElement | null>(null);
  const rollNumberRef = useRef<HTMLInputElement | null>(null);

  const [preview, setPreview] = useState<ExamPreviewResponse | null>(null);
  const [ackRules, setAckRules] = useState(false);
  const [session, setSession] = useState<LoginResponse | null>(null);

  useEffect(() => {
    invoke<string>("get_windows_user").then(setWindowsUser).catch(console.error);
    const preventContext = (e: MouseEvent) => e.preventDefault();
    document.addEventListener("contextmenu", preventContext);
    return () => document.removeEventListener("contextmenu", preventContext);
  }, []);

  useEffect(() => {
    try {
      sessionStorage.setItem("uep_last_exam_code", examCode);
      sessionStorage.setItem("uep_last_roll", rollNumber);
    } catch {
      // Ignore storage errors
    }
  }, [examCode, rollNumber]);

  if (session) {
    return (
      <StudentExamView
        session={session}
        rollNumber={rollNumber.trim()}
        resolvedTheme={resolvedTheme}
        fontScale={prefs.fontScale}
        a11yControl={a11yControl}
        onExit={() => {
          setSession(null);
          setPreview(null);
          setAckRules(false);
          setError("");
          setRollNumber("");
          setExamCode("");
          try {
            sessionStorage.removeItem("uep_last_exam_code");
            sessionStorage.removeItem("uep_last_roll");
          } catch {}
        }}
      />
    );
  }

  function validateFields(codeVal = examCode, rollVal = rollNumber) {
    const next: { examCode?: string; rollNumber?: string } = {};
    if (!codeVal.trim()) next.examCode = "Enter the exam code provided by your instructor.";
    if (!rollVal.trim()) next.rollNumber = "Enter your university roll number.";
    return next;
  }

  async function handlePreview(e: React.FormEvent) {
    e.preventDefault();
    setError("");
    const errs = validateFields();
    setTouched({ examCode: true, rollNumber: true });
    setFieldErrors(errs);
    if (errs.examCode) {
      examCodeRef.current?.focus();
      return;
    }
    if (errs.rollNumber) {
      rollNumberRef.current?.focus();
      return;
    }
    setLoading(true);
    try {
      const data = await previewExam({
        exam_id: examCode.trim(),
        roll_number: rollNumber.trim(),
        windows_user: windowsUser,
      });
      setPreview(data);
      setAckRules(Boolean(data.existing_session?.status === "IN_PROGRESS"));
    } catch (err: any) {
      setError(err.message || "Could not load assessment");
    } finally {
      setLoading(false);
    }
  }

  async function handleStartExam() {
    if (!preview) return;
    setError("");
    setLoading(true);
    try {
      const data = await studentLogin({
        exam_id: preview.exam_id,
        roll_number: rollNumber.trim(),
        windows_user: windowsUser,
      });
      setSession(data);
    } catch (err: any) {
      setError(err.message || "Could not start assessment");
    } finally {
      setLoading(false);
    }
  }

  // ---------- Pre-Exam Lobby (Start on Intent) ----------
  if (preview) {
    const existing = preview.existing_session;
    const isResuming = existing?.status === "IN_PROGRESS" && existing.same_terminal && !existing.expired;
    const isSubmitted = existing?.status === "SUBMITTED";
    const isLockedOther = existing?.status === "IN_PROGRESS" && !existing.same_terminal;
    const serverOffsetMs = new Date(preview.server_now).getTime() - Date.now();
    const resumeSecsLeft =
      existing && !Number.isNaN(new Date(existing.deadline_at).getTime())
        ? Math.max(0, Math.floor((new Date(existing.deadline_at).getTime() - (Date.now() + serverOffsetMs)) / 1000))
        : null;

    const blockedReason = isSubmitted
      ? "You have already submitted this assessment."
      : isLockedOther
        ? "This roll number has an active session locked to another terminal."
        : existing?.expired && preview.is_graded
          ? "Your session time has expired."
          : preview.schedule_state === "CLOSED"
            ? "This assessment is closed."
            : preview.schedule_state === "DRAFT"
              ? "This assessment has not been published yet."
              : preview.schedule_state === "UPCOMING"
                ? `This assessment opens on ${formatWindow(preview.starts_at)}.`
                : preview.schedule_state === "ENDED"
                  ? `This assessment window closed on ${formatWindow(preview.ends_at)}.`
                  : !preview.kiosk_ok
                    ? `Graded assessments require the ${preview.required_kiosk} Windows account.`
                    : "";

    const stateTagClass =
      preview.schedule_state === "OPEN"
        ? "tag tag-success"
        : preview.schedule_state === "UPCOMING"
          ? "tag tag-warning"
          : "tag tag-danger";

    return (
      <div className="center-screen">
        <div style={{ position: "fixed", top: 12, right: 12, zIndex: 20 }}>{a11yControl}</div>
        <div className="lobby-card">
          <div className="lobby-header">
            <div style={{ minWidth: 0 }}>
              <div className="brand-label">
                Assessment Overview · <span className="mono">{preview.exam_code || preview.exam_id.slice(0, 8)}</span>
              </div>
              <h1 style={{ overflowWrap: "anywhere" }}>{preview.exam_title}</h1>
              <div style={{ display: "flex", alignItems: "center", flexWrap: "wrap", gap: 6, marginTop: 8 }}>
                <span className={stateTagClass}>{preview.schedule_state}</span>
                <span className={preview.is_graded ? "tag tag-danger" : "tag tag-accent"}>
                  {preview.is_graded ? "Graded" : "Practice"}
                </span>
                <span className="tag tag-plain mono">{rollNumber.trim()}</span>
                {preview.starts_at && (
                  <span className="tag tag-plain">
                    <Clock size={11} /> {formatWindow(preview.starts_at)} – {formatWindow(preview.ends_at)}
                  </span>
                )}
              </div>
            </div>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setPreview(null);
                setError("");
              }}
            >
              <ArrowLeft size={13} /> Change
            </button>
          </div>

          <div className="lobby-meta-bar">
            <div className="lobby-meta-cell">
              <span>Duration</span>
              <strong>{preview.duration_minutes} min</strong>
            </div>
            <div className="lobby-meta-cell">
              <span>Questions</span>
              <strong>
                {preview.coding_count + preview.mcq_count} ({preview.coding_count}C · {preview.mcq_count}M)
              </strong>
            </div>
            <div className="lobby-meta-cell">
              <span>Total Marks</span>
              <strong>{preview.total_points} pts</strong>
            </div>
            <div className="lobby-meta-cell">
              <span>AI Hints</span>
              <strong>{preview.max_ai_prompts} max</strong>
            </div>
          </div>

          <div className="lobby-body">
            {preview.exam_description.trim() && (
              <div style={{ marginBottom: 20 }}>
                <div className="lobby-section-title">Instructions</div>
                <MarkdownText text={preview.exam_description} />
              </div>
            )}

            <div className="lobby-section-title">Session Rules & Environment</div>
            <ul className="lobby-rules">
              <li>
                The timer starts <strong>only when you click {isResuming ? "Resume Assessment" : "Begin Assessment"}</strong> and is synchronized to the server clock.
              </li>
              <li>
                Your session is locked to this terminal ({windowsUser || "unknown"}) and IP address. Answers autosave continuously.
              </li>
              <li>
                Supported coding languages:{" "}
                {(preview.allowed_language_ids?.length
                  ? LANGUAGES.filter((l) => preview.allowed_language_ids!.includes(l.id))
                  : LANGUAGES
                )
                  .map((l) => l.label)
                  .join(", ")}
                .
              </li>
              <li>
                All AI Assistant hints are logged for faculty review and limited to {preview.max_ai_prompts} prompt(s).
              </li>
            </ul>

            {(blockedReason || error) && (
              <div className="alert alert-danger" role="alert" style={{ marginTop: 16, marginBottom: 0 }}>
                <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>{error || blockedReason}</span>
              </div>
            )}

            {isResuming && !blockedReason && (
              <div className="alert alert-warning" role="status" style={{ marginTop: 16, marginBottom: 0 }}>
                <ShieldCheck size={15} style={{ flexShrink: 0, marginTop: 1 }} />
                <span>
                  Active session found
                  {resumeSecsLeft !== null && preview.is_graded ? ` · ${formatCountdown(resumeSecsLeft)} remaining` : ""}
                  . Click below to continue.
                </span>
              </div>
            )}
          </div>

          <div className="lobby-footer">
            <label className="checkbox-row">
              <input
                type="checkbox"
                checked={ackRules}
                disabled={Boolean(blockedReason)}
                onChange={(e) => setAckRules(e.target.checked)}
              />
              <span>I have read the instructions and agree to start this session.</span>
            </label>
            <button
              type="button"
              className="btn btn-success btn-lg"
              aria-busy={loading}
              disabled={loading || Boolean(blockedReason) || !ackRules}
              onClick={() => void handleStartExam()}
            >
              {loading ? "Starting..." : isResuming ? "Resume Assessment" : "Begin Assessment"}
              <ArrowRight size={15} />
            </button>
          </div>
        </div>
      </div>
    );
  }

  // ---------- Sign In Screen ----------
  return (
    <div className="center-screen">
      <div style={{ position: "fixed", top: 12, right: 12, zIndex: 20 }}>{a11yControl}</div>
      <form className="auth-card" onSubmit={handlePreview} autoComplete="off" noValidate>
        <div className="brand-label">University Assessment Portal</div>
        <h1>Candidate Sign In</h1>
        <p className="auth-subtitle">Enter the assessment code provided by your instructor.</p>

        <div className="kv-row">
          <span>OS Account</span>
          <strong>{windowsUser || "Detecting..."}</strong>
        </div>

        <div className="field">
          <label htmlFor="exam-code">Exam Code</label>
          <input
            ref={examCodeRef}
            id="exam-code"
            name="uep-code-no-fill"
            className="input mono"
            placeholder="Exam code"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="characters"
            spellCheck={false}
            value={examCode}
            aria-invalid={Boolean(touched.examCode && fieldErrors.examCode)}
            aria-describedby={touched.examCode && fieldErrors.examCode ? "exam-code-error" : undefined}
            onChange={(e) => {
              const val = e.target.value;
              setExamCode(val);
              if (touched.examCode) setFieldErrors(validateFields(val, rollNumber));
            }}
            onBlur={() => {
              setTouched((t) => ({ ...t, examCode: true }));
              setFieldErrors(validateFields(examCode, rollNumber));
            }}
            autoFocus
            required
          />
          {touched.examCode && fieldErrors.examCode && (
            <div id="exam-code-error" className="field-error" role="alert">
              {fieldErrors.examCode}
            </div>
          )}
        </div>

        <div className="field">
          <label htmlFor="roll-number">Roll Number</label>
          <input
            ref={rollNumberRef}
            id="roll-number"
            name="uep-roll-no-fill"
            className="input"
            placeholder="Roll number"
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            spellCheck={false}
            value={rollNumber}
            aria-invalid={Boolean(touched.rollNumber && fieldErrors.rollNumber)}
            aria-describedby={touched.rollNumber && fieldErrors.rollNumber ? "roll-number-error" : undefined}
            onChange={(e) => {
              const val = e.target.value;
              setRollNumber(val);
              if (touched.rollNumber) setFieldErrors(validateFields(examCode, val));
            }}
            onBlur={() => {
              setTouched((t) => ({ ...t, rollNumber: true }));
              setFieldErrors(validateFields(examCode, rollNumber));
            }}
            required
          />
          {touched.rollNumber && fieldErrors.rollNumber && (
            <div id="roll-number-error" className="field-error" role="alert">
              {fieldErrors.rollNumber}
            </div>
          )}
        </div>

        {error && (
          <div className="alert alert-danger" role="alert">
            <AlertCircle size={15} style={{ flexShrink: 0, marginTop: 1 }} />
            <span>{error}</span>
          </div>
        )}

        <button type="submit" className="btn btn-primary btn-lg btn-full" aria-busy={loading} disabled={loading}>
          {loading ? "Loading..." : "Continue"}
          <ArrowRight size={14} />
        </button>
      </form>
    </div>
  );
}
