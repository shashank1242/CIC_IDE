import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import { ago, changeWords, clean, cut, isOpen, needsPerson, notesOf, partFile, partHolds, standWord, type Careful, type PartAbout, type PartLevel, type Piece, type Project, type Strand } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { creatorName, useTeam } from '../team/store';
import { isNews, seePart, useVisit } from '../lib/away';
import { moment, useNow } from '../lib/clock';
import { Knot } from './CardWords';
/** Lines of a file that words point at. */
type Lit = { file: string; from: number; to: number };
import { Fit } from '../ui/Fit';
import { partName } from './HandoffDialog';
import { count, sizeOf } from './PartCard';
import { headline, wordsOf } from './strands';

const OPEN_MOST = 6;

interface Props {
  project: Project;
  level: PartLevel;
  /** The work of this part and those inside it, then what others are changing here. */
  strands: Strand[];
  about: PartAbout | null;
  /** Light up the lines that the words pointed at are about; null: none. */
  onLight?(lit: Lit[] | null): void;
}

const Light = createContext<(lit: Lit[] | null) => void>(() => undefined);
/** Pointing at, or moving the keyboard to, these words lights their lines in the picture. */
function useLight(spots: Lit[]) {
  const light = useContext(Light);
  const on = () => spots.length && light(spots);
  const off = () => light(null);
  return { onPointerEnter: on, onPointerLeave: off, onFocus: on, onBlur: off };
}
/** The lines an agent changed. */
const changed = (s: Strand): Lit[] => (s.proof?.files ?? []).flatMap((f) => (f.lines.length ? f.lines.map(([from, to]) => ({ file: f.file, from, to })) : [{ file: f.file, from: 0, to: 1e6 }])).slice(0, 60);

/**
 * What a sleeping terminal tells someone who comes back: what the part is for, the open ends (the first
 * is the thread to pick up), then what is done, with a line where they left.
 */
export function Thread({ project, level, strands, about, onLight }: Props) {
  const { part } = level;
  const origin = part.kind === 'origin';
  const now = useNow();
  const visit = useVisit(project.id);
  // Looking at it makes it old news, but not while you are looking.
  const [seen] = useState(() => visit.seen[part.id] ?? 0);
  useEffect(() => {
    seePart(project.id, part.id);
    return () => seePart(project.id, part.id);
  }, [project.id, part.id]);
  const news = (where: string, at: number) => isNews({ ...visit, seen: { ...visit.seen, [part.id]: seen } }, where, at);
  const shared = useAgents((s) => s.handoffs);

  const open = strands.filter(isOpen);
  const past = [
    ...strands.filter((s) => !isOpen(s)).map((s) => ({ key: s.id, at: s.at, new: news(s.parts[0]!, s.at), strand: s })),
    ...(about?.here.commits ?? []).map((c) => ({ key: c.id, at: c.at, new: news(part.id, c.at), commit: c })),
    ...shared.filter((h) => h.kind === 'context' && h.state === 'delivered' && h.toPart === part.id).map((h) => ({ key: h.id, at: h.updatedAt, new: news(part.id, h.updatedAt), told: h })),
  ].sort((a, b) => b.at - a.at).slice(0, open.length > 3 ? 2 : 4);
  const lastNew = past.filter((p) => p.new).length;
  const quiet = lastNew === 0 && !open.some((s) => news(s.parts[0]!, s.at));
  const left = visit.left !== null && strands.length + past.length > 0 && (
    <li className="left" key="left"><span>{quiet ? 'Nothing new since' : 'You were last here'} {moment(visit.left, now)}</span></li>
  );
  const words = about ? wordsOf(part, about.here) : '';

  return (
    <Light.Provider value={onLight ?? (() => undefined)}>
    <div className="thread" role="group" aria-label={`What is going on in ${origin ? 'the project' : part.label}`}>
      {origin && <Headline open={open} />}
      <p className="for">{cut(words, origin || open.length > 2 ? 190 : 260)}</p>
      <p className="meta facts">
        <span>{sizeOf(part)}</span>
        {/* Whose words these are: only the project's own are ever shown as what it is for. */}
        {about?.here.from && <span>from <To part={about.here.from}>{about.here.from.slice(about.here.from.lastIndexOf('/') + 1)}</To></span>}
        <Ties label="uses" ties={about?.uses} />
        <Ties label="used by" ties={about?.usedBy} />
      </p>
      {origin && strands.length === 0 && <p className="hint">This is the project’s main agent. Tell it what you want: it does the work itself, or hands pieces to the terminals around it.</p>}
      <ol className="strands">
        {open.slice(0, OPEN_MOST).map((s, i) => <Open key={s.id} s={s} first={i === 0 && !origin && s.parts.some((p) => partHolds(part, p))} news={news(s.parts[0]!, s.at)} level={level} trusted={project.trusted} now={now} />)}
        {open.length > OPEN_MOST && <li><button className="link small" onClick={() => useApp.getState().setPage('tasks')}>{open.length - OPEN_MOST} more on the Tasks page</button></li>}
        {quiet && left}
        {past.flatMap((p, i) => [
          i === lastNew && !quiet ? left : null,
          <li key={p.key} className={`past ${p.new ? 'news' : ''}`}>
            {'strand' in p ? <Knot s={p.strand} /> : <i className="knot by-hand" aria-hidden="true" />}
            {/* One line each: what is done matters least to someone coming back. */}
            {'strand' in p ? (
              <p className="line"><span className="lead">{standWord(p.strand)}<Where s={p.strand} here={part.id} />:</span><Work s={p.strand} one /></p>
            ) : 'commit' in p ? (
              <p className="line" title={clean(`Committed by ${p.commit.by}: ${p.commit.title}`)}><Fit className="own one" text={p.commit.title} /><span className="by">{cut(p.commit.by, 24)}</span></p>
            ) : (
              <p className="line"><span className="lead">{p.told.fromPart === null ? 'You' : partName(p.told.fromPart, '')} told it:</span><Fit className="own one" text={`“${p.told.context || p.told.title}”`} /></p>
            )}
            <Age at={p.at} now={now} news={p.new} />
          </li>,
        ])}
        {!quiet && lastNew === past.length && left}
      </ol>
      <Notes project={project} level={level} strands={strands} />
      <Expert about={about} />
    </div>
    </Light.Provider>
  );
}

