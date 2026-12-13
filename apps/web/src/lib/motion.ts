import { useSyncExternalStore } from 'react';

/** on / off: chosen in CIC. null: as the computer is set. */
export type MotionChoice = 'on' | 'off' | null;

const KEY = 'cic.motion';
const system = matchMedia('(prefers-reduced-motion: reduce)');
const listeners = new Set<() => void>();

let choice: MotionChoice = (() => {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
})();

/** Hold still: nothing travels, things simply appear. */
export const calm = (): boolean => (choice ? choice === 'off' : system.matches);

function apply() {
  document.documentElement.dataset.motion = calm() ? 'calm' : 'full';
  for (const fn of listeners) fn();
}

export function setMotion(next: MotionChoice): void {
  choice = next;
  try {
    if (next) localStorage.setItem(KEY, next);
    else localStorage.removeItem(KEY);
  } catch {
    /* private mode: until the page is closed */
  }
  apply();
}

system.addEventListener('change', apply);
apply();

const subscribe = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
/** The choice made in CIC, and whether the computer itself asks for stillness. */
export function useMotion(): { choice: MotionChoice; systemCalm: boolean } {
  const c = useSyncExternalStore(subscribe, () => choice);
  const systemCalm = useSyncExternalStore(subscribe, () => system.matches);
  return { choice: c, systemCalm };
}
