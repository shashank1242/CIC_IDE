import { DURATION, EASE, calm } from '../lib/motion';
import type { Rect } from './layout';

/** Arriving and settling: the one curve (lib/motion). A handoff in flight travels on its own, slower one. */
export const SETTLE = EASE;
export const TRAVEL = 'cubic-bezier(.65,0,.35,1)';
export const TRAVEL_MS = DURATION.move;

export interface Seen {
  rect: Rect;
  el: HTMLElement;
}

/** Every terminal on screen by part, with its place. */
export function survey(stage: HTMLElement): Map<string, Seen> {
  const at = stage.getBoundingClientRect();
  const out = new Map<string, Seen>();
  for (const el of stage.querySelectorAll<HTMLElement>('[data-part]')) {
    const r = el.getBoundingClientRect();
    if (r.width) out.set(el.dataset.part!, { el, rect: { x: r.x - at.x, y: r.y - at.y, w: r.width, h: r.height } });
  }
  return out;
}

/**
 * Moves from one level to the next: the terminal you chose grows into the middle, the one you came
 * from shrinks to where it now belongs, and the others leave or arrive around them.
 */
export function travel(stage: HTMLElement, ghosts: HTMLElement, before: Map<string, Seen>, deeper: boolean): void {
  if (calm()) return;
  const after = survey(stage);
  const cx = stage.clientWidth / 2;
  const cy = stage.clientHeight / 2;
  const outward = (r: Rect, by: number) => {
    const dx = r.x + r.w / 2 - cx;
    const dy = r.y + r.h / 2 - cy;
    const d = Math.hypot(dx, dy) || 1;
    return `translate(${(dx / d) * by}px, ${(dy / d) * by}px)`;
  };
  let i = 0;
  for (const [part, { el, rect }] of after) {
    const from = before.get(part)?.rect;
    if (from) {
      el.animate(
        [{ transformOrigin: '0 0', transform: `translate(${from.x - rect.x}px, ${from.y - rect.y}px) scale(${from.w / rect.w}, ${from.h / rect.h})` }, { transformOrigin: '0 0', transform: 'none' }],
        { duration: TRAVEL_MS, easing: SETTLE },
      );
    } else {
      // Going deeper, what is inside comes out of the middle; going back, the surroundings close in again.
      el.animate([{ opacity: 0, transform: `${outward(rect, deeper ? -90 : 130)} scale(${deeper ? 0.82 : 1.04})` }, { opacity: 1, transform: 'none' }], {
        // Together they still end within the move: what arrives is never what holds anyone up.
        duration: DURATION.base, delay: Math.min(i++ * 10, TRAVEL_MS - DURATION.base), easing: SETTLE, fill: 'backwards',
      });
    }
  }
  for (const [part, { el, rect }] of before) {
    if (after.has(part)) continue;
    const ghost = el.cloneNode(true) as HTMLElement;
    // Only a picture: nothing may take it for the terminal it was, above all not the keyboard.
    for (const a of ['data-part', 'data-center', 'data-home', 'aria-describedby']) ghost.removeAttribute(a);
    ghost.setAttribute('aria-hidden', 'true');
    ghost.inert = true;
    Object.assign(ghost.style, { position: 'absolute', left: `${rect.x}px`, top: `${rect.y}px`, width: `${rect.w}px`, height: `${rect.h}px`, transform: 'none' });
    ghosts.append(ghost);
    ghost
      .animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: `${outward(rect, deeper ? 130 : -90)} scale(${deeper ? 1.04 : 0.82})` }], { duration: DURATION.base, easing: SETTLE, fill: 'forwards' })
      .finished.finally(() => ghost.remove());
  }
}

const SVG = 'http://www.w3.org/2000/svg';
const FLIGHT_MS = 1250;

/**
 * Something handed over: a light runs along the line between two terminals and carries a slip with
 * what it is about. Resolves when it has arrived.
 */
export function fly(layer: HTMLElement, path: string, title: string): Promise<void> {
  if (calm()) return Promise.resolve();
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'flight');
  const trail = (width: number, length: number, opacity: number) => {
    const p = document.createElementNS(SVG, 'path');
    p.setAttribute('d', path);
    p.setAttribute('pathLength', '1');
    p.style.strokeWidth = String(width);
    p.style.opacity = String(opacity);
    p.style.strokeDasharray = `${length} 2`;
    svg.append(p);
    p.animate([{ strokeDashoffset: length }, { strokeDashoffset: length - 1 }], { duration: FLIGHT_MS, easing: TRAVEL, fill: 'forwards' });
  };
  // A comet: long and faint, then shorter and brighter towards the head.
  trail(2, 0.34, 0.22);
  trail(2, 0.2, 0.45);
  trail(2.5, 0.08, 1);
  const slip = document.createElement('div');
  slip.className = 'slip';
  slip.textContent = title;
  slip.style.offsetPath = `path('${path}')`;
  layer.append(svg, slip);
  const ride = slip.animate(
    [
      { offsetDistance: '0%', opacity: 0, scale: 0.7 },
      { offset: 0.16, opacity: 1, scale: 1 },
      { offset: 0.84, opacity: 1, scale: 1 },
      { offsetDistance: '100%', opacity: 0, scale: 0.7 },
    ],
    { duration: FLIGHT_MS, easing: TRAVEL, fill: 'forwards' },
  );
  const done = () => {
    svg.animate([{ opacity: 1 }, { opacity: 0 }], { duration: DURATION.base, fill: 'forwards' }).finished.finally(() => svg.remove());
    slip.remove();
  };
  return ride.finished.then(done, done);
}

/** The receiving terminal takes it in. */
export function receive(el: HTMLElement | undefined): void {
  if (!el || calm()) return;
  el.animate([{ outline: '2px solid var(--accent)', outlineOffset: '0px' }, { outline: '2px solid transparent', outlineOffset: '7px' }], { duration: DURATION.move, easing: SETTLE });
}