function Headline({ open }: { open: Strand[] }) {
  const { you, rest } = headline(open);
  if (!you && !rest.length) return null;
  return (
    <p className="headline">
      {you > 0 && <><i className="knot needs" aria-hidden="true" /><b className="warn-text">{you} waiting for you</b>{rest.length ? ', ' : ''}</>}
      {rest.join(', ')}
    </p>
  );
}

const go = (part: string) => useApp.getState().goTo(part);
const To = ({ part, children }: { part: string; children: ReactNode }) => <button className="link" onClick={() => go(part)} title={clean(part) || 'Origin'}>{children}</button>;

const Age = ({ at, now, news }: { at: number; now: number; news: boolean }) => (
  <span className={`age ${news ? 'news' : ''}`} title={new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}>{news && <><b>new</b>{' '}</>}{ago(at, now)}</span>
);

/** Where the work is, unless that is here. */
const Where = ({ s, here }: { s: Strand; here: string }) => (s.parts[0] === here ? null : <> in <To part={s.parts[0]!}>{partName(s.parts[0]!, '')}</To></>);

/** The name of a piece of work. Leads to its change when it has one, else to the board. */
function Work({ s, one }: { s: Strand; one?: boolean }) {
  const open = () => (s.pane && s.stand !== 'working' ? useAgents.getState().openReview(s.pane.id) : useApp.getState().setPage('tasks'));
  if (one) return <button className="link own one-line" onClick={open} title={clean(s.title)}><Fit className="one" text={s.title || 'its work'} /></button>;
  return <button className="link own" onClick={open} title={s.task ? `T-${s.task.number}: ${s.pane ? 'show the change' : 'show it on the board'}` : 'Show the change'}>{cut(s.title, 110) || (s.proof ? count(s.proof.files.length, 'file') : 'its work')}</button>;
}


