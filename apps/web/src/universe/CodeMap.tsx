import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { partHolds, type Part, type SnippetDetail, type SnippetSummary } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { displayName } from '../lib/universe';
import { areas, at, fill, pour, where, NAMED_FROM, type Piece, type Poured, type Sheet } from './codeLayout';
import type { Rect } from './layout';
import { TONE_WORD, outlineOf, snippetAt, type Picture, type Tone, type Work } from './picture';

/** Characters a column has room for: longer lines run off its edge, as on a screen. */
const WIDE = 96;
const INK = '243,243,240';
export const TONE: Record<Tone, string> = { live: '#dafa9c', open: '#f2b955', proven: '#74d8a0', broken: '#ff857c' };

/** The size of an element, kept up to date. */
/** Narrower than this, an area's name would be cut to a letter or two. */
const NAME_ROOM = 72;

function useSize(ref: RefObject<HTMLElement | null>): { w: number; h: number } {
  const [size, set] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const measure = () => set((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, [ref]);
  return size;
}

function prepare(canvas: HTMLCanvasElement, { w, h }: { w: number; h: number }): CanvasRenderingContext2D | null {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.max(1, Math.round(w * dpr));
  canvas.height = Math.max(1, Math.round(h * dpr));
  const g = canvas.getContext('2d');
  g?.setTransform(dpr, 0, 0, dpr, 0, 0);
  return g;
}

/** Shades of ink a line can have: few enough to draw each shade at once, many enough not to see the steps. */
const SHADES = 48;
const shade = (i: number) => `rgba(${INK},${(i / SHADES).toFixed(3)})`;

/**
 * Lines of code as they look from far away: where they start, how long they are, and bright where much else relies on them.
 * Drawn shade by shade, not line by line: a large project has many thousands of lines, and changing the colour for each
 * one made a frame of its own wait (lib/motion: nothing may stutter).
 */
function drawCode(g: CanvasRenderingContext2D, picture: Picture, pieces: Piece[], work: Work, dim: number, least = 0.17) {
  const plain: number[][] = Array.from({ length: SHADES + 1 }, () => []);
  const marked = new Map<Tone, number[]>();
  const bars: [string, number, number, number][] = [];
  for (const p of pieces) {
    const f = picture.files[p.i]!;
    const known = f.rows.length / 3;
    if (!known) continue;
    const perLine = p.h / (p.to - p.from);
    const rows = Math.max(1, Math.round(p.h / Math.max(1.6, Math.min(perLine, 4.2))));
    const rowH = p.h / rows;
    const ch = p.w / WIDE;
    const marks = work.lines.get(f.path);
    const half = Math.max(0.5, (p.to - p.from) / rows / 2);
    const h = Math.max(0.8, rowH * 0.62);
    for (let r = 0; r < rows; r++) {
      const line = p.from + ((r + 0.5) * (p.to - p.from)) / rows;
      const k = Math.min(known - 1, Math.floor((line * known) / f.lines)) * 3;
      const length = f.rows[k + 1]!;
      if (!length) continue;
      const indent = Math.min(40, f.rows[k]!);
      let tone: Tone | undefined;
      // A changed line must not fall between two rows: any change in the lines this row stands for counts.
      if (marks) for (const m of marks) if (m.from < line + half && m.to + 1 > line - half) tone = m.tone;
      const into = tone ? (marked.get(tone) ?? marked.set(tone, []).get(tone)!) : plain[Math.round(Math.max(least, 0.17 + (0.72 * f.rows[k + 2]!) / 255) * SHADES)]!;
      into.push(p.x + indent * ch, p.y + r * rowH, Math.max(1, Math.min(WIDE - indent, length) * ch), h);
    }
    const tone = work.files.get(f.path);
    if (tone) bars.push([TONE[tone], p.x - 4, p.y, p.h]);
  }
  const draw = (style: string, alpha: number, rects: number[]) => {
    if (!rects.length) return;
    g.globalAlpha = alpha;
    g.fillStyle = style;
    for (let i = 0; i < rects.length; i += 4) g.fillRect(rects[i]!, rects[i + 1]!, rects[i + 2]!, rects[i + 3]!);
  };
  plain.forEach((rects, i) => draw(shade(i), dim, rects));
  for (const [tone, rects] of marked) draw(TONE[tone], 0.9, rects);
  g.globalAlpha = 1;
  for (const [style, x, y, h] of bars) {
    g.fillStyle = style;
    g.fillRect(x, y, 2, h);
  }
}

function drawWords(g: CanvasRenderingContext2D, picture: Picture, plan: Poured & { named: boolean }, dim: number) {
  const word = (text: string, x: number, y: number, w: number) => {
    g.save();
    g.beginPath();
    g.rect(x, y - 12, w, 16);
    g.clip();
    // A name that doesn't fit says so.
    let shown = text;
    while (shown.length > 1 && g.measureText(shown === text ? text : `${shown}…`).width > w) shown = shown.slice(0, -1);
    g.fillText(shown === text ? text : `${shown}…`, x, y);
    g.restore();
  };
  g.globalAlpha = dim;
  g.font = "500 11.5px 'Geist Mono Variable', monospace";
  g.fillStyle = `rgba(${INK},.62)`;
  for (const s of plan.signs) word(s.text, s.x, s.y + 12, s.w);
  g.font = "11px 'Geist Mono Variable', monospace";
  g.fillStyle = `rgba(${INK},.56)`;
  for (const p of plan.pieces) if (plan.named && p.from === 0 && p.w >= NAMED_FROM) word(picture.files[p.i]!.path.split('/').pop()!, p.x, p.y - 4, p.w);
  g.globalAlpha = 1;
}

const sheetsOf = (picture: Picture, child: number | null): Sheet[] =>
  picture.files.flatMap((f, i) => (child === null || f.child === child ? [{ i, path: f.path, lines: f.lines }] : []));

/** The code of one part, small: what a sleeping terminal looks after. */
export const CodeThumb = memo(function CodeThumb({ picture, child, work }: { picture: Picture; child: number; work: Work }) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(host);
  const plan = useMemo(() => pour(sheetsOf(picture, child), { x: 4, y: 0, w: size.w - 4, h: size.h }, { most: 2.2 }), [picture, child, size]);
  useEffect(() => {
    const g = canvas.current && prepare(canvas.current, size);
    if (g) drawCode(g, picture, plan.pieces, work, 1);
  }, [picture, plan, work, size]);
  return <div className="code-thumb" ref={host} aria-hidden="true"><canvas ref={canvas} /></div>;
});

