import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { standWord, type Handoff, type Pane, type PaneScreen, type PartLevel, type Project, type Strand } from '@cic/protocol';
import { useApp } from '../store';
import { useAgents } from '../agents/store';
import { PaneLockBar, PaneNoticeBar, StartDialog, useDiscard } from '../agents/PaneBits';
import { TerminalView } from '../agents/TerminalView';
import { Worked } from '../agents/Worked';
import { Icon } from '../ui/Icon';
import { tabKeys } from '../ui/tabs';
import { Menu, type MenuItem } from '../ui/Menu';
import { Inspector } from './Inspector';
import { useTeam } from '../team/store';
import { TrustButton } from '../components/Trust';
import { Knot, gistOf } from './CardWords';
import { KIND_ICON, Picture, StateMark, count, stalledWord, waitingWord } from './PartCard';
import { TRAVEL_MS } from './flight';
import type { AgentState } from './level';

interface Props {
  project: Project;
  level: PartLevel;
  sessions: Pane[];
  session: Pane | undefined;
  state: AgentState;
  screen: PaneScreen | undefined;
  arriving: Handoff[];
  full: boolean;
  onFull(full: boolean): void;
  onHandOff(): void;
  onGrab(e: React.PointerEvent): void;
  /** Its code, for while it sleeps. */
  code?: ReactNode;
  /** What went on here, for while it sleeps. */
  thread?: ReactNode;
  /** The open end that matters most here. */
  open?: Strand | undefined;
}

