import { useSyncExternalStore } from 'react';

/**
 * Whether single letters are shortcuts (N, H, Z, [ and ]). Speech input "types" words, and a key is easily
 * hit by accident, so they can be switched off in Settings. Keys with Ctrl, arrows, Enter and Esc always work.
 */
const KEY = 'cic.letters';
const listeners = new Set<() => void>();

let on = (() => {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
})();

export const letters = (): boolean => on;

export function setLetters(next: boolean): void {
  on = next;
  try {
    if (next) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    /* private mode: until the page is closed */
  }
  for (const fn of listeners) fn();
}

export const useLetters = (): boolean =>
  useSyncExternalStore((fn) => {
    listeners.add(fn);
    return () => void listeners.delete(fn);
  }, letters);

/**
 * The shortcut a key press stands for, or null. On many keyboards [ and ] need AltGr, which browsers
 * report as Ctrl+Alt.
 */
export function shortcut(e: Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'altKey' | 'metaKey' | 'getModifierState'>): string | null {
  const altGr = e.getModifierState('AltGraph') && (e.key === '[' || e.key === ']');
  if ((e.ctrlKey || e.altKey || e.metaKey) && !altGr) return null;
  if (e.key.length === 1 && !on) return null;
  return e.key.length === 1 ? e.key.toLowerCase() : e.key;
}