/** A snippet someone clicked, and what it is connected to. */
export interface Picked {
  snippet: SnippetSummary;
  detail: SnippetDetail | null;
}

interface Props {
  projectId: string;
  part: Part;
  picture: Picture;
  regions: Part[];
  work: Work;
  picked: Picked | null;
  onPick(p: Picked | null): void;
  onGo(part: string): void;
  /** What to show at the end of an area's name line: its agent, say. */
  beside?(child: Part): ReactNode;
  /** The areas stand for their parts on this screen: things fly to them, and arrow keys reach them. */
  anchors?: boolean;
  onGrab?(part: string, e: React.PointerEvent): void;
  /** Lines to light up, with the rest held back: what the words beside the picture are about (after idle-c). */
  lit?: Lit[] | null;
}

/** Lines of a file, both ends included, counted from 0. */
export interface Lit {
  file: string;
  from: number;
  to: number;
}

/** The code of a part, large: an area for everything inside it. Point at code to see what it is, click to see what it is connected to. */
export const CodeMap = memo(function CodeMap({ projectId, part, picture, regions, work, picked, onPick, onGo, beside, anchors, onGrab, lit }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(host);
  const [fonts, setFonts] = useState(false);
  const [over, setOver] = useState<{ i: number; line: number; x: number; y: number; snippet: SnippetSummary | null } | null>(null);

  // Names are drawn with the app's own letters: wait for them once.
  useEffect(() => {
    let cancelled = false;
    void document.fonts.load("11px 'Geist Mono Variable'").catch(() => undefined).then(() => !cancelled && setFonts(true));
    return () => {
      cancelled = true;
    };
  }, []);

  // A file has no smaller files inside: its own lines are the picture, and its snippets are found by pointing at them.
  const whole = part.kind === 'file' || regions.every((r) => r.kind === 'snippet');
  const plan = useMemo(() => {
    const box: Rect = { x: 0, y: 0, w: size.w, h: size.h };
    if (size.w < 8 || size.h < 8) return { boxes: [] as Rect[], pieces: [] as Piece[], signs: [] as Poured['signs'], column: 0, named: false };
    // Alone, a file is drawn as wide as it can be, and needs no name: the terminal has it.
    if (whole) {
      const { pieces, column } = pour(sheetsOf(picture, null), { x: 14, y: 4, w: box.w - 28, h: box.h - 8 }, { most: 6.5, widest: 560 });
      const right = Math.max(0, ...pieces.map((q) => q.x + q.w));
      const aside = Math.max(0, (box.w - 14 - right) / 2);
      return { boxes: [], signs: [], named: false, column, pieces: pieces.map((q) => ({ ...q, x: q.x + aside })) };
    }
    const own = regions.map((_, i) => sheetsOf(picture, i));
    const boxes = areas(own.map((f) => f.reduce((n, s) => n + s.lines, 0)), box);
    const all: Poured = { pieces: [], signs: [], column: 0 };
    own.forEach((files, i) => {
      const r = fill(files, boxes[i]!, regions[i]!.kind === 'folder' ? regions[i]!.path : null);
      all.pieces.push(...r.pieces);
      all.signs.push(...r.signs);
      all.column = Math.max(all.column, r.column);
    });
    return { boxes, named: true, ...all };
  }, [picture, regions, whole, size]);

  /** The picked snippet's neighbours: where each one is, and which way the link goes. */
  const links = useMemo(() => {
    if (!picked?.detail) return null;
    const found = new Map<string, { s: SnippetSummary; way: 'in' | 'out' }>();
    for (const l of picked.detail.incoming) if (l.kind !== 'contains' && l.snippet.id !== picked.snippet.id) found.set(l.snippet.id, { s: l.snippet, way: 'in' });
    for (const l of picked.detail.outgoing) if (l.kind !== 'contains' && l.snippet.id !== picked.snippet.id) found.set(l.snippet.id, { s: l.snippet, way: 'out' });
    return [...found.values()];
  }, [picked]);

  useEffect(() => {
    const g = canvas.current && prepare(canvas.current, size);
    if (!g) return;
    const dim = picked ? 0.36 : 1;
    drawCode(g, picture, plan.pieces, work, dim);
    drawWords(g, picture, plan, picked ? 0.5 : 1);
    const spots = (s: SnippetSummary) => {
      const i = picture.at.get(s.file);
      return i === undefined ? [] : where(plan.pieces, i, s.startLine, s.endLine);
    };
    const ring = (r: Rect, colour: string, fillBy: number) => {
      g.beginPath();
      g.roundRect(r.x - 2.5, r.y - 1.5, r.w + 5, r.h + 3, 3);
      g.globalAlpha = fillBy;
      g.fillStyle = colour;
      g.fill();
      g.globalAlpha = 1;
      g.strokeStyle = colour;
      g.lineWidth = 1;
      g.stroke();
    };
    if (picked) {
      const me = spots(picked.snippet);
      const start = me[0];
      for (const l of links ?? []) {
        const colour = l.way === 'in' ? `rgb(${INK})` : TONE.live;
        const to = spots(l.s);
        for (const r of to) ring(r, colour, 0.12);
        if (!start || !to[0]) continue;
        const a = { x: start.x + start.w / 2, y: start.y + Math.min(start.h / 2, 28) };
        const b = { x: to[0].x + to[0].w / 2, y: to[0].y + Math.min(to[0].h / 2, 28) };
        const lift = 24 + Math.abs(b.x - a.x) * 0.12;
        g.beginPath();
        g.moveTo(a.x, a.y);
        g.bezierCurveTo(a.x + (b.x - a.x) * 0.12, a.y - lift, b.x - (b.x - a.x) * 0.12, b.y - lift, b.x, b.y);
        g.globalAlpha = 0.72;
        g.strokeStyle = colour;
        g.lineWidth = 1.2;
        g.stroke();
        g.globalAlpha = 1;
      }
      for (const r of me) ring(r, TONE.live, 0.22);
    }
    if (over?.snippet && over.snippet.id !== picked?.snippet.id) for (const r of spots(over.snippet)) ring(r, `rgb(${INK})`, 0.1);
  }, [picture, plan, work, size, picked, links, over?.snippet, fonts]);

  const shine = useRef<HTMLCanvasElement>(null);
  const shining = useMemo(() => {
    const files = new Set<number>();
    const boxes = (picked ? [] : (lit ?? [])).flatMap((s) => {
      const i = picture.at.get(s.file);
      if (i === undefined) return [];
      files.add(i);
      return where(plan.pieces, i, s.from, s.to);
    });
    return boxes.length ? { boxes, pieces: plan.pieces.filter((p) => files.has(p.i)) } : null;
  }, [lit, picked, picture, plan]);
  useEffect(() => {
    const g = shining && shine.current && prepare(shine.current, size);
    if (!g) return;
    g.save();
    g.beginPath();
    // A single line among thousands would be too thin to find.
    for (const r of shining.boxes) g.rect(r.x - 5, r.y - 1, r.w + 8, Math.max(3, r.h) + 2);
    g.fillStyle = `rgba(${INK},.1)`;
    g.fill();
    g.clip();
    drawCode(g, picture, shining.pieces, work, 1, 0.8);
    g.restore();
  }, [shining, picture, work, size]);

  // ---------------------------------------------------------------- pointing and clicking

  const asked = useRef(0);
  const look = (e: { clientX: number; clientY: number }) => {
    const r = host.current!.getBoundingClientRect();
    const x = e.clientX - r.x;
    const y = e.clientY - r.y;
    const hit = at(plan.pieces, x, y);
    return { x, y, hit };
  };
  const move = (e: React.PointerEvent) => {
    const { x, y, hit } = look(e);
    const turn = ++asked.current;
    if (!hit) return setOver(null);
    const file = picture.files[hit.i]!.path;
    setOver((o) => (o && o.i === hit.i ? { ...hit, x, y, snippet: o.snippet && o.snippet.startLine <= hit.line && o.snippet.endLine >= hit.line ? o.snippet : null } : { ...hit, x, y, snippet: null }));
    outlineOf(projectId, file).then((all) => turn === asked.current && setOver((o) => o && { ...o, snippet: snippetAt(all, hit.line) }), () => undefined);
  };
  const pick = (e: React.MouseEvent) => {
    const { hit } = look(e);
    if (!hit) return onPick(null);
    void outlineOf(projectId, picture.files[hit.i]!.path).then((all) => {
      const snippet = snippetAt(all, hit.line);
      if (!snippet || snippet.id === picked?.snippet.id) return onPick(null);
      onPick({ snippet, detail: null });
      connection.request('snippets.get', { projectId, id: snippet.id }).then((detail) => onPick({ snippet, detail }), (err) => useApp.getState().setError(message(err)));
    }, () => undefined);
  };
  const open = (e: React.MouseEvent) => {
    const { hit } = look(e);
    if (!hit) return;
    void outlineOf(projectId, picture.files[hit.i]!.path).then((all) => {
      const s = snippetAt(all, hit.line);
      onGo(s ? `${s.file}#${s.id}` : picture.files[hit.i]!.path);
    }, () => undefined);
  };

  const fresh = (r: Part) => work.fresh.filter((f) => partHolds(r, f)).length;
  const file = over && picture.files[over.i];
  const tone = file && work.files.get(file.path);
  return (
    <div className={`code-map ${shining ? 'lit' : ''}`} ref={host} role="group" aria-label={`The code of ${part.kind === 'origin' ? 'the project' : part.label}`}>
      {shining && <canvas ref={shine} className="shine" aria-hidden="true" />}
      {plan.boxes.map((b, i) => {
        const r = regions[i]!;
        return (
          <div key={r.id} className="area" style={{ left: b.x, top: b.y, width: b.w, height: b.h }} {...(anchors ? { 'data-part': r.id } : {})}>
            <div className="area-name">
              {/* Too narrow for a name that can be read: "6…" looks broken. The picture and the tooltip say what it is. */}
              <button className="node-open" onClick={() => onGo(r.id)} title={`Go into ${r.label}`}><span className={b.w < NAME_ROOM ? 'sr-only' : 'clip'}>{r.label}</span></button>
              {fresh(r) > 0 && <span className="meta" title="Made by agents. They get a place here once they are merged.">{fresh(r) === 1 ? '1 new file' : `${fresh(r)} new files`}</span>}
              {beside?.(r)}
              {onGrab && <button className="port" tabIndex={-1} aria-hidden="true" title="Drag onto another part to hand something over" onPointerDown={(e) => onGrab(r.id, e)} />}
            </div>
          </div>
        );
      })}
      <canvas ref={canvas} aria-hidden="true" onPointerMove={(e) => e.pointerType === 'mouse' && move(e)} onPointerLeave={() => (asked.current++, setOver(null))} onClick={pick} onDoubleClick={open} />
      {over && file && (
        <div className="code-tip" style={{ left: Math.max(4, Math.min(over.x + 14, size.w - 300)), ...(over.y > size.h - 90 ? { bottom: size.h - over.y + 12 } : { top: over.y + 18 }) }}>
          <b className="clip">{over.snippet ? displayName(over.snippet) : file.path.split('/').pop()}</b>
          <span className="path-end"><bdi>{file.path}:{over.line + 1}</bdi></span>
          {tone && <span><i className="swatch" style={{ background: TONE[tone] }} /> {TONE_WORD[tone]}</span>}
        </div>
      )}
      {picked && <PickedBar picked={picked} links={links} here={(s) => picture.at.has(s.file)} onGo={() => onGo(`${picked.snippet.file}#${picked.snippet.id}`)} onClose={() => onPick(null)} />}
    </div>
  );
});