/** The terminal you are at. */
export function Center({ project, level, sessions, session, state, screen, arriving, full, onFull, onHandOff, onGrab, code, thread, open }: Props) {
  const { part } = level;
  const profiles = useAgents((s) => s.profiles);
  const [starting, setStarting] = useState(false);
  // What is being written to a sleeping agent. Kept here, so a teammate waking it meanwhile doesn't throw it away.
  const [draft, setDraft] = useState('');
  const [telling, setTelling] = useState(false);
  const wrote = useRef(0);
  /** The box to write to it has the keyboard (a box taken away says nothing of losing it). */
  const writing = useRef(false);
  async function tell(text: string) {
    if (!text.trim() || telling) return;
    setTelling(true);
    // The first line is the task; the rest are details.
    const [first = '', ...more] = text.trim().split('\n');
    const h = await useAgents.getState().handOff({
      from: null, to: part.id, work: first.slice(0, 200), note: [first.slice(200), ...more].join('\n').trim(), ...(part.snippet ? { snippetIds: [part.snippet.id] } : {}),
    });
    setTelling(false);
    if (h) setDraft('');
  }
  const snippet = part.snippet;
  const running = session?.status === 'running';
  // A snippet opens on its code, unless someone is at work there.
  const [view, setView] = useState<'code' | 'terminal'>(snippet && !running ? 'code' : 'terminal');
  const wanted = useAgents((s) => s.focusPane);
  useEffect(() => {
    if (wanted && sessions.some((p) => p.id === wanted)) setView('terminal');
  }, [wanted, sessions]);
  // The real terminal is put in place once the move is over: laying it out on the way would stutter.
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setSettled(true), TRAVEL_MS);
    return () => clearTimeout(t);
  }, []);

  const { discard, dialog } = useDiscard(session);
  const { wake, closePane, resumePane } = useAgents.getState();
  const select = (id: string) => {
    useAgents.setState({ activePane: id, focusPane: id });
    setView('terminal');
  };
  const agentName = (id: string) => profiles.find((p) => p.id === id)?.label ?? id;
  const usual = profiles.find((p) => p.id === project.agent && p.command) ?? profiles.find((p) => p.command && p.cicTools) ?? profiles.find((p) => p.command && p.id !== 'shell');

  const menu: MenuItem[] = [
    ...(session && running ? [{ label: 'Put to sleep', hint: 'Its work and conversation are kept', onSelect: () => void closePane(session.id) }] : []),
    ...(session && !running ? [{ label: 'Start fresh', hint: 'Same folder, without the earlier conversation', onSelect: () => void resumePane(session.id, true) }] : []),
    { label: 'Start another terminal here…', hint: 'A second agent, another CLI, or a shell', onSelect: () => setStarting(true) },
    ...(session && !running ? [{ label: 'Delete this agent…', hint: 'And its copy of the project', onSelect: () => void discard() }] : []),
  ];

  const tabs = sessions.filter((p) => p.status === 'running' || p.id === session?.id);
  const showTerminal = view === 'terminal' || !snippet;
  return (
    <>
      <header className="center-head" onDoubleClick={(e) => (e.target as HTMLElement).closest('button, input') === null && onFull(!full)}>
        <Icon name={KIND_ICON[part.kind]} size={16} />
        <h1 className="clip" title={part.path}>{part.label}</h1>
        <span className="meta clip where">{part.kind === 'origin' ? project.name : part.kind === 'snippet' ? part.path : part.path !== part.label ? part.path : ''}</span>
        {(state !== 'asleep' || session) && <StateMark state={state} />}
        <span className="grow" />
        {snippet && (
          <div className="segmented" role="tablist" aria-label="What to show" onKeyDown={tabKeys}>
            <button role="tab" aria-selected={view === 'code'} onClick={() => setView('code')}>Code</button>
            <button role="tab" aria-selected={view === 'terminal'} onClick={() => setView('terminal')}>Terminal</button>
          </div>
        )}
        {project.trusted && (
          <button className="btn small" onClick={onHandOff} onPointerDown={onGrab} aria-label="Hand off" title="Hand work or knowledge to another terminal (H), or drag this onto one">
            <Icon name="handoff" size={14} /> <span className="word">Hand off</span>
          </button>
        )}
        {project.trusted && <Menu name="More for this terminal" className="btn ghost small icon-only" label={<Icon name="more" />} items={menu} />}
        <button className="btn ghost small icon-only" aria-pressed={full} onClick={() => onFull(!full)} aria-label={full ? 'Show the terminals around it' : 'Fill the screen'} title={full ? 'Show the terminals around it (Z)' : 'Fill the screen (Z)'}>
          <Icon name={full ? 'shrink' : 'expand'} />
        </button>
      </header>

      {tabs.length > (session ? 1 : 0) && showTerminal && (
        <div className="sessions" role="tablist" aria-label="Terminals here" onKeyDown={tabKeys}>
          {tabs.map((p) => (
            <button key={p.id} role="tab" aria-selected={p.id === session?.id} onClick={() => select(p.id)} title={p.branch ?? undefined}>
              {p.title}
              {p.agent !== usual?.id && <span className="meta">{agentName(p.agent)}</span>}
              {p.status !== 'running' && <span className="meta">asleep</span>}
            </button>
          ))}
        </div>
      )}

      {arriving.map((h) => <Arriving key={h.id} h={h} />)}

      {!showTerminal && open && (
        <div className="pane-notice">
          <Knot s={open} />
          <span className="grow clip"><b>{standWord(open)}</b> <span className="muted">{gistOf(open)}</span></span>
          <button className="btn small" onClick={() => setView('terminal')}>Show it</button>
        </div>
      )}

      {!showTerminal && snippet ? (
        <Inspector projectId={project.id} nodeId={snippet.id} onNavigate={(id) => useApp.getState().showSnippet(id)} onRenamed={(id) => useApp.getState().showSnippet(id)} />
      ) : session && running ? (
        <>
          <div className="screen">
            {settled ? <TerminalView key={`${session.id}:${session.launches}`} paneId={session.id} name={part.kind === 'origin' ? 'Origin' : part.label} active running /> : screen && <Picture lines={screen.lines} />}
          </div>
          <PaneNoticeBar pane={session} />
          {screen?.stalled && <Stalled stalled={screen.stalled} onSleep={() => void closePane(session.id)} />}
          {draft.trim() && !telling && <Unsent text={draft} onText={setDraft} onSend={() => void tell(draft)} focus={writing.current || Date.now() - wrote.current < 3000} />}
          <Doing pane={session} />
        </>
      ) : (
        <Asleep project={project} level={level} session={session} agent={usual ? usual.label : null} onWake={() => void wake(part.id)} code={code} thread={thread} text={draft} onText={(t) => { wrote.current = Date.now(); setDraft(t); }} busy={telling} onTell={() => void tell(draft)} onWriting={(w) => (writing.current = w)} />
      )}
      {starting && <StartDialog part={part.id} where={part.kind === 'origin' ? 'the Origin' : part.label} onClose={() => setStarting(false)} />}
      {dialog}
    </>
  );
}

/** It has a task but isn't moving: say so, and offer to free its place. */
function Stalled({ stalled, onSleep }: { stalled: NonNullable<PaneScreen['stalled']>; onSleep: () => void }) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="pane-notice" role="status">
      <Icon name="clock" />
      <span className="grow">
        <b>{stalledWord(stalled, now).replace(/^./, (c) => c.toUpperCase())}.</b>{' '}
        <span className="muted">
          {stalled.why === 'limit'
            ? 'Its work clock is stopped until it goes on.'
            : 'Its work clock is stopped. If it finished without saying so, put it to sleep: that frees its place for agents waiting to start.'}
        </span>
      </span>
      {stalled.why === 'quiet' && <button className="btn small" onClick={onSleep}>Put to sleep</button>}
    </div>
  );
}

/** Something is on its way here. */
function Arriving({ h }: { h: Handoff }) {
  const act = (what: 'handoffs.now' | 'handoffs.cancel') => void useAgents.getState().handoffAct(what, h.id);
  return (
    <div className={`pane-notice ${h.state === 'failed' ? 'attention' : ''}`}>
      <Icon name="handoff" />
      <span className="grow clip"><b>{h.title || 'Shared knowledge'}</b> <span className="muted">{h.state === 'failed' && h.reason ? h.reason : waitingWord(h)}</span></span>
      {(h.state === 'queued' || h.state === 'writing' || h.state === 'failed') && <button className="btn small" onClick={() => act('handoffs.now')}>{h.state === 'failed' ? 'Send again' : 'Send now'}</button>}
      {(h.state !== 'sending' || h.reason === 'typing') && <button className="btn ghost small" onClick={() => act('handoffs.cancel')}>{h.state === 'failed' ? 'Dismiss' : 'Cancel'}</button>}
    </div>
  );
}

