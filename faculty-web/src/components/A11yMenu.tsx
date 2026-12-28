import { Accessibility, Minus, Monitor, Moon, Plus, RotateCcw, Sun } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { A11yPreferences, ThemePreference } from "../theme";

interface A11yMenuProps {
  prefs: A11yPreferences;
  onSetTheme: (theme: ThemePreference) => void;
  onStepFont: (delta: number) => void;
  onResetFont: () => void;
  onToggleContrast: () => void;
  onToggleMotion: () => void;
  onToggleReading: () => void;
  onResetAll: () => void;
}

export function A11yMenu({
  prefs,
  onSetTheme,
  onStepFont,
  onResetFont,
  onToggleContrast,
  onToggleMotion,
  onToggleReading,
  onResetAll,
}: A11yMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const pct = Math.round(prefs.fontScale * 100);

  return (
    <div ref={wrapRef} className="a11y-wrap">
      <button
        type="button"
        className={`btn-icon${open ? " active" : ""}`}
        aria-haspopup="true"
        aria-expanded={open}
        aria-label="Accessibility and display settings"
        title="Accessibility & display settings"
        onClick={() => setOpen((v) => !v)}
      >
        <Accessibility size={15} />
      </button>

      {open && (
        <div className="a11y-popover" role="dialog" aria-label="Accessibility and display settings">
          <div className="a11y-head">
            <span>Display &amp; Accessibility</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={onResetAll} style={{ height: 22, padding: "0 6px" }}>
              <RotateCcw size={11} /> Reset
            </button>
          </div>

          <div className="a11y-section">
            <div className="a11y-label">Theme</div>
            <div className="a11y-seg">
              {(
                [
                  { id: "system", label: "System", icon: <Monitor size={12} /> },
                  { id: "light", label: "Light", icon: <Sun size={12} /> },
                  { id: "dark", label: "Dark", icon: <Moon size={12} /> },
                ] as { id: ThemePreference; label: string; icon: React.ReactNode }[]
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`a11y-seg-btn${prefs.theme === t.id ? " active" : ""}`}
                  aria-pressed={prefs.theme === t.id}
                  onClick={() => onSetTheme(t.id)}
                >
                  {t.icon} {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="a11y-section">
            <div className="a11y-label">Text Size</div>
            <div className="a11y-font-row">
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Decrease font size"
                disabled={prefs.fontScale <= 0.85}
                onClick={() => onStepFont(-0.1)}
              >
                <Minus size={12} /> A-
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-sm mono tabular"
                title="Reset font size to 100%"
                onClick={onResetFont}
              >
                {pct}%
              </button>
              <button
                type="button"
                className="btn btn-sm"
                aria-label="Increase font size"
                disabled={prefs.fontScale >= 1.5}
                onClick={() => onStepFont(0.1)}
              >
                A+ <Plus size={12} />
              </button>
            </div>
          </div>

          <div className="a11y-section">
            <label className="checkbox-row" style={{ marginBottom: 8 }}>
              <input type="checkbox" checked={prefs.highContrast} onChange={onToggleContrast} />
              High contrast borders &amp; text
            </label>
            <label className="checkbox-row" style={{ marginBottom: 8 }}>
              <input type="checkbox" checked={prefs.relaxedReading} onChange={onToggleReading} />
              Comfortable reading spacing
            </label>
            <label className="checkbox-row">
              <input type="checkbox" checked={prefs.reducedMotion} onChange={onToggleMotion} />
              Reduce animations &amp; motion
            </label>
          </div>
        </div>
      )}
    </div>
  );
}
