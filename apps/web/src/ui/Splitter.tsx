import { useCallback, useState } from 'react';

const clamp = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, v)));

/** A panel width the person can drag, remembered in this browser. */
export function usePanelWidth(key: string, fallback: () => number): [number, (w: number) => void] {
  const [width, set] = useState(() => {
    try {
      const v = Number(localStorage.getItem(key));
      if (v > 0) return v;
    } catch {
      /* private mode */
    }
    return Math.round(fallback());
  });
  const save = useCallback(
    (w: number) => {
      set(w);
      try {
        localStorage.setItem(key, String(w));
      } catch {
        /* private mode: the width just isn't remembered */
      }
    },
    [key],
  );
  return [width, save];
}

/** The draggable edge on the left of a right-hand panel. Arrow keys work too; double-click resets. */
export function Splitter({ label, width, min, max, reset, onChange }: {
  label: string;
  width: number;
  min: number;
  max: () => number;
  reset: () => number;
  onChange: (w: number) => void;
}) {
  return (
    <div
      className="splitter"
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuenow={width}
      aria-valuemin={min}
      aria-valuemax={Math.round(max())}
      tabIndex={0}
      onDoubleClick={() => onChange(clamp(reset(), min, max()))}
      onKeyDown={(e) => {
        const step = e.shiftKey ? 80 : 16;
        const to = e.key === 'ArrowLeft' ? width + step : e.key === 'ArrowRight' ? width - step : null;
        if (to === null) return;
        e.preventDefault();
        e.stopPropagation();
        onChange(clamp(to, min, max()));
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        const el = e.currentTarget;
        const startX = e.clientX;
        const start = width;
        el.setPointerCapture(e.pointerId);
        el.dataset.dragging = '';
        const move = (m: PointerEvent) => onChange(clamp(start + startX - m.clientX, min, max()));
        // Also ends when the browser takes the pointer away, so a drag can't get stuck.
        const end = () => {
          delete el.dataset.dragging;
          el.removeEventListener('pointermove', move);
          el.removeEventListener('lostpointercapture', end);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('lostpointercapture', end);
      }}
    />
  );
}
