import { useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';

/** on / off: chosen in CIC. null: as the computer is set. */
export type MotionChoice = 'on' | 'off' | null;

const KEY = 'cic.motion';
// Outside a browser (tests, the server reading shared code) there is nothing to move: hold still.
const system: Pick<MediaQueryList, 'matches' | 'addEventListener'> =
  typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : { matches: true, addEventListener: () => undefined };
const listeners = new Set<() => void>();

let choice: MotionChoice = (() => {
  try {
    const v = globalThis.localStorage?.getItem(KEY);
    return v === 'on' || v === 'off' ? v : null;
  } catch {
    return null;
  }
})();

/** Hold still: nothing travels, things simply appear. */
export const calm = (): boolean => (choice ? choice === 'off' : system.matches);

/**
 * How long things take, everywhere. fast: a control answering. base: something appearing or changing in
 * place. move: something going from one place to another. Nothing takes longer, except a handoff in flight.
 */
export const DURATION = { fast: 120, base: 180, move: 240 } as const;
export type Pace = keyof typeof DURATION;
/** The one curve: quick off the mark, settling gently. */
export const EASE = 'cubic-bezier(.2,.8,.2,1)';

/** A duration in ms, or 0 while holding still. */
export const ms = (pace: Pace): number => (calm() ? 0 : DURATION[pace]);

function apply() {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.dataset.motion = calm() ? 'calm' : 'full';
  // The same numbers for the style sheets: calm makes every one of them 0.
  for (const pace of Object.keys(DURATION) as Pace[]) root.style.setProperty(`--${pace}`, `${ms(pace)}ms`);
  root.style.setProperty('--ease', EASE);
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

// ---------------------------------------------------------------- one view becoming another

type Starter = (update: () => void) => { skipTransition(): void; finished: Promise<void> };
let running: { skipTransition(): void } | null = null;
/** The change the browser has not made yet: it waits one frame for a picture of the old view. */
let waiting: (() => void) | null = null;

/** Makes the change still waiting for its transition now, so that whatever comes next sees it made. */
export function settle(): void {
  const u = waiting;
  if (!u) return;
  waiting = null;
  flushSync(u);
  running?.skipTransition();
  running = null;
}

/**
 * One view of the screen becomes another (a page, the code in place of the terminals, the list): the old
 * cross-fades into the new. `update` changes the state; it runs at once when holding still, without the
 * browser's view transitions, or while the window is hidden. A second change while one is under way
 * makes the first at once and ends its fade, so nothing waits for an animation and no press is lost.
 */
export function swap(update: () => void): void {
  settle();
  running?.skipTransition();
  running = null;
  if (typeof document === 'undefined') return update();
  const start = (document as Document & { startViewTransition?: Starter }).startViewTransition?.bind(document);
  if (!start || calm() || document.hidden) {
    update();
    return;
  }
  waiting = update;
  const t = start(() => {
    if (waiting === update) {
      waiting = null;
      flushSync(update);
    }
  });
  running = t;
  t.finished.then(() => running === t && (running = null), () => undefined);
}

/** Something new in a place fades in, instead of popping. Returns nothing; holding still, it simply is there. */
export function fadeIn(el: Element | null | undefined, pace: Pace = 'base'): void {
  if (!el || calm()) return;
  el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: DURATION[pace], easing: EASE });
}

let sheet: CSSStyleSheet | null = null;
/** The page's styles, once, for pictures drawn apart from the page. */
function styles(): CSSStyleSheet {
  if (sheet) return sheet;
  sheet = new CSSStyleSheet();
  const rules: string[] = [];
  for (const s of document.styleSheets) {
    try {
      for (const r of s.cssRules) rules.push(r.cssText);
    } catch {
      /* another origin's sheet: not ours to read */
    }
  }
  sheet.replaceSync(rules.join('\n'));
  return sheet;
}

/**
 * Something that is about to go (a dialog closing) fades where it was instead of vanishing. Call it just
 * before taking it away. What fades is only a picture, apart from the page: nothing can click it, find it,
 * read it out or put the keyboard in it, so nothing waits for it.
 */
export function leave(el: Element | null | undefined, backdrop?: string): void {
  if (!el?.isConnected || calm()) return;
  const r = el.getBoundingClientRect();
  if (!r.width) return;
  const host = document.createElement('div');
  host.className = 'leaving';
  host.setAttribute('aria-hidden', 'true');
  host.inert = true;
  const root = host.attachShadow({ mode: 'open' });
  root.adoptedStyleSheets = [styles()];
  if (backdrop) {
    const b = document.createElement('div');
    b.style.cssText = `position:fixed;inset:0;background:${backdrop}`;
    root.append(b);
  }
  const picture = document.createElement('div');
  picture.className = (el as HTMLElement).className;
  picture.style.cssText = `position:fixed;margin:0;left:${r.left}px;top:${r.top}px;width:${r.width}px;height:${r.height}px;overflow:hidden;animation:none`;
  for (const c of el.childNodes) picture.append(c.cloneNode(true));
  picture.scrollTop = el.scrollTop;
  root.append(picture);
  document.body.append(host);
  host.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.fast, easing: EASE, fill: 'forwards' }).finished.finally(() => host.remove()).catch(() => undefined);
}
