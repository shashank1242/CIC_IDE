/** CIC's icons: one 16px grid, one 1.5px rounded stroke, always the text's colour. */
const PATHS = {
  universe: 'M8 6.4a1.6 1.6 0 1 0 0 3.2 1.6 1.6 0 0 0 0-3.2M12.9 4.6A6 6 0 1 0 14 8M12.6 2.6h.01',
  tasks: 'M2.5 2.5h3v11h-3zM6.5 2.5h3v7h-3zM10.5 2.5h3v9h-3z',
  reports: 'M3.5 1.8h6l3 3v9.4h-9zM5.6 8.6l1.6 1.6 3-3.4',
  skills: 'M2.5 3.2c2-.7 4-.5 5.5.6 1.5-1.1 3.5-1.3 5.5-.6v9.2c-2-.7-4-.5-5.5.6-1.5-1.1-3.5-1.3-5.5-.6zM8 3.8v9.2',
  settings: 'M2 4.5h6.5M12.5 4.5H14M2 11.5h1.5M7.5 11.5H14M10.5 2.7a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6M5.5 9.7a1.8 1.8 0 1 0 0 3.6 1.8 1.8 0 0 0 0-3.6',
  team: 'M6 2.8a2.3 2.3 0 1 0 0 4.6 2.3 2.3 0 0 0 0-4.6M1.8 13c.2-2.3 1.9-3.7 4.2-3.7s4 1.4 4.2 3.7M10.5 3a2.2 2.2 0 0 1 0 4.2M12 9.6c1.3.5 2.1 1.7 2.2 3.4',
  search: 'M7 2.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9M10.4 10.4l3.3 3.3',
  close: 'M4 4l8 8M12 4l-8 8',
  plus: 'M8 3v10M3 8h10',
  branch: 'M4.5 5.7v4.6M4.5 2.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4M4.5 10.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4M11.5 3.3a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4M11.5 6.7c0 2.3-2.3 2.6-4.3 3',
  more: 'M3.5 8h.01M8 8h.01M12.5 8h.01',
  grip: 'M6 3.5h.01M10 3.5h.01M6 8h.01M10 8h.01M6 12.5h.01M10 12.5h.01',
  folder: 'M1.8 4.2c0-.6.4-1 1-1h3.4l1.5 1.7h5.5c.6 0 1 .4 1 1v6c0 .6-.4 1-1 1H2.8c-.6 0-1-.4-1-1z',
  lock: 'M3.8 7.2h8.4v6.3H3.8zM5.5 7.2V5a2.5 2.5 0 0 1 5 0v2.2',
  check: 'M3 8.5l3.2 3.2L13 4.8',
  alert: 'M8 2.2l6.3 11.3H1.7zM8 6.5v3M8 11.6h.01',
  down: 'M4 6.2l4 4 4-4',
  right: 'M6.2 4l4 4-4 4',
  up: 'M8 13V3.5M4 7.2L8 3.3l4 3.9',
  back: 'M13 8H3.5M7.2 4L3.3 8l3.9 4',
  dock: 'M2 3h12v10H2zM10 3v10',
  copy: 'M5.5 5.5h8v8h-8zM10.5 5.5v-3h-8v8h3',
  home: 'M2.5 7.5L8 2.8l5.5 4.7M4 6.5v6.7h8V6.5',
  drive: 'M2 9.2h12v3.6H2zM2 9.2l2-6h8l2 6M11.5 11h.01',
  target: 'M8 4.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M8 1.5v3M8 11.5v3M1.5 8h3M11.5 8h3',
  link: 'M6.5 9.5l3-3M7.3 4.7l1.4-1.4a2.8 2.8 0 0 1 4 4L11.3 8.7M8.7 11.3l-1.4 1.4a2.8 2.8 0 0 1-4-4l1.4-1.4',
  terminal: 'M1.8 3h12.4v10H1.8zM4.3 6.2L6.2 8l-1.9 1.8M8 10h3.5',
  send: 'M2.5 8l11-5-3.6 10.5-2.6-4z',
  clock: 'M8 2a6 6 0 1 0 0 12A6 6 0 0 0 8 2M8 4.8V8l2.3 1.5',
  undo: 'M5.7 3L2.8 5.9l2.9 2.9M3 5.9h6.3a3.6 3.6 0 0 1 0 7.2H6',
  external: 'M9.5 2.5h4v4M13.3 2.7L7.5 8.5M11.5 9.5v4h-9v-9h4',
  left: 'M9.8 4l-4 4 4 4',
  play: 'M5 3l7.5 5L5 13z',
  file: 'M4 1.8h5.2L12.2 5v9.2H4zM9 2v3.2h3',
  stack: 'M8 2.2l6 3-6 3-6-3zM2 8.2l6 3 6-3M2 11l6 3 6-3',
  code: 'M5.5 4.5L2 8l3.5 3.5M10.5 4.5L14 8l-3.5 3.5',
  list: 'M5.5 4h8M5.5 8h8M5.5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01',
  handoff: 'M1.8 5.2h5.4v5.6H1.8zM9.5 8h4.7M11.8 5.4L14.4 8l-2.6 2.6',
  expand: 'M9.5 2.5h4v4M6.5 13.5h-4v-4M13.2 2.8L9.4 6.6M2.8 13.2l3.8-3.8',
  shrink: 'M13.5 6.5h-4v-4M2.5 9.5h4v4M9.6 6.4l3.8-3.8M6.4 9.6l-3.8 3.8',
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16, className = '' }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg className={`icon ${className}`} width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={name === 'more' || name === 'grip' ? 2.2 : 1.4} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}

