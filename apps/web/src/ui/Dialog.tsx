import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { leave } from '../lib/motion';

/**
 * A modal built on the browser's own <dialog>: focus stays inside, the page behind is inert,
 * Escape closes it, and focus returns to where it was. Mark the first field with `data-autofocus`.
 */
export function Dialog({ title, className = '', onClose, children, keepOnBackdrop, alert, bare }: {
  title: string;
  className?: string;
  onClose: () => void;
  children: ReactNode;
  /** Forms: a stray click outside must not throw away what was typed. */
  keepOnBackdrop?: boolean;
  alert?: boolean;
  /** No visible heading (the title is still announced). */
  bare?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    const before = document.activeElement;
    if (!d.open) d.showModal();
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      d.close();
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);
  // It fades out where it was, as a picture: the page behind is usable at once. (A layout effect: it is
  // still on the page when this one is undone.)
  useLayoutEffect(() => {
    const d = ref.current!;
    return () => leave(d, getComputedStyle(d, '::backdrop').backgroundColor);
  }, []);
  return (
    <dialog
      ref={ref}
      className={`dialog ${className}`}
      role={alert ? 'alertdialog' : undefined}
      aria-label={bare ? title : undefined}
      aria-labelledby={bare ? undefined : id}
      onCancel={(e) => {
        // Files pickers and the like inside also fire "cancel".
        if (e.target !== ref.current) return;
        e.preventDefault();
        onClose();
      }}
      onMouseDown={(e) => e.target === ref.current && !keepOnBackdrop && onClose()}
      // Page shortcuts (Escape deselects, F focuses…) must not fire from inside a dialog.
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="dialog-body">
        {!bare && <h2 id={id}>{title}</h2>}
        {children}
      </div>
    </dialog>
  );
}
