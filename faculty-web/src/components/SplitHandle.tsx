import React, { useCallback, useRef, useState } from "react";

interface SplitHandleProps {
  onDelta: (delta: number) => void;
  onReset?: () => void;
}

export function SplitHandle({ onDelta, onReset }: SplitHandleProps) {
  const [dragging, setDragging] = useState(false);
  const lastXRef = useRef(0);

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLDivElement>) => {
      e.preventDefault();
      const target = e.currentTarget;
      target.setPointerCapture(e.pointerId);
      lastXRef.current = e.clientX;
      setDragging(true);

      const handleMove = (ev: PointerEvent) => {
        const delta = ev.clientX - lastXRef.current;
        if (delta !== 0) {
          lastXRef.current = ev.clientX;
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
    [onDelta],
  );

  return (
    <div
      className={`split-handle-x${dragging ? " dragging" : ""}`}
      onPointerDown={onPointerDown}
      onDoubleClick={onReset}
      role="separator"
      aria-orientation="vertical"
    />
  );
}
