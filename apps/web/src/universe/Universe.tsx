import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Handoff, Part, PartLevel, Project } from '@cic/protocol';
import { cut, isOpen, partFile, partHolds } from '@cic/protocol';
import { useApp } from '../store';
import { useAgents } from '../agents/store';
import { useTeam } from '../team/store';
import { focusOn } from '../lib/focus';
import { shortcut } from '../lib/keys';
import { setMotion, settle, useMotion } from '../lib/motion';
import { Guard } from '../ui/Guard';
import { Icon } from '../ui/Icon';
import { Center } from './Center';
import { HandoffDialog, HandoffLog, partName } from './HandoffDialog';
import { People, PartCard, sizeOf, type Folk } from './PartCard';
import { useProofs, useWork } from './picture';
import { reaching, tipOf, useAbout, useEdited, useStrands, within } from './strands';
import { isNews, useVisit, watchVisit } from '../lib/away';
import { useNow } from '../lib/clock';
import { Thread } from './Thread';
import { Trail } from './Trail';
import { fly, receive, survey, travel, type Seen } from './flight';
import { PENDING, STATE_WORD, linkedTo, loadLevel, mainSession, sessionsHere, standsFor, stateOf, surroundings, useLevel, useNeedsYou } from './level';
import { arrange, cable, neighbour, route, type Direction, type Rect } from './layout';
import { arrow, mapPlan, quiet, relations, tidy, tiers, type MapPlan } from './architecture';
import { tourOf } from './tour';
import { cast, headline, tell, treeOf } from './story';
import { useProcesses } from './subtrees';
import { Story, Tour } from './Narrator';

const placeName = (id: string) => (id === '' ? 'the Origin' : partName(id, ''));
const FULL_KEY = 'cic.universe.full';
const TOURED_KEY = (id: string) => `cic.toured.${id}`;
const typing = (t: EventTarget | null) => t instanceof HTMLElement && t.closest('input, textarea, select, .monaco-editor, .xterm, dialog, .menu, .branch-pop') !== null;
/** When a field goes away while someone types in it (its agent started, or stopped), the next letters were still meant for it. */
const STILL_TYPING_MS = 1000;

/** What Enter and Ctrl+` put the keyboard in: the terminal, the line to tell an agent something, or the code. */
const keyboardOf = (root: HTMLElement | null) =>
  root?.querySelector<HTMLElement>('[data-center] :is(.xterm-helper-textarea, .tell textarea, .editor-host textarea, .editor-host .native-edit-context)') ?? null;

