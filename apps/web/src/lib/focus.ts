/**
 * Keeps the keyboard's place. When the thing that has focus goes away (its card was opened, its button did
 * its work, its agent stopped), browsers drop focus on the page itself: a screen reader falls silent or starts
 * over, and the next key goes nowhere. This hands focus to what took its place.
 *
 * Mark a place worth returning to with `data-home` (and tabIndex -1). With a value, it is found again after
 * being rebuilt somewhere else, like a task that moved to another column.
 */

const FOCUSABLE = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [tabindex="0"]';
const visible = (e: HTMLElement) => e.getClientRects().length > 0;

let held: HTMLElement | null = null;
/** Everything around it, from the inside out, as it was when it got focus. */
let around: HTMLElement[] = [];

const lost = () => document.activeElement === null || document.activeElement === document.body;

export function focusOn(el: HTMLElement | null | undefined): boolean {
  if (!el) return false;
  if (el.tabIndex < 0 && !el.hasAttribute('tabindex')) el.tabIndex = -1;
  el.focus();
  return document.activeElement === el;
}

/** Where focus belongs now that what had it is gone. */
function successor(): HTMLElement | null {
  for (const a of around) {
    if (a.dataset.home !== undefined) {
      const home = a.isConnected ? a : a.dataset.home ? document.querySelector<HTMLElement>(`[data-home="${CSS.escape(a.dataset.home)}"]`) : null;
      if (home) return home;
    }
    if (!a.isConnected || a.id === 'root') continue;
    // A button that turned into a question, or back: the last choice is the one that changes nothing.
    const near = [...a.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(visible);
    if (near.length > 0 && near.length <= 4) return near.at(-1)!;
    if (a.matches('section, article, li, form, dialog')) return a;
  }
  return document.querySelector<HTMLElement>('[data-home]');
}

function check() {
  if (!held || !lost()) return;
  if (held.isConnected) {
    // It was switched off while it worked, and is back.
    if (!held.matches(':disabled') && held.dataset.waiting !== undefined) {
      delete held.dataset.waiting;
      held.focus();
    }
    return;
  }
  held = null;
  focusOn(successor());
}

export function keepFocus(): void {
  document.addEventListener('focusin', (e) => {
    held = e.target as HTMLElement;
    around = [];
    for (let a = held.parentElement; a; a = a.parentElement) around.push(a);
  });
  document.addEventListener('focusout', (e) => {
    const was = e.target as HTMLElement;
    if (e.relatedTarget) return;
    // Wait for the change that caused this to be finished: leaving by choice is not losing it.
    queueMicrotask(() => {
      if (held !== was || !was.isConnected) return;
      if (was.matches(':disabled')) was.dataset.waiting = '';
      else held = null;
    });
  });
  new MutationObserver(check).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['disabled'] });
}