/** What agents and people wrote down here, newest first: what the code doesn't show. People can correct it. */
function Notes({ project, level, strands }: { project: Project; level: PartLevel; strands: Strand[] }) {
  const { part } = level;
  const all = useAgents((s) => s.notes);
  const panes = useAgents((s) => s.panes);
  const users = useTeam((t) => t.users);
  const me = useTeam((t) => t.me);
  const now = useNow();
  const [writing, setWriting] = useState<{ id?: string; part: string; text: string } | null>(null);
  const [more, setMore] = useState(false);
  const tasks = useAgents((s) => s.tasks);
  const notes = notesOf(part, all, tasks);
  const who = (by: string) => {
    if (by === `user:${me?.id}`) return 'you';
    if (by.startsWith('user:')) return creatorName(by, users) ?? 'someone';
    const pane = panes.find((p) => p.id === by);
    return pane ? (pane.part === part.id ? 'its agent' : `the agent of ${partName(pane.part, '')}`) : 'an agent';
  };
  const save = async () => {
    if (!writing?.text.trim()) return;
    await connection.request('notes.save', { projectId: project.id, ...(writing.id ? { id: writing.id } : {}), part: writing.part, text: writing.text }).then(() => setWriting(null), (e) => useApp.getState().setError(message(e)));
  };
  const shown = more ? notes : notes.slice(0, 2);
  return (
    <section className="known" aria-label="Worth knowing">
      <h3 className="meta row" title="What agents find out when they finish a task is kept here, and so is what you write.">{notes.length ? 'Worth knowing' : 'No notes here yet'}<span className="grow" />{!writing && <button className="link" onClick={() => setWriting({ part: part.id, text: '' })}>Write a note</button>}</h3>
      {writing && (
        <form className="note-form" onSubmit={(e) => (e.preventDefault(), void save())}>
          <textarea className="input" rows={3} maxLength={4000} aria-label="The note" value={writing.text} onChange={(e) => setWriting({ ...writing, text: e.target.value })} data-autofocus />
          <div className="row"><button className="btn small" disabled={!writing.text.trim()}>Keep it</button><button type="button" className="btn ghost small" onClick={() => setWriting(null)}>Cancel</button></div>
        </form>
      )}
      {shown.map((n) => (
        <div key={n.id} className="note">
          <p>{cut(n.text, more ? 2000 : 320)}</p>
          <p className="meta">
            {n.editedBy ? `Corrected by ${who(n.editedBy)}` : `By ${who(n.by)}`}{n.part !== part.id && <> in <To part={n.part}>{partName(n.part, '')}</To></>}, {ago(n.updatedAt, now)}
            {' · '}<button className="link" onClick={() => setWriting({ id: n.id, part: n.part, text: n.text })}>Correct</button>
            {' · '}<button className="link" onClick={() => void connection.request('notes.remove', { projectId: project.id, id: n.id }).catch((e) => useApp.getState().setError(message(e)))}>Remove</button>
          </p>
        </div>
      ))}
      {notes.length > 2 && <button className="link small" onClick={() => setMore(!more)}>{more ? 'Fewer' : `${notes.length - 2} more`}</button>}
    </section>
  );
}

/** What someone who looks after this part knows without reading all of it: its warnings, and what others use of it. */
function Expert({ about }: { about: PartAbout | null }) {
  if (!about || (!about.careful.length && !about.pieces.length)) return null;
  return (
    <>
      {about.careful.length > 0 && (
        <section className="known" aria-label="What its code warns about">
          <h3 className="meta">Careful</h3>
          {about.careful.map((c) => <Warning key={`${c.file}:${c.from}`} c={c} />)}
        </section>
      )}
      {about.pieces.length > 0 && (
        <section className="known" aria-label="Used most in here">
          <h3 className="meta">Used most in here</h3>
          <ul>
            {about.pieces.map((p) => <Used key={p.id} p={p} />)}
          </ul>
        </section>
      )}
    </>
  );
}

const base = (f: string) => f.slice(f.lastIndexOf('/') + 1);

function Warning({ c }: { c: Careful }) {
  return (
    <p {...useLight([c])}>
      “{cut(c.text, 220)}” <span className="meta">In the code of {c.name ?? base(c.file)}, <To part={c.file}>{base(c.file)}:{c.from + 1}</To></span>
    </p>
  );
}

function Used({ p }: { p: Piece }) {
  return (
    <li {...useLight([p])}>
      <To part={p.id}><span className="mono">{p.name}</span></To>
      <Fit className="says one" text={p.says ?? ''} />
      <span className="meta">{p.users}{p.more ? '+' : ''} {p.users === 1 && !p.more ? 'file' : 'files'}</span>
    </li>
  );
}

function Ties({ label, ties }: { label: string; ties: PartAbout['uses'] | undefined }) {
  if (!ties?.length) return null;
  return <span>{label} {ties.map((t, i) => <span key={t.id}>{i > 0 && ', '}<To part={t.id}>{t.label}</To></span>)}</span>;
}

/** Work that isn't over. The first one is told in full: it is the thread to pick up. */
function Open({ s, first, news, level, trusted, now }: { s: Strand; first: boolean; news: boolean; level: PartLevel; trusted: boolean; now: number }) {
  const here = level.part.id;
  // For the others a title will do, unless somebody objects.
  const light = useLight(changed(s));
  const quote = s.said && (first || !s.title || s.stand === 'changes' || s.stand === 'lost') && cut(s.said, first ? 330 : 120);
  // Work of another part that changed code here: whose it is comes first, and it is not this part's to review.
  const foreign = !s.parts.some((p) => partHolds(level.part, p));
  const owner = partName(s.parts[0]!, '');
  return (
    <li className={`open ${needsPerson(s) && !foreign ? 'needs' : ''} ${first ? 'first' : ''}`} {...light}>
      <Knot s={s} by={foreign ? owner : undefined} />
      <p className="stand">{foreign ? <>Changed here for <To part={s.parts[0]!}>{owner}</To>: {standWord(s).toLowerCase()}</> : <><b>{standWord(s)}</b><Where s={s} here={here} /></>}</p>
      <Age at={s.at} now={now} news={news} />
      <div className="told">
        {(s.title || s.proof) && <p><Work s={s} /></p>}
        {quote && <p className="quote">{s.by === 'cic' ? quote : `“${quote}”`}</p>}
        {first && s.stand === 'changes' && <Findings s={s} />}
        {first && s.proof && <p>{changeWords(s.proof)}.</p>}
        {first && <Story s={s} now={now} />}
        {trusted && <NextStep s={s} level={level} first={first} />}
      </div>
    </li>
  );
}