/** CIC's mark: a prompt held in an open orbit. */
export function Mark({ size = 20 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M16.4 5.6A7.8 7.8 0 1 0 16.4 14.4" stroke="var(--text)" strokeWidth="2" strokeLinecap="round" />
      <path d="M8.4 7.2L11.4 10l-3 2.8" stroke="var(--accent)" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export type RingState = 'empty' | 'started' | 'nearly' | 'full' | 'done' | 'stale' | 'failed' | 'off';

const RING: Record<RingState, { color: string; dash?: string; turn?: number }> = {
  empty: { color: 'var(--text-3)', dash: '2 2.71' },
  started: { color: 'var(--accent)', turn: 0.4 },
  nearly: { color: 'var(--warn)', turn: 0.75 },
  full: { color: 'var(--ok)' },
  done: { color: 'var(--ok)' },
  stale: { color: 'var(--warn)', dash: '8 4.12' },
  failed: { color: 'var(--danger)' },
  off: { color: 'var(--text-3)' },
};

/**
 * How close work is to proven, as an orbit that closes: dashed = not begun, part way = in hand,
 * closed = approved or verified. The shape carries the meaning, so it reads without colour.
 */
export function Ring({ state, size = 16 }: { state: RingState; size?: number }) {
  const r = 6;
  const len = 2 * Math.PI * r;
  const { color, dash, turn } = RING[state];
  return (
    <svg className="ring" width={size} height={size} viewBox="0 0 16 16" fill="none" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {turn && <circle cx="8" cy="8" r={r} stroke="var(--line-2)" strokeWidth="1.75" />}
      <circle
        cx="8"
        cy="8"
        r={r}
        stroke={color}
        strokeWidth="1.75"
        fill={state === 'done' ? color : 'none'}
        strokeDasharray={turn ? `${len * turn} ${len}` : dash}
        strokeLinecap={dash ? 'butt' : 'round'}
        transform="rotate(-90 8 8)"
      />
      {state === 'full' && <path d="M5.5 8.2l1.8 1.8 3.3-3.7" stroke={color} strokeWidth="1.5" />}
      {state === 'done' && <path d="M5.5 8.2l1.8 1.8 3.3-3.7" stroke="var(--bg)" strokeWidth="1.75" />}
      {state === 'failed' && <path d="M6 6l4 4M10 6l-4 4" stroke={color} strokeWidth="1.5" />}
      {state === 'off' && <path d="M5 11l6-6" stroke={color} strokeWidth="1.5" />}
    </svg>
  );
}
