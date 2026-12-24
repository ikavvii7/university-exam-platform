import { Search } from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

export interface CommandItem {
  id: string;
  label: string;
  group: string;
  hint?: string;
  icon?: ReactNode;
  run: () => void;
}

export function CommandPalette({
  open,
  onClose,
  commands,
}: {
  open: boolean;
  onClose: () => void;
  commands: CommandItem[];
}) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const prevFocusRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    prevFocusRef.current = document.activeElement as HTMLElement | null;
    setQuery("");
    setActiveIndex(0);
    window.setTimeout(() => inputRef.current?.focus(), 0);
    return () => {
      prevFocusRef.current?.focus();
    };
  }, [open]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return commands;
    return commands.filter(
      (c) =>
        c.label.toLowerCase().includes(q) ||
        c.group.toLowerCase().includes(q) ||
        (c.hint?.toLowerCase().includes(q) ?? false),
    );
  }, [commands, query]);

  useEffect(() => {
    if (activeIndex >= filtered.length) {
      setActiveIndex(Math.max(0, filtered.length - 1));
    }
  }, [filtered.length, activeIndex]);

  if (!open) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card"
        style={{ maxWidth: 540, alignSelf: "flex-start", marginTop: "10vh" }}
        role="dialog"
        aria-modal="true"
        aria-label="Command palette"
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "10px 12px",
            borderBottom: "1px solid var(--border-default)",
            background: "var(--bg-inset)",
          }}
        >
          <Search size={14} style={{ color: "var(--fg-muted)", flexShrink: 0 }} />
          <input
            ref={inputRef}
            className="input"
            style={{ border: "none", padding: "4px 2px", background: "transparent", outline: "none" }}
            placeholder="Jump to exam, tab, or action..."
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown") {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i + 1) % filtered.length : 0));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setActiveIndex((i) => (filtered.length ? (i - 1 + filtered.length) % filtered.length : 0));
              } else if (e.key === "Enter" && filtered[activeIndex]) {
                e.preventDefault();
                const cmd = filtered[activeIndex];
                onClose();
                cmd.run();
              }
            }}
          />
        </div>
        <div style={{ maxHeight: 340, overflowY: "auto", overscrollBehavior: "contain", padding: 6 }}>
          {filtered.length === 0 ? (
            <div className="empty-state" style={{ padding: "24px 12px" }}>
              No matching commands.
            </div>
          ) : (
            filtered.map((cmd, idx) => (
              <button
                key={cmd.id}
                type="button"
                className={`cmd-item${idx === activeIndex ? " active" : ""}`}
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => {
                  onClose();
                  cmd.run();
                }}
              >
                <span className="cmd-item-left">
                  {cmd.icon}
                  <span>{cmd.label}</span>
                </span>
                <span className="cmd-item-right">
                  {cmd.hint && <span className="mono">{cmd.hint}</span>}
                  <span className="tag">{cmd.group}</span>
                </span>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
