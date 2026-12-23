import React, { useCallback, useRef, useState } from "react";

interface SplitHandleProps {
  onDelta: (delta: number) => void;
  onReset?: () => void;
  direction: "x" | "y";
}

export function SplitHandle({ onDelta, onReset, direction }: SplitHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastPosRef = useRef(0);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      lastPosRef.current = direction === "x" ? e.clientX : e.clientY;
      setDragging(true);

      const handleMove = (ev: PointerEvent) => {
        const cur = direction === "x" ? ev.clientX : ev.clientY;
        const delta = cur - lastPosRef.current;
        if (delta !== 0) {
          lastPosRef.current = cur;
          onDelta(delta);
        }
      };

      const handleUp = () => {
        setDragging(false);
        target.removeEventListener("pointermove", handleMove);
        target.removeEventListener("pointerup", handleUp);
        target.removeEventListener("pointercancel", handleUp);
      };

      target.addEventListener("pointermove", handleMove);
      target.addEventListener("pointerup", handleUp);
      target.addEventListener("pointercancel", handleUp);
    },
    [direction, onDelta],
  );

  return (
    <div
      className={`${direction === "x" ? "split-handle-x" : "split-handle-y"}${dragging ? " dragging" : ""}`}
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      role="separator"
      aria-orientation={direction === "x" ? "vertical" : "horizontal"}
    />
  );
}
