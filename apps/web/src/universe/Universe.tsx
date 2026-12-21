import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Handoff, Part, PartLevel, Project } from '@cic/protocol';
import { cut, isOpen, partFile, partHolds, type Relevant } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { useTeam } from '../team/store';
import { focusOn } from '../lib/focus';
import { shortcut } from '../lib/keys';
import { setMotion, settle, useMotion } from '../lib/motion';
import { Guard } from '../ui/Guard';
import { Icon } from '../ui/Icon';
import { Center } from './Center';
import { HandoffDialog, HandoffLog, partName } from './HandoffDialog';
import { PartCard, sizeOf, type Folk } from './PartCard';
import { useProofs, useWork } from './picture';
import { reaching, tipOf, useAbout, useEdited, useStrands, within } from './strands';
import { isNews, useVisit, watchVisit } from '../lib/away';
import { useNow } from '../lib/clock';
import { Thread } from './Thread';
import { Trail } from './Trail';
import { fly, receive, survey, travel, type Seen } from './flight';
import { PENDING, STATE_WORD, linkedTo, loadLevel, mainSession, sessionsHere, standsFor, stateOf, surroundings, useLevel, useNeedsYou } from './level';
import { arrange, cable, neighbour, route, type Direction, type Rect } from './layout';
import { arrow, mapPlan, plain, quiet, relations, tidy, tiers, type MapPlan } from './architecture';
import { tourOf } from './tour';
import { cast, headline, marks, tell, treeOf } from './story';
import { useProcesses } from './subtrees';
import { Story, Tour } from './Narrator';
import { About } from './About';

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
  const atRest = useMemo(() => quiet(rel, 2), [rel]);
  // Inside a part, a small outline of where it sits among the parts beside it.
  const outline = useMemo(() => {
    if (!above || !level || level.part.id === '') return null;
    const r = relations(above);
    const t = tiers(above.children, r);
    return t.rows.map((row) => row.flatMap((id) => above.children.find((c) => c.id === id) ?? [])).filter((row) => row.length);
  }, [above, level]);
  const outlineHere = above && level ? above.children.find((c) => partHolds(c, level.part.id))?.id : undefined;
  // What the part you are at connects to, among the parts beside it (the level above).
  const beside = useMemo(() => {
    if (!above || !level || level.part.id === '') return null;
    const r = relations(above);
    const t = tidy(r, tiers(above.children, r));
    const name = (id: string) => above.children.find((c) => c.id === id)?.label ?? id;
    const me = level.trail.length ? above.children.find((c) => partHolds(c, level.part.id))?.id : undefined;
    return me ? { uses: t.filter((x) => x.from === me).map((x) => name(x.to)), usedBy: t.filter((x) => x.to === me).map((x) => name(x.from)) } : null;
  }, [above, level]);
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
    setFirstVisit(false);
    try {
      localStorage.setItem(TOURED_KEY(project.id), '1');
    } catch {
      /* private mode: the tour comes again next time */
    }
  }, [project.id]);
  // The first visit asks whether to be shown around; it never takes over.
  const [firstVisit, setFirstVisit] = useState(() => {
    try {
      return localStorage.getItem(TOURED_KEY(project.id)) !== '1';
    } catch {
      return false;
    }
  });
  const noTour = useCallback(() => {
    setFirstVisit(false);
    try {
      localStorage.setItem(TOURED_KEY(project.id), '1');
    } catch {
      /* private mode */
    }
  }, [project.id]);
  // The panel on the right: what this place is, a process told, or the terminal. Chosen again at each place.
  const [tab, setTab] = useState<'about' | 'process' | 'terminal' | null>(null);
  useEffect(() => setTab(null), [level?.part.id]);
  // A goal narrows the map to the parts that matter for it (the ranking agents get from cic_relevant).
  const [goal, setGoal] = useState<{ text: string; parts: Relevant[] | null; error: string | null } | null>(null);
  const [goalText, setGoalText] = useState('');
  useEffect(() => setGoal(null), [level?.part.id]);
  const askGoal = useCallback((text: string) => {
    const t = text.trim();
    if (!t) return setGoal(null);
    setTelling(null);
    setGoal({ text: t, parts: null, error: null });
    connection.request('subtrees.relevant', { projectId: project.id, goal: t, limit: 10 }).then(
      (r) => setGoal((g) => (g?.text === t ? { ...g, parts: r.parts } : g)),
      (e: unknown) => setGoal((g) => (g?.text === t ? { ...g, error: message(e) } : g)),
    );
  }, [project.id]);
  // Parts tied to nothing are a count until asked for; parts left out of what is shown fade into one.
  const [asideOpen, setAsideOpen] = useState(false);
  const [reveal, setReveal] = useState(false);
  useEffect(() => setReveal(false), [goal?.text, telling?.id]);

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
  const keyState = useRef({ up, asking, nextAsking, level, siblings, go, trusted: project.trusted, touring, telling, stops: 0, lines: 0, endTour, goal });
  keyState.current = { up, asking, nextAsking, level, siblings, go, trusted: project.trusted, touring, telling, stops: stopsRef.current, lines: linesRef.current, endTour, goal };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A view still on its way in counts as there: the key acts on what it will see.
      if (!typing(e.target)) settle();
      const { up, asking, nextAsking, level, siblings, go, trusted, touring, telling, stops, lines, endTour, goal } = keyState.current;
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
      if (goal && pressed === 'Escape') {
        e.preventDefault();
        setGoal(null);
        return;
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
      else if (key === 't' && level && level.children.length) (setTelling(null), setGoal(null), setTouring(0));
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

  // ---------------------------------------------------------------- what to light: the tour, a process, a goal

  const labelOf = (id: string) => (id === '' ? 'Origin' : id === 'outside' ? 'outside the project' : (level && standsFor(level, id)?.id === id ? standsFor(level, id)!.label : partName(id, '')));
  const awake = useMemo(() => children.flatMap((c) => {
    const within = panes.filter((p) => partHolds(c, p.part) && p.status === 'running');
    const states = within.map((p) => stateOf(p, screens[p.id], notices[p.id]));
    const s = states.includes('asking') ? 'asking' : states.find((x) => x !== 'asleep');
    return s ? [{ part: c.id, state: s as Exclude<typeof s, 'asleep'> }] : [];
  }), [children, panes, screens, notices]);
  // Agents working or asking right now, the Origin included: the top line says so even when no process is open.
  const atWork = useMemo(() => panes.filter((p) => p.status === 'running' && ['working', 'asking'].includes(stateOf(p, screens[p.id], notices[p.id]))).length, [panes, screens, notices]);
  const open = (s: { state: string }) => s.state !== 'done' && s.state !== 'cancelled' && s.state !== 'failed';
  // Every open process, each under the one it was opened in: a nested one whose parent ended stands on its own.
  const going = useMemo(() => {
    const live = processes.subtrees.filter(open);
    const ids = new Set(live.map((s) => s.id));
    const under = (id: string | null): typeof live => live.filter((s) => (id === null ? s.parent === null || !ids.has(s.parent) : s.parent === id)).flatMap((s) => [s, ...under(s.id)]);
    return under(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [processes]);
  const tops = going.filter((s) => !going.some((x) => x.id === s.parent));
  const stops = useMemo(() => {
    if (!level) return [];
    const onMap = (p: string) => (p === '' ? '' : (standsFor(level, p)?.id ?? p));
    return tourOf({
      project: level.part.id === '' ? project.name : level.part.label,
      says: about?.here.words ? cut(about.here.words, 220) : null,
      parts: children.map((c) => ({ id: c.id, label: c.label, words: about?.children.find((a) => a.part === c.id)?.words ?? null, inside: c.inside.filter((n) => n !== 'imports').slice(0, 8) })),
      rel, tiers: rows, awake: awake.filter((a) => a.state === 'asking' || a.state === 'working'),
      processes: tops.map((r) => {
        const c = cast(r, processes);
        return { number: r.number, goal: r.goal, in: [...new Set(c.in.map(onMap))], out: [...new Set(c.out.map((o) => onMap(o.part)))] };
      }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [level, children, rel, rows, about, processes, awake, project.name]);
  stopsRef.current = stops.length;
  const story = telling ? processes.subtrees.find((s) => s.id === telling.id) : undefined;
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
  const at = telling ? Math.min(telling.at, Math.max(0, lines.length - 1)) : 0;

  type Light = { spot: Set<string>; lit: Set<string>; out: Map<string, string>; edges: Set<string>; notes: Map<string, { label: string; text: string; tone?: string }>; flows: { n: number; from: string; to: string; now: boolean; kind: string }[] };
  /** What is lit on the map now: gold for the one thing it is about, blue for what it names, the rest faded to a count. */
  const light = useMemo<Light | null>(() => {
    if (!level) return null;
    const onMap = (p: string) => (p === 'outside' ? 'outside' : p === '' ? '' : (standsFor(level, p)?.id ?? null));
    if (touring !== null && stops[touring]) {
      const s = stops[touring]!;
      return { spot: new Set(s.spot), lit: new Set(s.lit), out: new Map(), edges: new Set(s.edges.map(([a, b]) => `${a}\n${b}`)), notes: new Map(), flows: [] };
    }
    if (story && telling) {
      const line = lines[at];
      // Lit from every process of the family a card's part is in; left out only when the part itself is, and in none.
      const m = marks(story, processes, line?.subtree ?? null, (p) => onMap(p));
      const lit = m.lit;
      const out = m.out;
      const notes = m.notes;
      const isFlow = (l: (typeof lines)[number]) => l.n !== null && l.to !== null;
      // One numbering per story; the map keeps only the last three passed, so it stays readable.
      const flows = lines.slice(0, at + 1).filter(isFlow).slice(-3).map((l) => ({ n: l.n!, from: onMap(l.kind === 'fetch' ? 'outside' : l.from) ?? '', to: onMap(l.kind === 'fetch' ? l.from : l.to!) ?? '', now: l === line, kind: l.kind }));
      const spot = new Set(line && isFlow(line) ? [line.from, line.to!].flatMap((p) => onMap(p) ?? []) : line?.kind === 'open' ? [onMap(line.from) ?? ''] : []);
      return { spot, lit, out, edges: new Set(), notes, flows };
    }
    if (goal?.parts) {
      const notes = new Map<string, { label: string; text: string; tone?: string }>();
      for (const r of goal.parts) {
        const id = onMap(r.part);
        if (id && id !== '' && !notes.has(id)) notes.set(id, { label: 'why', text: r.why, tone: 'in' });
      }
      return { spot: new Set(), lit: new Set(notes.keys()), out: new Map(), edges: new Set(), notes, flows: [] };
    }
    return null;
  }, [level, touring, stops, story, telling, lines, at, processes, goal]);

  /** The box of a part on the map (the panel for the part you are at, the box for the world outside). */
  const placeOf = useCallback((id: string): Rect | undefined => {
    if (!plan) return undefined;
    if (id === 'outside') return plan.outside;
    if (id === level?.part.id || id === '') return plan.center;
    const i = children.findIndex((c) => c.id === id);
    return i < 0 ? undefined : plan.slots[i];
  }, [plan, children, level?.part.id]);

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
  const focused = light !== null && !reveal;
  const edgeClass = (a: string, b: string, weak: boolean) => {
    if (light && touring !== null) return light.edges.has(`${a}\n${b}`) ? 'hot' : (light.lit.has(a) || light.spot.has(a)) && (light.lit.has(b) || light.spot.has(b)) ? 'lit' : 'dim';
    if (light) return 'dim';
    if (pointed) return a === pointed || b === pointed ? 'hot' : 'dim';
    return weak ? 'weak' : '';
  };
  const cardClass = (id: string) => {
    if (light) return light.spot.has(id) ? 'spot' : light.lit.has(id) ? 'lit' : light.out.has(id) ? 'left-out' : focused ? 'dim faded' : 'dim';
    if (pointed) return id === pointed ? 'spot' : rel.some((r) => (r.from === pointed && r.to === id) || (r.to === pointed && r.from === id)) ? 'lit' : 'dim';
    return '';
  };
  const notInvolved = light && touring === null ? children.filter((c) => !light.spot.has(c.id) && !light.lit.has(c.id) && !light.out.has(c.id) && plan?.rowOf[children.indexOf(c)] !== -1).length : 0;
  const showRel = plan && children.length > 0;
  const how = (w: number) => (w >= 100 ? 'a lot' : w >= 10 ? 'some' : 'a little');
  /** Pointing at a part: each neighbour says in a line why it is lit. */
  const pointedNote = (id: string) => {
    if (!pointed || id === pointed) return null;
    const to = rel.find((r) => r.from === id && r.to === pointed);
    const from = rel.find((r) => r.from === pointed && r.to === id);
    if (!to && !from) return null;
    return to ? { label: `uses ${label(pointed)}`, text: `${how(to.weight)} (${to.weight} links)`, tone: 'in' } : { label: `${label(pointed)} uses it`, text: `${how(from!.weight)} (${from!.weight} links)`, tone: 'in' };
  };
  const asideIds = new Set(rows.aside);
  const asideShown = asideOpen || (light !== null && rows.aside.some((id) => light.spot.has(id) || light.lit.has(id) || light.out.has(id)));
  // The terminal comes first only when there is something to see in it: an agent at work, or asking; a snippet opens on its code.
  const busy = session?.status === 'running' && (state === 'working' || state === 'asking');
  const panel = touring !== null && stops[touring] ? 'tour' : (tab ?? (story ? 'process' : busy || level.part.kind === 'snippet' ? 'terminal' : 'about'));

  // The one sentence a newcomer reads first: how many parts, which connects to most, what runs, who needs you.
  const main = rows.rows.flat();
  const degree = (id: string) => new Set(rel.filter((r) => r.from === id || r.to === id).map((r) => (r.from === id ? r.to : r.from))).size;
  // Folders and groups make the parts of a project; files are not called its parts.
  const hub = [...main].filter((id) => children.find((c) => c.id === id)?.kind === 'folder').sort((a, b) => degree(b) - degree(a))[0];
  const needs = awake.filter((a) => a.state === 'asking').map((a) => label(a.part));
  const name = level.part.id === '' ? project.name : level.part.label;

  return (
    <div className="universe">
      <div className="universe-bar">
        <Trail level={level} siblings={siblings} asking={asking.filter((p) => p.id !== session?.id).length} onGo={go} onNextAsking={nextAsking} people={onTrail} />
        {going.length > 0 && (
          <ul className="processes" aria-label="Processes under way">
            {going.slice(0, 4).map((s) => (
              <li key={s.id} className={going.some((x) => x.id === s.parent) ? 'nested' : undefined}>
                <button className={`process ${telling?.id === s.id ? 'on' : ''}`} aria-pressed={telling?.id === s.id} onClick={() => (telling?.id === s.id ? (setTelling(null), setTab(null)) : (setTouring(null), setGoal(null), setTab('process'), setTelling({ id: s.id, at: 0, playing: false })))} title={`${s.goal}: ${headline(s, processes)}`}>
                  <span className="num">{s.number}</span>{going.some((x) => x.id === s.parent) && <span className="meta">inside {going.find((x) => x.id === s.parent)!.number}</span>}<span className="clip">{s.goal}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
        {level.children.length > 0 && (
          <form className="goal" role="search" onSubmit={(e) => { e.preventDefault(); askGoal(goalText); }}>
            <Icon name="search" size={14} />
            <input value={goalText} onChange={(e) => setGoalText(e.target.value)} placeholder="A goal…" aria-label="A goal: show only the parts that matter for it" onKeyDown={(e) => { if (e.key === 'Escape') { setGoal(null); setGoalText(''); } }} />
          </form>
        )}
        {level.children.length > 0 && (
          <button className="btn ghost small" onClick={() => (setTelling(null), setGoal(null), setTouring(0))} aria-pressed={touring !== null} title="CIC shows you around this place (T)">
            <Icon name="home" size={14} /> <span className="word">Tour</span>
          </button>
        )}
        <button className="btn ghost small" onClick={() => setLog(true)} aria-label={pending.length ? `Handoffs, ${pending.length} on their way` : 'Handoffs'}>
          <Icon name="handoff" size={14} /> <span className="word">Handoffs</span>{pending.length > 0 && <span className="n">{pending.length}</span>}
        </button>
        <button className="btn ghost small" onClick={onList} aria-label="List" title="Search and read the code as a list"><Icon name="list" size={14} /> <span className="word">List</span></button>
      </div>
      <p className="topline">
        {goal ? (
          <>Showing what matters for “{goal.text}”: {goal.error ? <span className="bad">{goal.error}</span> : goal.parts === null ? 'ranking the parts…' : `${goal.parts.length} ${goal.parts.length === 1 ? 'part' : 'parts'}, each with why.`} <button className="link" onClick={() => (setGoal(null), setGoalText(''))}>Show everything (Esc)</button></>
        ) : (
          <>
            <b>{name}</b> holds {inWords(children)}{hub && main.length > 2 && degree(hub) > 0 ? <>; <b>{label(hub)}</b> is tied to the most ({degree(hub)} others)</> : null}.{' '}
            {going.length ? `${going.length === 1 ? 'One process is' : `${going.length} processes are`} running${going.length === 1 ? `: “${going[0]!.goal}”` : going.length > tops.length ? `, ${going.length - tops.length} inside another` : ''}.` : atWork ? `${atWork === 1 ? 'One agent is' : `${atWork} agents are`} at work.` : 'Nothing is running.'}{' '}
            {needs.length > 0 && <span className="needs">{needs.join(', ')} {needs.length === 1 ? 'needs' : 'need'} you.</span>}
          </>
        )}
      </p>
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
              <h2 className="map-title">How {name} fits together</h2>
              {outline && (
                <nav className="whereami" aria-label={`Where ${name} sits in ${above!.part.id === '' ? project.name : above!.part.label}`}>
                  <span className="meta">In {above!.part.id === '' ? project.name : above!.part.label}</span>
                  {outline.map((row, i) => (
                    <span key={i} className="wa-row">
                      {row.map((c) => <button key={c.id} className={c.id === outlineHere ? 'here' : undefined} aria-current={c.id === outlineHere ? 'location' : undefined} onClick={() => go(c.id)} title={c.label}>{c.label}</button>)}
                    </span>
                  ))}
                </nav>
              )}
            </div>
            {lastRow > 0 && <p className="row-cap" style={{ top: rowTop(0) - plan.map.y - 22 }}>Built on top</p>}
            {lastRow > 0 && <p className="row-cap" style={{ top: rowTop(lastRow) - plan.map.y - 22 }}>The base: the rest relies on it</p>}
            {rows.aside.length > 0 && asideShown && <p className="row-cap aside-cap" style={{ top: (plan.slots[children.findIndex((c) => c.id === rows.aside[0])]?.y ?? 0) - plan.map.y - 22, right: 0 }}>On their own</p>}
            <div className="map-counts">
              {rows.aside.length > 0 && !asideShown && <button className="count-chip" onClick={() => setAsideOpen(true)} title={rows.aside.map(label).join(', ')}>+{rows.aside.length} on their own</button>}
              {rows.aside.length > 0 && asideOpen && !light && <button className="count-chip" onClick={() => setAsideOpen(false)}>Fold the {rows.aside.length} on their own</button>}
              {notInvolved > 0 && <button className="count-chip" onClick={() => setReveal(!reveal)} aria-pressed={reveal}>{reveal ? 'Fade the rest' : `+${notInvolved} not involved`}</button>}
            </div>
            <p className="map-legend" aria-hidden="true">
              <span><svg width="34" height="10"><path d="M2 5H28" className="lg-line" /><path d="M26 1.5 31 5 26 8.5" className="lg-head" /></svg>uses (thicker: more of it)</span>
              {story ? <><span><i className="lg-num">2</i>what passed, in order</span><span><i className="lg-out" />left out, with why</span></> : <span><i className="lg-gold" />needs you, or chosen</span>}
            </p>
          </div>
        )}
        {showRel && (
          <svg className="cables relations" aria-hidden="true">
            <defs>
              {['n', 'lit', 'hot', 'dim', 'flow', 'now'].map((k) => <marker key={k} id={`head-${k}`} viewBox="0 0 10 10" refX="7" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M1 1 8 5 1 9" className={`head ${k}`} /></marker>)}
            </defs>
            {rel.map((r) => {
              const a = placeOf(r.from);
              const b = placeOf(r.to);
              if (!a || !b || ((asideIds.has(r.from) || asideIds.has(r.to)) && !asideShown)) return null;
              // Two parts that use each other: one arrow with a head at each end, drawn downwards.
              const back = rel.find((x) => x.from === r.to && x.to === r.from);
              if (back && (a.y > b.y || (a.y === b.y && r.from > r.to))) return null;
              const k = edgeClass(r.from, r.to, r.weak);
              // Only each part's strongest ties at rest, or a large project is a tangle; all of a part's when it is pointed at.
              if (!atRest.has(r) && (k === '' || k === 'weak' || k === 'dim')) return null;
              return <path key={`${r.from}>${r.to}`} d={arrow(a, b)} className={`rel ${k} ${rows.rows.some((row) => row.includes(r.from) && row.includes(r.to)) ? 'ring' : ''}`} markerEnd={`url(#head-${k === 'hot' ? 'hot' : k === 'lit' ? 'lit' : k === 'dim' ? 'dim' : 'n'})`} markerStart={back ? `url(#head-${k === 'hot' ? 'hot' : k === 'lit' ? 'lit' : k === 'dim' ? 'dim' : 'n'})` : undefined} style={{ strokeWidth: r.weak ? 1 : Math.min(3.5, 1 + Math.log10(r.weight)) }} />;
            })}
          </svg>
        )}
        {showRel && light && light.flows.length > 0 && (
          <svg className="cables relations flows" aria-hidden="true">
            {light.flows.map((f, i) => {
              const a = placeOf(f.from);
              const b = placeOf(f.to);
              if (!a || !b || a === b) return null;
              const same = light.flows.slice(0, i).filter((x) => (x.from === f.from && x.to === f.to) || (x.from === f.to && x.to === f.from)).length;
              const p = straight(a, b, same);
              return (
                <g key={i} className={`flow k-${f.kind} ${f.now ? 'now' : ''}`}>
                  <path d={p.d} markerEnd={`url(#head-${f.now ? 'now' : 'flow'})`} />
                  <circle cx={p.mx} cy={p.my} r="9" />
                  <text x={p.mx} y={p.my + 3.5}>{f.n}</text>
                </g>
              );
            })}
          </svg>
        )}
        {story && lines.some((l) => l.kind === 'fetch') && plan && (
          <div className={`outside-box ${light?.flows.some((f) => f.now && (f.from === 'outside' || f.to === 'outside')) ? 'spot' : ''}`} style={style(plan.outside)}>Outside the project</div>
        )}
        <div className="narr-slot" style={style(plan?.center)}>
          {panel !== 'tour' && (
            <div className="panel-tabs segmented" role="tablist" aria-label="The panel">
              <button role="tab" aria-selected={panel === 'about'} onClick={() => setTab('about')}>About</button>
              {story && <button role="tab" aria-selected={panel === 'process'} onClick={() => setTab('process')}>Process {lines[at]?.process ?? story.number}</button>}
              <button role="tab" aria-selected={panel === 'terminal'} onClick={() => setTab('terminal')}>Terminal</button>
            </div>
          )}
          {panel === 'tour' ? (
            <Tour stops={stops} at={touring!} onAt={setTouring} onEnd={endTour} name={labelOf} />
          ) : panel === 'process' && story ? (
            <Story root={story} tree={treeOf(story, processes)} lines={lines} at={at} playing={telling!.playing} onAt={(i) => setTelling({ ...telling!, at: i, playing: false })} onPlay={(p) => setTelling({ ...telling!, at: p && at >= lines.length - 1 ? 0 : at, playing: p })} onClose={() => (setTelling(null), setTab(null))} onTalk={() => { setTelling(null); if (story.rootPart !== level.part.id) go(story.rootPart); else setTab('terminal'); }} name={labelOf} />
          ) : panel === 'about' ? (
            <About project={project} level={level} about={about} beside={beside} rel={rel} tiers={rows} awake={awake} going={going} firstVisit={firstVisit} onTour={() => (setTelling(null), setGoal(null), setTouring(0))} onNoTour={noTour} onGo={go} onProcess={(id) => (setTab('process'), setTelling({ id, at: 0, playing: false }))} onTalk={() => setTab('terminal')} canTalk={project.trusted} />
          ) : (
            <p className="pane-strip">
              <b>{level.part.id === '' ? project.name : level.part.label}</b>
              <span className="clip">{(about?.here.words && plain(about.here.words)) || sizeOf(level.part)}</span>
              {beside && beside.uses.length > 0 && <span className="ties-mini">uses {beside.uses.slice(0, 3).join(', ')}</span>}
              {beside && beside.usedBy.length > 0 && <span className="ties-mini">used by {beside.usedBy.slice(0, 3).join(', ')}</span>}
            </p>
          )}
          {panel === 'terminal' && (
            <section key={`c:${level.part.id}`} className="node center-node" data-part={level.part.id} data-center="" data-home="" tabIndex={-1} aria-label={`${hereName}, ${STATE_WORD[state]}, the terminal you are at`} aria-describedby="surroundings">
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
        </div>
        {level.children.length > 0 && <h2 className="sr-only">Inside {hereName}</h2>}
        <p className="sr-only" id="surroundings">{surroundings(level, siblings)}</p>
        {children.map((c, i) => {
          if (asideIds.has(c.id) && !asideShown) return null;
          const f = facts(c);
          const changedIt = c.snippet ? strands.filter((s) => isOpen(s) && s.pane && edited[c.snippet!.id]?.includes(s.pane.id)) : [];
          const others = [...new Set([...changedIt, ...reaching(c, strands)])];
          const tip = tipOf(within(c, strands), visit, now) ?? (others[0] ? { strand: others[0], more: others.length - 1, by: partName(others[0].parts[0]!, '') } : null);
          const a = about?.children.find((x) => x.part === c.id);
          const latest = tip?.strand ?? (a?.commits[0] && { at: a.commits[0].at, parts: [c.id] });
          const lit = cardClass(c.id);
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
              <PartCard part={c} {...f} note={light?.notes.get(c.id) ?? pointedNote(c.id)} links={linkedTo(level, c.id)} onOpen={() => go(c.id)} onGrab={(e) => grab(c.id, e)} ties={tiesOf(c.id)} about={a} used={c.snippet ? about?.usedIn[c.snippet.id] : undefined} tip={tip} news={Boolean(latest && isNews(visit, latest.parts[0]!, latest.at))} now={now} />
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
            <aside className="relcard" aria-hidden="true" style={{ left: right ? r.x + r.w + 16 : Math.max(plan.map.x, r.x - 16 - 300), top: Math.max(plan.map.y, Math.min(r.y, plan.map.y + plan.map.h - 300)) }}>
              <h3>{c.label} <span className="meta">{c.path || c.label}</span></h3>
              <p>{a?.words ?? `It does not say what it is for. ${sizeOf(c)}.`}</p>
              <dl>
                {uses.length > 0 && <div><dt>Uses</dt><dd>{uses.map((x) => <span key={x.to}><b className="pname">{label(x.to)}</b> {how(x.weight)}</span>)}</dd></div>}
                {by.length > 0 && <div><dt>Used by</dt><dd>{by.map((x) => <span key={x.from}><b className="pname">{label(x.from)}</b> {how(x.weight)}</span>)}</dd></div>}
                {c.inside.length > 0 && <div><dt>Inside</dt><dd className="mono">{c.inside.filter((n) => n !== 'imports').slice(0, 6).join('  ')}</dd></div>}
              </dl>
              <p className="meta">{sizeOf(c)}. Open it to see its parts and talk to its agent.</p>
            </aside>
          );
        })()}
        <div className="flights" ref={flights} aria-hidden="true" />
      </div>
      {handing && <HandoffDialog key={`${handing.from}>${handing.to}`} level={level} from={handing.from} to={handing.to} onClose={() => setHanding(null)} />}
      {log && <HandoffLog open={pending.at(-1)?.id ?? null} onGo={(p) => { setLog(false); go(p); }} onClose={() => setLog(false)} />}
    </div>
  );
}

/** A straight arrow between two boxes, edge to edge; `nth` parallel ones are set apart. Where its number goes. */
function straight(a: Rect, b: Rect, nth: number): { d: string; mx: number; my: number } {
  const ca = { x: a.x + a.w / 2, y: a.y + a.h / 2 };
  const cb = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
  const dx = cb.x - ca.x;
  const dy = cb.y - ca.y;
  const len = Math.hypot(dx, dy) || 1;
  const off = nth * 14;
  const n = { x: (-dy / len) * off, y: (dx / len) * off };
  // Where the line between the middles leaves a box.
  const edge = (r: Rect, sx: number, sy: number) => {
    const t = Math.min(Math.abs(r.w / 2 / (sx || 1e-9)), Math.abs(r.h / 2 / (sy || 1e-9)));
    return t;
  };
  const ta = edge(a, dx, dy);
  const tb = edge(b, -dx, -dy);
  const p = { x: ca.x + dx * ta + n.x, y: ca.y + dy * ta + n.y };
  const q = { x: cb.x - dx * tb + n.x - (dx / len) * 3, y: cb.y - dy * tb + n.y - (dy / len) * 3 };
  return { d: `M${Math.round(p.x)} ${Math.round(p.y)}L${Math.round(q.x)} ${Math.round(q.y)}`, mx: Math.round((p.x + q.x) / 2), my: Math.round((p.y + q.y) / 2) };
}

/** "5 folders and 6 files": what a place holds, in words. A group of files counts its files. */
function inWords(parts: Part[]): string {
  const files = parts.reduce((n, p) => n + (p.kind === 'file' ? 1 : p.kind === 'group' ? p.holds.length : 0), 0);
  const folders = parts.filter((p) => p.kind === 'folder').length;
  const snippets = parts.filter((p) => p.kind === 'snippet').length;
  const say = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return [folders && say(folders, 'folder'), files && say(files, 'file'), snippets && say(snippets, 'piece')].filter(Boolean).join(' and ') || 'nothing yet';
}