/** What a reviewer wants changed, and where. */
function Findings({ s }: { s: Strand }) {
  return (
    <ul className="wanted">
      {s.report!.findings.slice(0, 3).map((f, i) => <Finding key={i} f={f} />)}
      {s.report!.findings.length > 3 && <li>and {s.report!.findings.length - 3} more</li>}
    </ul>
  );
}

/** One thing a reviewer wants changed: pointing at it lights the line it names. */
function Finding({ f }: { f: NonNullable<Strand['report']>['findings'][number] }) {
  const light = useLight(f.file && f.line ? [{ file: f.file, from: f.line - 1, to: f.line - 1 }] : []);
  return (
    <li {...light}>
      {cut(f.message, 160)} {f.file && <button className="link mono" onClick={() => (f.snippetId ? useApp.getState().showSnippet(f.snippetId) : go(f.file!))}>{f.file.split('/').pop()}{f.line ? `:${f.line}` : ''}</button>}
    </li>
  );
}

/** How the work came here, and what its agent gave to others. */
function Story({ s, now }: { s: Strand; now: number }) {
  const users = useTeam((t) => t.users);
  const me = useTeam((t) => t.me);
  const asker = useAgents((a) => a.panes.find((p) => p.id === s.task?.createdBy));
  if (!s.task) return null;
  const from = s.handoff?.fromPart ?? asker?.part;
  const person = s.task.createdBy === `user:${me?.id}` ? 'You' : creatorName(s.task.createdBy, users);
  return (
    <p>
      {from !== undefined && from !== null && !person ? <To part={from}>{partName(from, '')}</To> : (person ?? 'An agent')} asked for it {ago(s.task.createdAt, now)}.
      {s.pieces.slice(0, 3).map((p) => <span key={p.id}> Part of it went to <To part={p.parts[0]!}>{partName(p.parts[0]!, '')}</To>: {standWord(p).toLowerCase()}.</span>)}
    </p>
  );
}

/** One click on from where it stopped. */
function NextStep({ s, level, first }: { s: Strand; level: PartLevel; first: boolean }) {
  const [busy, setBusy] = useState(false);
  const { openReview, pickUp, handOff, handoffAct } = useAgents.getState();
  const run = (fn: () => Promise<unknown>) => () => {
    setBusy(true);
    void fn().finally(() => setBusy(false));
  };
  const { pane, task, handoff } = s;
  // Work nobody has yet goes to the terminal you would meet it under.
  const child = level.part.kind === 'origin' ? level.children.find((c) => partHolds(c, s.parts[0]!)) : undefined;
  const to = child ? (child.kind === 'group' ? partFile(s.parts[0]!) : child.id) : level.part.id;
  const step: [string, () => void] | null =
    s.stand === 'lost' && handoff ? ['Send again', run(() => handoffAct('handoffs.now', handoff.id))]
    : s.stand === 'changes' && task ? [first ? 'Let its agent fix it' : 'Get it fixed', run(() => pickUp(task.id))]
    : s.stand === 'stopped' && task ? [first ? 'Let its agent go on' : 'Continue', run(() => pickUp(task.id))]
    : s.stand === 'waiting' && task && !(handoff && handoff.state !== 'delivered') ? [first ? 'Start on it' : 'Start', run(() => handOff({ from: null, to, work: '', taskId: task.id }))]
    : !pane ? null
    : s.stand === 'failing' ? [first ? 'See what failed' : 'See why', () => openReview(pane.id)]
    : s.stand === 'review' || s.stand === 'stopped' ? [first ? 'Review the change' : 'Review', () => openReview(pane.id)]
    : s.stand === 'approved' ? [first ? 'Merge or open a pull request' : 'Ship it', () => openReview(pane.id)]
    : null;
  return step && <button className="btn small" disabled={busy} onClick={step[1]}>{busy ? 'Starting…' : step[0]}</button>;
}