/** The project as terminals: the one you are at in the middle, the parts inside it around it. */
export function Universe({ project, onList }: { project: Project; onList(): void }) {
  const wanted = useApp((s) => s.part);
  const goTo = useApp((s) => s.goTo);
  const { level, error } = useLevel(project.id, wanted);
  const indexing = useApp((s) => s.indexStatus[project.id]?.state === 'indexing');
  const above = useLevel(project.id, level?.trail.at(-1)?.id ?? '').level;

  const { panes, screens, notices, reports, handoffs, activePane, loaded } = useAgents();
  const motion = useMotion();
  const presence = useTeam((s) => s.presence);
  const me = useTeam((s) => s.me?.id);
  const asking = useNeedsYou();

  const stage = useRef<HTMLDivElement>(null);
  const flights = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  const [full, setFullState] = useState(() => {
    try {
      return localStorage.getItem(FULL_KEY) === '1';
    } catch {
      return false;
    }
  });
  // What the keys see at once: a key pressed right after Z must not see the screen as it was before Z.
  const fullNow = useRef(full);
  fullNow.current = full;
  const setFull = useCallback((v: boolean) => {
    fullNow.current = v;
    setFullState(v);
    try {
      localStorage.setItem(FULL_KEY, v ? '1' : '0');
    } catch {
      /* private mode: not remembered */
    }
  }, []);
  const proofs = useProofs(project.id);
  const work = useWork(proofs);
  // What became of the work here, what the parts are for, and which of it is news to this person.
  const strands = useStrands(project.id, proofs);
  const about = useAbout(project.id, level?.part.id ?? null);
  // A file's snippets are told apart by their code in each agent's copy.
  const edited = useEdited(project.id, level && (level.part.kind === 'file' || level.part.kind === 'snippet') ? partFile(level.part.id) : null, proofs);
  const origin = useLevel(project.id, '').level;
  const processes = useProcesses(project.id, origin);
  const visit = useVisit(project.id);
  const now = useNow();
  useEffect(() => watchVisit(project.id), [project.id]);
  const [handing, setHanding] = useState<{ from: string; to: string | null } | null>(null);
  const [log, setLog] = useState(false);
  const [hover, setHover] = useState<string | null>(null);

  // The stage is only there once the first level has loaded.
  const ready = level !== null;
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    const measure = () => setSize((s) => (s.w === el.clientWidth && s.h === el.clientHeight ? s : { w: el.clientWidth, h: el.clientHeight }));
    measure();
    const o = new ResizeObserver(measure);
    o.observe(el);
    return () => o.disconnect();
  }, [ready]);

  // The address named something that is gone, or inside something: keep it honest.
  useEffect(() => {
    if (level && level.part.id !== wanted && above) {
      void loadLevel(project.id, wanted).then((l) => l === level && goTo(level.part.id, true), () => undefined);
    }
  }, [level, wanted, above, goTo, project.id]);

  const children = useMemo(() => (full ? [] : (level?.children ?? [])), [level, full]);
  // The parts as a map: who uses whom, in rows by what they stand on.
  const all = useMemo(() => (level ? relations(level) : []), [level]);
  const rows = useMemo(() => tiers(children, all), [children, all]);
  const rel = useMemo(() => tidy(all, rows), [all, rows]);
  const atRest = useMemo(() => quiet(rel, Math.max(8, children.length + 4)), [rel, children.length]);
  const plan = useMemo<MapPlan | null>(() => {
    if (children.length) return mapPlan(children, rows, size.w, size.h);
    const a = arrange(0, size.w, size.h);
    return a && { ...a, map: { x: 0, y: 0, w: 0, h: 0 }, outside: { x: 0, y: 0, w: 0, h: 0 }, rowOf: [] };
  }, [children, rows, size]);

  // ---------------------------------------------------------------- the tour, and processes told as stories

  const [touring, setTouring] = useState<number | null>(null);
  const [telling, setTelling] = useState<{ id: string; at: number; playing: boolean } | null>(null);
  const endTour = useCallback(() => {
    setTouring(null);
    try {
      localStorage.setItem(TOURED_KEY(project.id), '1');
    } catch {
      /* private mode: the tour comes again next time */
    }
  }, [project.id]);
  // The first time someone opens a project, CIC shows them around it first.
  useEffect(() => {
    if (!level || level.part.id !== '' || !plan || !children.length) return;
    let seen = false;
    try {
      seen = localStorage.getItem(TOURED_KEY(project.id)) === '1';
    } catch {
      /* private mode */
    }
    if (!seen) setTouring((t) => t ?? 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level?.part.id, project.id, Boolean(plan), children.length]);

  // ---------------------------------------------------------------- moving between levels

  const hereId = level?.part.id;
  // The terminals travel when you go somewhere, or fill the screen (Z). Terminals and Code cross-fade instead (store.setLook).
  const shown = useRef<{ part: string; depth: number; full: boolean } | null>(null);
  const leaving = useRef<Map<string, Seen> | null>(null);
  const moved = (w: typeof shown.current) => w !== null && hereId !== undefined && (w.part !== hereId || w.full !== full);
  // Read what is on screen while it is still there: after this render the old terminals are gone.
  if (stage.current && moved(shown.current)) leaving.current = survey(stage.current);
  useLayoutEffect(() => {
    if (hereId === undefined) return;
    const depth = level!.trail.length;
    const was = shown.current;
    shown.current = { part: hereId, depth, full };
    if (stage.current && ghosts.current && moved(was) && leaving.current && plan) travel(stage.current, ghosts.current, leaving.current, was!.part !== hereId ? depth >= was!.depth : full);
    leaving.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hereId, full]);

  // You are where you went: the keyboard and a screen reader go along. Only the steps to the neighbours keep
  // focus, so that you can press on; and opening the page leaves it at the top.
  const arrived = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (hereId === undefined) return;
    const first = arrived.current === null;
    if (arrived.current === hereId) return;
    arrived.current = hereId;
    const now = document.activeElement;
    if (first ? !now?.matches('.stage') : now?.closest('.steps')) return;
    if (stage.current) stage.current.scrollTop = 0;
    focusOn(stage.current?.querySelector<HTMLElement>('[data-center]'));
  }, [hereId]);

  const go = useCallback((part: string) => {
    useAgents.setState({ activePane: null });
    goTo(part);
  }, [goTo]);
  const up = useCallback(() => {
    const parent = level?.trail.at(-1);
    if (parent) go(parent.id);
  }, [level, go]);

  // ---------------------------------------------------------------- things handed over

  /** The box on screen that stands for a part, wherever it is in the project. */
  const boxOf = useCallback((l: PartLevel, part: string | null): { rect: Rect; el: HTMLElement } | null => {
    const root = stage.current;
    if (!root) return null;
    const at = root.getBoundingClientRect();
    const find = (sel: string, scope: ParentNode = root) => scope.querySelector<HTMLElement>(sel);
    const near = part === null ? null : standsFor(l, part);
    const el =
      part === null ? find('[data-center]')
      : near ? find(`[data-part="${CSS.escape(near.id)}"]`)
      : (find(`[data-stop="${CSS.escape([...l.trail].reverse().find((t) => t.id === part || t.id === '')?.id ?? '')}"]`, document) ?? find('[data-center]'));
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { el, rect: { x: r.x - at.x, y: r.y - at.y, w: r.width, h: r.height } };
  }, []);

  const flown = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (!level) return;
    const underWay = (h: Handoff) => h.state !== 'writing' && h.state !== 'cancelled' && h.state !== 'failed';
    // What was already under way when the page opened is not news.
    // Out of touch: what happened meanwhile is told by the states it left, not flown all at once.
    if (!loaded) flown.current = null;
    if (!flown.current) {
      if (loaded) flown.current = new Set(handoffs.filter(underWay).map((h) => h.id));
      return;
    }
    for (const h of handoffs) {
      if (!underWay(h) || flown.current.has(h.id)) continue;
      flown.current.add(h.id);
      const a = boxOf(level, h.fromPart);
      const b = boxOf(level, h.toPart);
      if (!a || !b || !flights.current) continue;
      if (a.el === b.el) receive(b.el);
      else void fly(flights.current, route(a.rect, b.rect), h.title || 'What it knows').then(() => receive(b.el));
    }
  }, [handoffs, level, loaded, boxOf]);

  /** Drag from a terminal's port to another terminal. */
  const grab = useCallback((from: string, e: React.PointerEvent) => {
    const root = stage.current;
    const layer = flights.current;
    if (e.button !== 0 || !root || !layer || !level || !project.trusted) return;
    const start = { x: e.clientX, y: e.clientY };
    const a = boxOf(level, from);
    if (!a) return;
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('class', 'pull');
    const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    svg.append(line);
    let over: HTMLElement | null = null;
    const move = (m: PointerEvent) => {
      if (!svg.isConnected) {
        if (Math.hypot(m.clientX - start.x, m.clientY - start.y) < 6) return;
        layer.append(svg);
        root.dataset.pulling = '';
      }
      const at = root.getBoundingClientRect();
      line.setAttribute('d', cable(a.rect, { x: m.clientX - at.x - 1, y: m.clientY - at.y - 1, w: 2, h: 2 }));
      const t = (document.elementFromPoint(m.clientX, m.clientY) as HTMLElement | null)?.closest<HTMLElement>('[data-part], [data-stop]') ?? null;
      const id = t?.dataset.part ?? t?.dataset.stop;
      const next = t && id !== from && !id!.includes('//') ? t : null;
      if (next !== over) {
        over?.removeAttribute('data-drop');
        next?.setAttribute('data-drop', '');
        over = next;
      }
    };
    const end = (m: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      delete root.dataset.pulling;
      over?.removeAttribute('data-drop');
      const pulled = svg.isConnected;
      svg.remove();
      const to = over?.dataset.part ?? over?.dataset.stop;
      if (pulled && m.type === 'pointerup') {
        // The button under the pointer must not also count as clicked.
        const swallow = (c: MouseEvent) => (c.stopPropagation(), c.preventDefault());
        window.addEventListener('click', swallow, { capture: true, once: true });
        setTimeout(() => {
          // Let go outside the window there is no such click, and the next real one counts.
          window.removeEventListener('click', swallow, true);
          if (to !== undefined) setHanding({ from, to });
        });
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }, [level, boxOf, project.trusted]);

  // ---------------------------------------------------------------- keyboard

  const siblings = useMemo(() => (above && level && level.part.id !== '' ? above.children.map((c) => ({ id: c.id, label: c.label })) : []), [above, level]);
  const nextAsking = useCallback(() => {
    const at = asking.findIndex((p) => p.id === activePane);
    const next = asking[(at + 1) % asking.length];
    if (next) useAgents.getState().show(next.id);
  }, [asking, activePane]);

  const typed = useRef<{ into: Element; at: number } | null>(null);
  const stopsRef = useRef(0);
  const linesRef = useRef(0);
  // The keys read everything through this, filled in on every render: the listener below stays the same, so
  // there is no moment between a change and React putting in a new listener in which a key sees the old state.
  const keyState = useRef({ up, asking, nextAsking, level, siblings, go, trusted: project.trusted, touring, telling, stops: 0, lines: 0, endTour });
  keyState.current = { up, asking, nextAsking, level, siblings, go, trusted: project.trusted, touring, telling, stops: stopsRef.current, lines: linesRef.current, endTour };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A view still on its way in counts as there: the key acts on what it will see.
      if (!typing(e.target)) settle();
      const { up, asking, nextAsking, level, siblings, go, trusted, touring, telling, stops, lines, endTour } = keyState.current;
      const full = fullNow.current;
      // Out of the terminal (or the code) and back, with a key no program in it uses.
      if (e.ctrlKey && e.code === 'Backquote') {
        e.preventDefault();
        e.stopPropagation();
        // The person decides where the keyboard is now: a terminal that was about to take it doesn't.
        useAgents.setState({ focusPane: null });
        const inside = keyboardOf(stage.current);
        if (inside && !inside.matches(':focus, :focus-within')) inside.focus();
        else stage.current?.querySelector<HTMLElement>('[data-center]')?.focus();
        return;
      }
      if (typing(e.target)) {
        typed.current = { into: e.target as Element, at: Date.now() };
        return;
      }
      const pressed = shortcut(e);
      if (pressed === null || document.querySelector('dialog[open]')) return;
      if (pressed.length === 1 && typed.current && !typed.current.into.isConnected && Date.now() - typed.current.at < STILL_TYPING_MS) {
        typed.current.at = Date.now();
        return;
      }
      // In the tour or a story, the arrows step through it and Esc ends it.
      if (touring !== null || telling) {
        const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
        if (step && !(e.target as HTMLElement).closest('.narr-stops')) {
          e.preventDefault();
          if (touring !== null) setTouring(Math.max(0, Math.min(stops - 1, touring + step)));
          else setTelling({ ...telling!, at: Math.max(0, Math.min(lines - 1, telling!.at + step)), playing: false });
          return;
        }
        if (pressed === 'Escape') {
          e.preventDefault();
          if (touring !== null) endTour();
          else setTelling(null);
          return;
        }
      }
      const arrow = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, Direction>)[e.key];
      const root = stage.current;
      if (arrow && root && !(e.target as HTMLElement).closest('[role=tablist]')) {
        const seen = [...survey(root)];
        const now = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-part]') ?? root.querySelector<HTMLElement>('[data-center]');
        const from = seen.find(([, s]) => s.el === now);
        if (!from) return;
        const others = seen.filter(([, s]) => s.el !== now);
        const i = neighbour(from[1].rect, others.map(([, s]) => s.rect), arrow);
        if (i === null) return;
        e.preventDefault();
        const el = others[i]![1].el;
        (el.querySelector<HTMLElement>('.node-open') ?? el).focus();
        return;
      }
      const key = pressed;
      if (key === 'Escape') full ? setFull(false) : up();
      else if (key === 'Enter' && document.activeElement === root?.querySelector('[data-center]')) {
        // Still held down from opening this terminal: that was one press, not two.
        if (!e.repeat) keyboardOf(root)?.focus();
      }
      else if (key === 't' && level && level.children.length) (setTelling(null), setTouring(0));
      else if (key === 'z') setFull(!full);
      else if (key === 'n' && asking.length) nextAsking();
      else if (key === 'h' && level && trusted) {
        // With a terminal around it chosen, that is the one to hand to: what dragging does, with two keys.
        const to = document.activeElement?.closest<HTMLElement>('.around')?.dataset.part ?? null;
        setHanding({ from: level.part.id, to: to?.includes('//') ? null : to });
      }
      else if ((key === '[' || key === ']') && siblings.length > 1) {
        const at = siblings.findIndex((s) => s.id === level?.part.id);
        go(siblings[(at + (key === ']' ? 1 : -1) + siblings.length) % siblings.length]!.id);
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [setFull]);

  // ---------------------------------------------------------------- what is where

  const sessions = useMemo(() => (level ? sessionsHere(level, panes) : []), [level, panes]);
  // An agent of a part that is not shown as a terminal of its own (or is gone) is only a tab here: never mistake it for this one.
  const session = sessions.find((p) => p.id === activePane) ?? mainSession(sessions.filter((p) => p.part === hereId)) ?? mainSession(sessions.filter((p) => p.status !== 'running'));
  // Teammates see which terminal you have in front of you, and leaving one lets go of its keyboard.
  useEffect(() => {
    const inView = session?.id ?? null;
    // On the way somewhere else: the one asked for there is not on this level yet.
    // Somewhere without a terminal, too: whatever terminal was in front of you before is not any more.
    if (level && level.part.id === wanted && inView !== activePane && (inView || loaded)) useAgents.setState({ activePane: inView });
  }, [level, wanted, session, activePane, loaded]);

  const findings = useMemo(() => reports.flatMap((r) => r.findings.filter((f) => f.file && (f.severity === 'blocker' || f.severity === 'major')).map((f) => f.file!)), [reports]);
  const pending = handoffs.filter((h) => PENDING.includes(h.state));

  const facts = (c: Part) => {
    const within = panes.filter((p) => partHolds(c, p.part));
    const own = mainSession(within.filter((p) => p.part === c.id));
    return {
      state: stateOf(own, own && screens[own.id], own && notices[own.id]),
      screen: own && screens[own.id],
      inside: within.filter((p) => p.part !== c.id).map((pane) => ({ pane, state: stateOf(pane, screens[pane.id], notices[pane.id]) })),
      // Not what is merged already: that is no longer a change.
      changed: [...work.files.keys()].filter((f) => partHolds(c, f)).length,
      problems: findings.filter((f) => partHolds(c, f)).length,
      people: folks.filter((f) => partHolds(c, f.part)),
      arriving: pending.filter((h) => partHolds(c, h.toPart)).at(-1),
    };
  };

  /** Teammates in this project, and in words where each is. */
  const folks = presence.flatMap((p) => {
    if (p.userId === me || p.projectId !== project.id || p.part === null || !level) return [];
    const at = p.part === level.part.id ? 'here' : `at ${placeName(p.part)}`;
    const how = p.look === 'code' ? ', looking at the code' : p.paneId && p.part === level.part.id ? ', at its terminal' : '';
    return [{ userId: p.userId, name: p.name, color: p.color, part: p.part, says: `${p.name} is ${at}${how}` }];
  });
  /** Whoever isn't in one of the parts around: at this place, or on the way back to the Origin. */
  const onTrail = new Map<string, Folk[]>();
  for (const f of folks) {
    if (level?.children.some((c) => partHolds(c, f.part))) continue;
    const stop = !level || f.part === level.part.id || partHolds(level.part, f.part) ? (level?.part.id ?? '') : ([...level.trail].reverse().find((t) => t.id === '' || f.part === t.id || f.part.startsWith(`${t.id}/`) || f.part.startsWith(`${t.id}#`))?.id ?? '');
    onTrail.set(stop, [...(onTrail.get(stop) ?? []), f]);
  }

  // ---------------------------------------------------------------- the tour and the story, as what to light

  const labelOf = (id: string) => (id === '' ? 'Origin' : id === 'outside' ? 'outside the project' : (level && standsFor(level, id)?.id === id ? standsFor(level, id)!.label : partName(id, '')));
  const stops = useMemo(() => {
    if (!level) return [];
    const awake = children.flatMap((c) => {
      const within = panes.filter((p) => partHolds(c, p.part) && p.status === 'running');
      const states = within.map((p) => stateOf(p, screens[p.id], notices[p.id]));
      const s = states.includes('asking') ? 'asking' : states.find((x) => x !== 'asleep');
      return s ? [{ part: c.id, state: s as Exclude<typeof s, 'asleep'> }] : [];
    });
    const roots = processes.subtrees.filter((s) => s.parent === null && s.state !== 'done' && s.state !== 'cancelled' && s.state !== 'failed');
    const onMap = (p: string) => (p === '' ? '' : (standsFor(level, p)?.id ?? p));
    return tourOf({
      project: level.part.id === '' ? project.name : level.part.label,
      says: about?.here.words ? cut(about.here.words, 220) : null,
      parts: children.map((c) => ({ id: c.id, label: c.label, words: about?.children.find((a) => a.part === c.id)?.words ?? null, inside: c.inside.filter((n) => n !== 'imports').slice(0, 8) })),
      rel, tiers: rows, awake,
      processes: roots.map((r) => {
        const c = cast(r, processes);
        return { number: r.number, goal: r.goal, in: [...new Set(c.in.map(onMap))], out: [...new Set(c.out.map((o) => onMap(o.part)))] };
      }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, children, rel, rows, about, processes, panes, screens, project.name]);
  stopsRef.current = stops.length;
  const roots = processes.subtrees.filter((s) => s.parent === null);
  const story = telling ? roots.find((s) => s.id === telling.id) : undefined;
  const lines = useMemo(() => (story ? tell(story, processes) : []), [story, processes]);
  linesRef.current = lines.length;
  // A story tells itself, a line every few seconds, until paused or told to the end.
  useEffect(() => {
    if (!telling?.playing) return;
    if (telling.at >= lines.length - 1) return setTelling({ ...telling, playing: false });
    const t = setTimeout(() => setTelling((x) => x && { ...x, at: x.at + 1 }), 2600);
    return () => clearTimeout(t);
  }, [telling, lines.length]);
  if (touring !== null && touring >= stops.length && stops.length) setTouring(stops.length - 1);

  /** What is lit on the map now: gold for what it is about, blue for what it names, the rest dimmed. */
  const light = useMemo(() => {
    if (!level) return null;
    const onMap = (p: string) => (p === 'outside' ? 'outside' : (standsFor(level, p)?.id ?? null));
    if (touring !== null && stops[touring]) {
      const s = stops[touring]!;
      return { spot: new Set(s.spot), lit: new Set(s.lit), out: new Map<string, string>(), edges: new Set(s.edges.map(([a, b]) => `${a}\n${b}`)), flow: null as null | { from: string; to: string; kind: string }, tags: new Map<string, string>() };
    }
    if (story && telling) {
      const line = lines[telling.at];
      // What is lit is the process this line belongs to: inside a smaller one, only its panes, and those it left out.
      const c = cast(processes.subtrees.find((x) => x.id === line?.subtree) ?? story, processes);
      const lit = new Set(c.in.flatMap((p) => onMap(p) ?? []));
      const out = new Map<string, string>();
      for (const o of c.out) {
        const id = onMap(o.part);
        if (id && !lit.has(id)) out.set(id, o.why);
      }
      const spot = new Set([line?.from, line?.to].flatMap((p) => (p == null ? [] : (onMap(p) ?? []))));
      const flow = line && line.to !== null && line.kind !== 'open' && line.kind !== 'now' ? { from: onMap(line.from) ?? '', to: line.to === 'outside' || line.kind === 'fetch' ? 'outside' : (onMap(line.to) ?? ''), kind: line.kind } : null;
      // Which process each pane on the map is in: "1", or "1 › 2" inside a smaller one.
      const tags = new Map<string, string>();
      const chain = (st: typeof story): string => {
        const up = processes.subtrees.find((x) => x.id === st.parent);
        return up ? `${chain(up)} › ${st.number}` : `${st.number}`;
      };
      for (const st of processes.subtrees) {
        if (st.id !== story.id && !lines.some((l) => l.subtree === st.id)) continue;
        for (const m of st.members) {
          const id = m.state === 'left-out' ? null : onMap(m.part);
          if (id && (!tags.has(id) || chain(st).length > tags.get(id)!.length)) tags.set(id, chain(st));
        }
      }
      return { spot, lit, out, edges: new Set<string>(), flow, tags };
    }
    return null;
  }, [level, touring, stops, story, telling, lines, processes]);

  /** The box of a part on the map (the panel for the part you are at, the bar for the world outside). */
  const placeOf = useCallback((id: string): Rect | undefined => {
    if (!plan) return undefined;
    if (id === 'outside') return plan.outside;
    if (id === level?.part.id || id === '') return plan.center;
    const i = children.findIndex((c) => c.id === id);
    return i < 0 ? undefined : plan.slots[i];
  }, [plan, children, level?.part.id]);

  // A line of the story that passes something on: it flies from one pane to the other, carrying what was said.
  const toldAt = useRef<string | null>(null);
  useEffect(() => {
    const line = telling && lines[telling.at];
    const f = light?.flow;
    if (!line || !f || !flights.current || toldAt.current === line.id) return;
    toldAt.current = line.id;
    const a = placeOf(line.kind === 'fetch' ? 'outside' : f.from);
    const b = placeOf(line.kind === 'fetch' ? f.from : f.to);
    if (a && b && a !== b) void fly(flights.current, route(a, b), line.quote ?? '');
  }, [telling, lines, light, placeOf]);

  if (!level) {
    return (
      <div className="center muted" role="status">
        {error ? <p className="error">{error}</p> : <><span className="spinner" aria-hidden="true" />{indexing ? 'Reading the code. A large project takes a minute the first time.' : 'Opening the project…'}</>}
      </div>
    );
  }

  const here = [...within(level.part, strands), ...reaching(level.part, strands)];
  // Pointing at a part lights what it connects (when nothing is being told).
  const pointed = !light && hover ? hover : null;
  const state = stateOf(session, session && screens[session.id], session && notices[session.id]);
  const hereName = level.part.kind === 'origin' ? 'Origin' : level.part.label;
  const style = (r: Rect | undefined): React.CSSProperties => (r ? { left: r.x, top: r.y, width: r.w, height: r.h } : {});
  const label = (id: string) => children.find((c) => c.id === id)?.label ?? id;
  const tiesOf = (id: string) => ({ uses: rel.filter((r) => r.from === id).map((r) => label(r.to)), usedBy: rel.filter((r) => r.to === id).map((r) => label(r.from)) });
  const lastRow = Math.max(-1, ...(plan?.rowOf ?? []));
  const rowTop = (i: number) => Math.min(...children.flatMap((_, j) => (plan?.rowOf[j] === i ? [plan.slots[j]!.y] : [])));
  const edgeClass = (a: string, b: string, weak: boolean) => {
    if (light) return light.edges.has(`${a}\n${b}`) ? 'hot' : light.flow ? 'dim' : (light.lit.has(a) || light.spot.has(a)) && (light.lit.has(b) || light.spot.has(b)) ? 'lit' : 'dim';
    if (pointed) return a === pointed || b === pointed ? 'hot' : 'dim';
    return weak ? 'weak' : '';
  };
  const cardClass = (id: string) => {
    if (light) return light.spot.has(id) ? 'spot' : light.lit.has(id) ? 'lit' : light.out.has(id) ? 'left-out' : 'dim';
    if (pointed) return id === pointed ? 'spot' : rel.some((r) => (r.from === pointed && r.to === id) || (r.to === pointed && r.from === id)) ? 'lit' : 'dim';
    return '';
  };
  const showRel = plan && children.length > 0;
  const going = roots.filter((s) => s.state !== 'done' && s.state !== 'cancelled' && s.state !== 'failed');

  return (
    <div className="universe">
      <div className="universe-bar">
        <Trail level={level} siblings={siblings} asking={asking.filter((p) => p.id !== session?.id).length} onGo={go} onNextAsking={nextAsking} people={onTrail} />
        {level.children.length > 0 && (
          <button className="btn ghost small" onClick={() => (setTelling(null), setTouring(0))} aria-pressed={touring !== null} title="CIC shows you around this place (T)">
            <Icon name="home" size={14} /> <span className="word">Tour</span>
          </button>
        )}
        <button className="btn ghost small" onClick={() => setLog(true)} aria-label={pending.length ? `Handoffs, ${pending.length} on their way` : 'Handoffs'}>
          <Icon name="handoff" size={14} /> <span className="word">Handoffs</span>{pending.length > 0 && <span className="n">{pending.length}</span>}
        </button>
        <button className="btn ghost small" onClick={onList} aria-label="List" title="Search and read the code as a list"><Icon name="list" size={14} /> <span className="word">List</span></button>
      </div>
      {/* Asked when it matters: once there is a handoff that could have been shown moving. Settings has the switch too. */}
      {motion.systemCalm && motion.choice === null && handoffs.length > 0 && (
        <div className="notice still" role="status">
          <span className="grow">Animations are off on this computer, so handoffs aren&apos;t shown moving.</span>
          <button className="btn small" onClick={() => setMotion('on')}>Show them in CIC</button>
          <button className="btn ghost small" onClick={() => setMotion('off')}>Keep them off</button>
        </div>
      )}
      <div className={`constellation ${plan ? '' : 'stacked'} ${light || pointed ? 'focusing' : ''}`} ref={stage} data-full={full ? '' : undefined}>
        {/* Terminals on their way out, behind the ones arriving */}
        <div className="ghosts" ref={ghosts} aria-hidden="true" />
        {showRel && (
          <div className="map-chrome" style={style(plan.map)}>
            <div className="map-head">
              <h2 className="map-title">How {level.part.id === '' ? project.name : level.part.label} fits together</h2>
              {light?.flow?.to === 'outside' || (story && lines.some((l) => l.kind === 'fetch')) ? null : going.length > 0 && (
                <ul className="processes" aria-label="Processes under way">
                  {going.slice(0, 3).map((s) => (
                    <li key={s.id}>
                      <button className={`process ${telling?.id === s.id ? 'on' : ''}`} onClick={() => (setTouring(null), setTelling({ id: s.id, at: 0, playing: true }))} title={`${s.goal}: ${headline(s, processes)}. Tell it as a story.`}>
                        <span className="num">{s.number}</span><span className="clip">{s.goal}</span><span className="meta">{headline(s, processes)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            {lastRow > 0 && <p className="row-cap" style={{ top: rowTop(0) - plan.map.y - 22 }}>Uses what is below</p>}
            {lastRow > 0 && <p className="row-cap" style={{ top: rowTop(lastRow) - plan.map.y - 22 }}>What the rest relies on</p>}
            {rows.aside.length > 0 && <p className="row-cap aside-cap" style={{ top: (plan.slots[children.findIndex((c) => c.id === rows.aside[0])]?.y ?? 0) - plan.map.y - 22, right: 0 }}>On their own</p>}
            <p className="map-legend" aria-hidden="true">
              <span><svg width="34" height="10"><path d="M2 5H28" className="lg-line" /><path d="M26 1.5 31 5 26 8.5" className="lg-head" /></svg>uses (thicker: more of it)</span>
              <span><i className="lg-gold" />needs you, chosen, or being told</span>
              <span><i className="lg-out" />left out of a process</span>
            </p>
          </div>
        )}
        {showRel && (
          <svg className="cables relations" aria-hidden="true">
            <defs>
              {['n', 'lit', 'hot', 'dim'].map((k) => <marker key={k} id={`head-${k}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 8 5 1 9" className={`head ${k}`} /></marker>)}
            </defs>
            {rel.map((r) => {
              const a = placeOf(r.from);
              const b = placeOf(r.to);
              if (!a || !b) return null;
              const k = edgeClass(r.from, r.to, r.weak);
              // Only the strongest at rest, or a large project is a tangle; all of a part's when it is pointed at or told of.
              if (!atRest.has(r) && !(r.weak && rel.length <= 16) && (k === '' || k === 'weak' || k === 'dim')) return null;
              return <path key={`${r.from}>${r.to}`} d={arrow(a, b)} className={`rel ${k}`} markerEnd={`url(#head-${k === 'hot' ? 'hot' : k === 'lit' ? 'lit' : k === 'dim' ? 'dim' : 'n'})`} style={{ strokeWidth: r.weak ? 1 : Math.min(3.5, 1 + Math.log10(r.weight)) }} />;
            })}
          </svg>
        )}
        {story && lines.some((l) => l.kind === 'fetch') && plan && (
          <div className={`outside-box ${light?.flow?.to === 'outside' ? 'spot' : ''}`} style={style(plan.outside)}>Outside the project</div>
        )}
        {touring !== null && stops[touring] ? (
          <div className="narr-slot" style={style(plan?.center)}>
            <Tour stops={stops} at={touring} onAt={setTouring} onEnd={endTour} name={labelOf} />
          </div>
        ) : story && telling ? (
          <div className="narr-slot" style={style(plan?.center)}>
            <Story root={story} tree={treeOf(story, processes)} lines={lines} at={Math.min(telling.at, lines.length - 1)} playing={telling.playing} onAt={(i) => setTelling({ ...telling, at: i, playing: false })} onPlay={(p) => setTelling({ ...telling, at: p && telling.at >= lines.length - 1 ? 0 : telling.at, playing: p })} onClose={() => setTelling(null)} onTalk={() => { setTelling(null); if (story.rootPart !== level.part.id) go(story.rootPart); }} name={labelOf} />
          </div>
        ) : (
        <section key={`c:${level.part.id}`} className="node center-node" data-part={level.part.id} data-center="" data-home="" tabIndex={-1} style={style(plan?.center)} aria-label={`${hereName}, ${STATE_WORD[state]}, the terminal you are at`} aria-describedby="surroundings">
          <Guard what="This terminal">
            <Center
              project={project}
              level={level}
              sessions={sessions}
              session={session}
              state={state}
              screen={session && screens[session.id]}
              arriving={pending.filter((h) => h.toPart === level.part.id && (h.state !== 'sending' || h.reason === 'typing'))}
              full={full}
              onFull={setFull}
              onHandOff={() => setHanding({ from: level.part.id, to: null })}
              onGrab={(e) => grab(level.part.id, e)}
              thread={<Thread project={project} level={level} strands={here} about={about} onLight={() => undefined} />}
              open={here.find(isOpen)}
            />
          </Guard>
        </section>
        )}
        {level.children.length > 0 && <h2 className="sr-only">Inside {hereName}</h2>}
        <p className="sr-only" id="surroundings">{surroundings(level, siblings)}</p>
        {children.map((c, i) => {
          const f = facts(c);
          const changedIt = c.snippet ? strands.filter((s) => isOpen(s) && s.pane && edited[c.snippet!.id]?.includes(s.pane.id)) : [];
          // Another part's work that changed code here says whose it is and what for, but waits for nobody here.
          const others = [...new Set([...changedIt, ...reaching(c, strands)])];
          const tip = tipOf(within(c, strands), visit, now) ?? (others[0] ? { strand: others[0], more: others.length - 1, by: partName(others[0].parts[0]!, '') } : null);
          const a = about?.children.find((x) => x.part === c.id);
          const latest = tip?.strand ?? (a?.commits[0] && { at: a.commits[0].at, parts: [c.id] });
          const lit = cardClass(c.id);
          const why = light?.out.get(c.id);
          return (
            <article
              key={c.id}
              className={`node around ${f.state} ${lit} ${plan && plan.rowOf[i] === -1 ? 'aside' : ''}`}
              data-part={c.id}
              style={style(plan?.slots[i])}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(c.id)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(c.id)}
              onBlur={() => setHover(null)}
            >
              <PartCard part={c} {...f} links={linkedTo(level, c.id)} onOpen={() => go(c.id)} onGrab={(e) => grab(c.id, e)} ties={tiesOf(c.id)} about={a} used={c.snippet ? about?.usedIn[c.snippet.id] : undefined} tip={tip} news={Boolean(latest && isNews(visit, latest.parts[0]!, latest.at))} now={now} />
              {why && <p className="out-why"><b>Left out:</b> {why}</p>}
              {light?.tags.get(c.id) && <span className="ptag" title="The process it is in">{light.tags.get(c.id)}</span>}
            </article>
          );
        })}
        {pointed && plan && (() => {
          const i = children.findIndex((c) => c.id === pointed);
          const r = plan.slots[i];
          const c = children[i];
          if (!r || !c || !r.w) return null;
          const right = r.x + r.w + 16 + 300 <= plan.map.x + plan.map.w + 8;
          const how = (w: number) => (w >= 100 ? 'a lot' : w >= 10 ? 'some' : 'a little');
          const a = about?.children.find((x) => x.part === c.id);
          const uses = rel.filter((x) => x.from === c.id);
          const by = rel.filter((x) => x.to === c.id);
          return (
            <aside className="relcard" aria-hidden="true" style={{ left: right ? r.x + r.w + 16 : r.x - 16 - 300, top: Math.max(plan.map.y, Math.min(r.y, plan.map.y + plan.map.h - 300)) }}>
              <h3>{c.label} <span className="meta">{c.path || c.label}</span></h3>
              <p>{a?.words ?? `It does not say what it is for. ${sizeOf(c)}.`}</p>
              <dl>
                {uses.length > 0 && <div><dt>Uses</dt><dd>{uses.map((x) => <span key={x.to}><b className="pname">{label(x.to)}</b> {how(x.weight)}</span>)}</dd></div>}
                {by.length > 0 && <div><dt>Used by</dt><dd>{by.map((x) => <span key={x.from}><b className="pname">{label(x.from)}</b> {how(x.weight)}</span>)}</dd></div>}
                {c.inside.length > 0 && <div><dt>Inside</dt><dd className="mono">{c.inside.filter((n) => n !== 'imports').slice(0, 6).join('  ')}</dd></div>}
              </dl>
              <p className="meta">{sizeOf(c)}. Open it to talk to its agent.</p>
            </aside>
          );
        })()}
        {showRel && light?.flow && (
          <svg className="cables relations flowing" aria-hidden="true">
            {light?.flow && placeOf(light.flow.from) && placeOf(light.flow.to) && light.flow.from !== light.flow.to && (
              <path className={`flow ${light.flow.kind}`} d={route(placeOf(light.flow.kind === 'fetch' ? 'outside' : light.flow.from)!, placeOf(light.flow.kind === 'fetch' ? light.flow.from : light.flow.to)!)} />
            )}
          </svg>
        )}
        <div className="flights" ref={flights} aria-hidden="true" />
      </div>
      {handing && <HandoffDialog key={`${handing.from}>${handing.to}`} level={level} from={handing.from} to={handing.to} onClose={() => setHanding(null)} />}
      {log && <HandoffLog open={pending.at(-1)?.id ?? null} onGo={(p) => { setLog(false); go(p); }} onClose={() => setLog(false)} />}
    </div>
  );
}
