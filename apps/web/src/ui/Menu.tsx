import { useId, useRef, useState, type ReactNode } from 'react';
import { Icon } from './Icon';

export interface MenuItem {
  label: string;
  hint?: string;
  onSelect: () => void;
}

/** A button that opens a list of actions. Uses the browser's popover, so it is never clipped and closes by itself. */
export function Menu({ label, items, className = 'btn', name }: { label: ReactNode; items: MenuItem[]; className?: string; /** For a button that is only an icon. */ name?: string }) {
  const id = useId();
  const button = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const focusable = () => [...(list.current?.querySelectorAll<HTMLElement>('[role=menuitem]') ?? [])];
  function place() {
    const b = button.current!.getBoundingClientRect();
    const l = list.current!;
    const left = Math.max(8, Math.min(b.left, innerWidth - l.offsetWidth - 8));
    const below = b.bottom + 4 + l.offsetHeight <= innerHeight - 8;
    l.style.left = `${left}px`;
    l.style.top = `${below ? b.bottom + 4 : Math.max(8, b.top - 4 - l.offsetHeight)}px`;
  }
  return (
    <>
      <button ref={button} type="button" className={className} aria-label={name} title={name} popoverTarget={id} aria-haspopup="menu" aria-expanded={open}>
        {label}
        {!name && <Icon name="down" size={12} />}
      </button>
      <div
        ref={list}
        id={id}
        popover="auto"
        role="menu"
        className="menu"
        onToggle={(e) => {
          const now = e.newState === 'open';
          setOpen(now);
          if (now) {
            place();
            focusable()[0]?.focus();
          }
        }}
        onKeyDown={(e) => {
          const all = focusable();
          const i = all.indexOf(document.activeElement as HTMLElement);
          const to = e.key === 'ArrowDown' ? (i + 1) % all.length : e.key === 'ArrowUp' ? (i - 1 + all.length) % all.length : e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : -1;
          if (to >= 0) {
            e.preventDefault();
            all[to]?.focus();
          }
          e.stopPropagation();
        }}
      >
        {items.map((it) => (
          <button
            key={it.label}
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="menu-item"
            onClick={() => {
              list.current?.hidePopover();
              it.onSelect();
            }}
          >
            <span>{it.label}</span>
            {it.hint && <span className="meta">{it.hint}</span>}
          </button>
        ))}
      </div>
    </>
  );
}
