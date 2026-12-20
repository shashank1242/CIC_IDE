import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { Handoff, Part, PartLevel, Project } from '@cic/protocol';
import { isOpen, partFile, partHolds } from '@cic/protocol';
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
import { CodeLegend, CodeMap, CodeThumb, type Lit, type Picked } from './CodeMap';
import { People, PartCard, StateMark, type Folk } from './PartCard';
import { usePicture, useProofs, useWork } from './picture';
import { reaching, tipOf, useAbout, useEdited, useStrands, within } from './strands';
import { isNews, useVisit, watchVisit } from '../lib/away';
import { useNow } from '../lib/clock';
import { Thread } from './Thread';
import { Trail } from './Trail';
import { fly, receive, survey, travel, type Seen } from './flight';
import { PENDING, STATE_WORD, linkedTo, loadLevel, mainSession, sessionsHere, standsFor, stateOf, surroundings, useLevel, useNeedsYou } from './level';
import { arrange, cable, neighbour, route, type Direction, type Rect } from './layout';

const placeName = (id: string) => (id === '' ? 'the Origin' : partName(id, ''));
const FULL_KEY = 'cic.universe.full';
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
  // The code itself: small in sleeping terminals, and in place of the terminals on request.
  const look = useApp((s) => s.look);
  const setLook = useApp((s) => s.setLook);
  const asCode = look === 'code' && level !== null && level.part.kind !== 'snippet';
  const picture = usePicture(project.id, level && level.part.kind !== 'snippet' ? level.part.id : null);
  const proofs = useProofs(project.id);
  const work = useWork(proofs);
  // What became of the work here, what the parts are for, and which of it is news to this person.
  const strands = useStrands(project.id, proofs);
  const about = useAbout(project.id, level?.part.id ?? null);
  // A file's snippets are told apart by their code in each agent's copy.
  const edited = useEdited(project.id, level && (level.part.kind === 'file' || level.part.kind === 'snippet') ? partFile(level.part.id) : null, proofs);
  const visit = useVisit(project.id);
  const now = useNow();
  useEffect(() => watchVisit(project.id), [project.id]);
  const [picked, setPicked] = useState<Picked | null>(null);
  useEffect(() => setPicked(null), [level?.part.id, look]);
  // The lines that what you point at in the words is about.
  const [lit, setLit] = useState<Lit[] | null>(null);
  useEffect(() => setLit(null), [level?.part.id]);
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
  const plan = useMemo(() => arrange(children.length, size.w, size.h), [children.length, size]);

  // ---------------------------------------------------------------- moving between levels

  const hereId = level?.part.id;
  // The terminals travel when you go somewhere, or fill the screen (Z). Terminals and Code cross-fade instead (store.setLook).
  const shown = useRef<{ part: string; depth: number; asCode: boolean; full: boolean } | null>(null);
  const leaving = useRef<Map<string, Seen> | null>(null);
  const moved = (w: typeof shown.current) => w !== null && hereId !== undefined && (w.part !== hereId || (!asCode && w.full !== full)) && w.asCode === asCode;
  // Read what is on screen while it is still there: after this render the old terminals are gone.
  if (stage.current && moved(shown.current)) leaving.current = survey(stage.current);
  useLayoutEffect(() => {
    if (hereId === undefined) return;
    const depth = level!.trail.length;
    const was = shown.current;
    shown.current = { part: hereId, depth, asCode, full };
    if (stage.current && ghosts.current && moved(was) && leaving.current && plan) travel(stage.current, ghosts.current, leaving.current, was!.part !== hereId ? depth >= was!.depth : full);
    leaving.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hereId, asCode, full]);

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
  // The keys read everything through this, filled in on every render: the listener below stays the same, so
  // there is no moment between a change and React putting in a new listener in which a key sees the old state.
  const keyState = useRef({ up, asking, nextAsking, level, siblings, go, trusted: project.trusted, look, setLook, asCode, picked });
  keyState.current = { up, asking, nextAsking, level, siblings, go, trusted: project.trusted, look, setLook, asCode, picked };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // A view still on its way in counts as there: the key acts on what it will see.
      if (!typing(e.target)) settle();
      const { up, asking, nextAsking, level, siblings, go, trusted, look, setLook, asCode, picked } = keyState.current;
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
      if (key === 'Escape') picked ? setPicked(null) : full && !asCode ? setFull(false) : up();
      else if (key === 'Enter' && document.activeElement === root?.querySelector('[data-center]')) {
        // Still held down from opening this terminal: that was one press, not two.
        if (!e.repeat) keyboardOf(root)?.focus();
      }
      else if (key === 'm') setLook(look === 'code' ? 'terminals' : 'code');
      else if (key === 'z' && !asCode) setFull(!full);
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
    const inView = asCode ? null : (session?.id ?? null);
    // On the way somewhere else: the one asked for there is not on this level yet.
    // Somewhere without a terminal, too: whatever terminal was in front of you before is not any more.
    if (level && level.part.id === wanted && inView !== activePane && (inView || asCode || loaded)) useAgents.setState({ activePane: inView });
  }, [level, wanted, session, activePane, asCode, loaded]);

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

  /** On the picture, who is at work in an area stands next to its name. */
  const beside = (c: Part) => {
    const f = facts(c);
    const awake = [...(f.state === 'asleep' ? [] : [f.state]), ...f.inside.map((x) => x.state).filter((s) => s !== 'asleep')];
    const state = awake.includes('asking') ? 'asking' : awake.includes('working') ? 'working' : awake[0];
    return <><People people={f.people} />{state && <StateMark state={state} />}</>;
  };

  if (!level) {
    return (
      <div className="center muted" role="status">
        {error ? <p className="error">{error}</p> : <><span className="spinner" aria-hidden="true" />{indexing ? 'Reading the code. A large project takes a minute the first time.' : 'Opening the project…'}</>}
      </div>
    );
  }

  const here = [...within(level.part, strands), ...reaching(level.part, strands)];
  const links = new Map<string, number>();
  for (const [a, b, w] of hover ? level.links : []) {
    if (a === hover) links.set(b, (links.get(b) ?? 0) + w);
    if (b === hover) links.set(a, (links.get(a) ?? 0) + w);
  }
  const state = stateOf(session, session && screens[session.id], session && notices[session.id]);
  const hereName = level.part.kind === 'origin' ? 'Origin' : level.part.label;
  const style = (r: Rect | undefined): React.CSSProperties => (r ? { left: r.x, top: r.y, width: r.w, height: r.h } : {});
  const at = (id: string) => plan?.slots[children.findIndex((c) => c.id === id)];

  return (
    <div className="universe">
      <div className="universe-bar">
        <Trail level={level} siblings={siblings} asking={asking.filter((p) => p.id !== session?.id).length} onGo={go} onNextAsking={nextAsking} people={onTrail} />
        <div className="segmented" role="radiogroup" aria-label="What to look at">
          <button role="radio" aria-checked={!asCode} onClick={() => setLook('terminals')} title="The agents (M)">Terminals</button>
          <button role="radio" aria-checked={asCode} onClick={() => setLook('code')} title="The code itself (M)">Code</button>
        </div>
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
      <div className={`constellation ${plan ? '' : 'stacked'}`} ref={stage} data-full={full ? '' : undefined}>
        {/* Terminals on their way out, behind the ones arriving */}
        <div className="ghosts" ref={ghosts} aria-hidden="true" />
        {plan && !asCode && (
          <svg className="cables" aria-hidden="true">
            {children.map((c, i) => {
              const f = facts(c);
              return <path key={c.id} d={cable(plan.center, plan.slots[i]!)} className={f.state !== 'asleep' || f.inside.some((x) => x.state !== 'asleep') ? 'awake' : ''} />;
            })}
            {/* How the code itself is connected: only for the one you point at, or it is a tangle. */}
            {hover && [...links].map(([id, w]) => at(hover) && at(id) && <path key={`l${id}`} className="link" d={cable(at(hover)!, at(id)!)} style={{ strokeWidth: Math.min(3, 1 + Math.log10(w)) }} />)}
          </svg>
        )}
        {asCode && (
          <section key={`m:${level.part.id}`} className="code-stage" data-part={level.part.id} data-center="" data-home="" tabIndex={-1} aria-label={`The code of ${level.part.kind === 'origin' ? 'the project' : hereName}`} aria-describedby="surroundings">
            <Guard what="The picture of the code">
              {picture ? (
                <CodeMap projectId={project.id} part={level.part} picture={picture} regions={level.children} work={work} picked={picked} onPick={setPicked} onGo={go} beside={beside} anchors onGrab={grab} />
              ) : (
                <div className="center muted" role="status"><span className="spinner" aria-hidden="true" />Drawing the code…</div>
              )}
            </Guard>
            <CodeLegend work={work} />
          </section>
        )}
        {!asCode && <section key={`c:${level.part.id}`} className="node center-node" data-part={level.part.id} data-center="" data-home="" tabIndex={-1} style={style(plan?.center)} aria-label={`${hereName}, ${STATE_WORD[state]}, the terminal you are at`} aria-describedby="surroundings">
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
              thread={<Thread project={project} level={level} strands={here} about={about} onLight={setLit} />}
              open={here.find(isOpen)}
              code={level.part.kind === 'snippet' || picture?.files.length === 0 ? undefined : !picture ? <div className="code-map" /> : <CodeMap projectId={project.id} part={level.part} picture={picture} regions={level.children} work={work} picked={picked} onPick={setPicked} onGo={go} lit={lit} />}
            />
          </Guard>
        </section>}
        {level.children.length > 0 && <h2 className="sr-only">Inside {hereName}</h2>}
        <p className="sr-only" id="surroundings">{surroundings(level, siblings)}</p>
        {!asCode && children.map((c, i) => {
          const f = facts(c);
          const changedIt = c.snippet ? strands.filter((s) => isOpen(s) && s.pane && edited[c.snippet!.id]?.includes(s.pane.id)) : [];
          // Another part's work that changed code here says whose it is and what for, but waits for nobody here.
          const others = [...new Set([...changedIt, ...reaching(c, strands)])];
          const tip = tipOf(within(c, strands), visit, now) ?? (others[0] ? { strand: others[0], more: others.length - 1, by: partName(others[0].parts[0]!, '') } : null);
          const a = about?.children.find((x) => x.part === c.id);
          const latest = tip?.strand ?? (a?.commits[0] && { at: a.commits[0].at, parts: [c.id] });
          return (
            <article
              key={c.id}
              className={`node around ${f.state} ${hover && hover !== c.id && links.has(c.id) ? 'linked' : ''}`}
              data-part={c.id}
              style={style(plan?.slots[i])}
              onPointerEnter={(e) => e.pointerType === 'mouse' && setHover(c.id)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(c.id)}
              onBlur={() => setHover(null)}
            >
              <PartCard part={c} {...f} links={linkedTo(level, c.id)} onOpen={() => go(c.id)} onGrab={(e) => grab(c.id, e)} code={picture && c.kind !== 'snippet' ? <CodeThumb picture={picture} child={i} work={work} /> : undefined} about={a} used={c.snippet ? about?.usedIn[c.snippet.id] : undefined} tip={tip} news={Boolean(latest && isNews(visit, latest.parts[0]!, latest.at))} now={now} />
            </article>
          );
        })}
        <div className="flights" ref={flights} aria-hidden="true" />
      </div>
      {handing && <HandoffDialog key={`${handing.from}>${handing.to}`} level={level} from={handing.from} to={handing.to} onClose={() => setHanding(null)} />}
      {log && <HandoffLog open={pending.at(-1)?.id ?? null} onGo={(p) => { setLog(false); go(p); }} onClose={() => setLog(false)} />}
    </div>
  );
}