function PickedBar({ picked, links, here, onGo, onClose }: { picked: Picked; links: { s: SnippetSummary; way: 'in' | 'out' }[] | null; here: (s: SnippetSummary) => boolean; onGo: () => void; onClose: () => void }) {
  const count = (way: 'in' | 'out') => links?.filter((l) => l.way === way).length ?? 0;
  const elsewhere = links?.filter((l) => !here(l.s)).length ?? 0;
  return (
    <div className="picked" role="status">
      <b className="clip">{displayName(picked.snippet)}</b>
      {links ? (
        <>
          <span><i className="swatch" style={{ background: `rgb(${INK})` }} /> used by {count('in')}</span>
          <span><i className="swatch" style={{ background: TONE.live }} /> uses {count('out')}</span>
          {elsewhere > 0 && <span className="muted">{elsewhere} of them outside this part</span>}
        </>
      ) : (
        <span className="muted">Looking up what it is connected to…</span>
      )}
      <button className="btn small" onClick={onGo}>Go to it</button>
      <button className="btn ghost small" onClick={onClose}>Close</button>
    </div>
  );
}

/** What the colours mean: only those that are on screen. */
export function CodeLegend({ work }: { work: Work }) {
  const tones = (['live', 'open', 'proven', 'broken'] as const).filter((t) => [...work.files.values()].includes(t));
  return (
    <div className="code-legend meta">
      <span><i className="bright" aria-hidden="true" /> brighter: more code relies on it</span>
      {tones.map((t) => <span key={t}><i className="swatch" style={{ background: TONE[t] }} /> {TONE_WORD[t]}</span>)}
    </div>
  );
}
