import { useEffect, useId, useRef, type ReactNode } from 'react';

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