/** What this agent is on, under its terminal. */
function Doing({ pane }: { pane: Pane }) {
  const task = useAgents((s) => s.tasks.filter((t) => t.paneId === pane.id && (t.status === 'working' || t.status === 'verifying')).at(-1));
  const files = useAgents((s) => s.activity[pane.id]?.changedFiles.length ?? 0);
  return (
    <footer className="doing">
      {/* Down here, not over the terminal: its bottom lines are the agent's input box. */}
      <PaneLockBar paneId={pane.id} />
      {task ? <span className="clip" title={task.title}><span className="muted">T-{task.number}&nbsp;</span> {task.title}</span> : <span className="muted">No task</span>}
      {task && <Worked key={task.id} task={task} />}
      {pane.intent && <span className="clip muted" title={pane.intent}>{pane.intent}</span>}
      <span className="grow" />
      <span className="meta leave"><span className="kbd">Ctrl `</span> leaves the terminal</span>
      {files > 0 && <button className="btn ghost small" onClick={() => useAgents.getState().openReview(pane.id)}>{count(files, 'file')} changed</button>}
      <span className="row meta" title={pane.cwd}><Icon name={pane.branch ? 'branch' : 'folder'} size={12} /><span className="clip">{pane.branch ?? (pane.isolated ? 'a copy of the work under review' : 'your project folder')}</span></span>
    </footer>
  );
}

/** A terminal whose agent isn't running: what it looks after, and one line to put it to work. */
/** Words written to an agent that a teammate woke up meanwhile: still there to send, or to drop. */
function Unsent({ text, onText, onSend, focus }: { text: string; onText: (t: string) => void; onSend: () => void; focus: boolean }) {
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    const t = box.current;
    if (!focus || !t) return;
    t.focus();
    t.setSelectionRange(t.value.length, t.value.length);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <form className="pane-notice unsent" onSubmit={(e) => (e.preventDefault(), onSend())}>
      <span className="label">It woke up while you were writing:</span>
      <textarea ref={box} className="input grow" rows={1} aria-label="What you were writing to this agent" value={text} onChange={(e) => onText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) (e.preventDefault(), onSend());
        }} />
      <button className="btn primary small">Give it to the agent</button>
      <button type="button" className="btn ghost small" onClick={() => onText('')}>Drop it</button>
    </form>
  );
}

function Asleep({ project, level, session, agent, onWake, code, thread, text, onText: setText, busy, onTell, onWriting }: { project: Project; level: PartLevel; session: Pane | undefined; agent: string | null; onWake: () => void; code?: ReactNode; thread?: ReactNode; text: string; onText: (t: string) => void; busy: boolean; onTell: () => void; onWriting: (w: boolean) => void }) {
  const { part } = level;
  const origin = part.kind === 'origin';
  const name = origin ? project.name : part.label;
  const owner = useTeam((s) => s.me?.role !== 'member');

  function submit(e: FormEvent) {
    e.preventDefault();
    onTell();
  }

  return (
    <div className="asleep">
      {/* Seen in the header; said to screen readers as the heading of what follows. */}
      <h2 className="sr-only">{origin ? 'The Origin' : name} is asleep</h2>
      <div className={`asleep-view ${code ? 'shows-code' : ''}`}>
        {thread}
        {code}
      </div>
      {!project.trusted ? (
        <div className="notice" role="status">
          <Icon name="lock" />
          <span className="grow"><b>Read only.</b> CIC reads this project but runs nothing in it. Agents can run commands, so they start only once {owner ? 'you trust it.' : 'the owner of this CIC trusts it.'}</span>
          {owner && <TrustButton project={project} />}
        </div>
      ) : !agent ? (
        <p className="notice warn"><Icon name="alert" />No agent was found on this computer. Install Claude Code or Codex, then reload this page.</p>
      ) : (
        <form className="tell" onSubmit={submit}>
          <span className="prompt" aria-hidden="true">❯</span>
          <textarea
            rows={2}
            aria-label={`What should change in ${name}?`}
            placeholder={origin ? 'What do you want done?' : `What should change in ${name}?`}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onFocus={() => onWriting(true)}
            onBlur={() => onWriting(false)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) void submit(e);
            }}
          />
          <div className="tell-foot">
            <span className="meta grow">{agent} starts when you press Enter</span>
            <button type="button" className="btn ghost small" onClick={onWake}>{session?.spoken ? 'Just continue' : 'Just open it'}</button>
            <button className="btn primary small" disabled={busy || !text.trim()}>{busy ? 'Starting…' : 'Give it to the agent'}</button>
          </div>
        </form>
      )}
    </div>
  );
}
