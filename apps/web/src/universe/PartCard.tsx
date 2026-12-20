import { memo } from 'react';
import { ago, standWord, type About, type Handoff, type Pane, type PaneScreen, type Part, type Strand } from '@cic/protocol';
import { Fit } from '../ui/Fit';
import { CardTip } from './CardWords';
import { wordsOf } from './strands';
import { Icon, type IconName } from '../ui/Icon';
import { legible } from '../lib/colour';
import { STATE_WORD, gist, type AgentState } from './level';

export const KIND_ICON: Record<Part['kind'], IconName> = { origin: 'home', folder: 'folder', file: 'file', group: 'stack', snippet: 'code' };

export const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

/** "31 files, 214 snippets" */
export function sizeOf(p: Part): string {
  if (p.kind === 'snippet') return `${count(p.lines, 'line')}${p.snippet ? `, ${p.snippet.kind}` : ''}`;
  if (p.kind === 'file') return `${count(p.snippets, 'snippet')}, ${count(p.lines, 'line')}`;
  return `${count(p.files, 'file')}, ${count(p.snippets, 'snippet')}`;
}

/** A small live picture of a terminal. */
export function Picture({ lines }: { lines: PaneScreen['lines'] }) {
  return (
    <pre className="picture" aria-hidden="true">
      {lines.map((l, i) => (
        <div key={i}>{l.map(([text, colour], j) => (colour === null ? text : <span key={j} className={colour === 'dim' ? 'dim' : undefined} style={colour === 'dim' ? undefined : { color: legible(colour) }}>{text}</span>))}</div>
      ))}
    </pre>
  );
}

/** What a pane connects to among the parts beside it: what it uses, and what uses it. */
export interface Ties {
  uses: string[];
  usedBy: string[];
}

/** "uses protocol, indexer" and "used by web", on a card. Blue: structure. */
export function TiesLine({ ties }: { ties: Ties }) {
  if (!ties.uses.length && !ties.usedBy.length) return <p className="ties none">Not tied to the other parts here</p>;
  const names = (xs: string[]) => `${xs.slice(0, 3).join(', ')}${xs.length > 3 ? ` +${xs.length - 3}` : ''}`;
  return (
    <div className="ties">
      {ties.uses.length > 0 && <p><span className="tie-word">uses</span><span className="clip">{names(ties.uses)}</span></p>}
      {ties.usedBy.length > 0 && <p><span className="tie-word">used by</span><span className="clip">{names(ties.usedBy)}</span></p>}
    </div>
  );
}

/** A teammate, as a dot in their colour, and where exactly they are. */
export interface Folk {
  userId: string;
  name: string;
  color: string;
  says: string;
}

/** Teammates at a place. Hovering a dot, or a screen reader, says where they are. */
export function People({ people }: { people: Folk[] }) {
  if (people.length === 0) return null;
  return (
    <span className="people">
      {people.slice(0, 3).map((p) => <i key={p.userId} role="img" aria-label={p.says} title={p.says} style={{ background: p.color }} />)}
      {people.length > 3 && <span className="meta" title={people.slice(3).map((p) => p.says).join('\n')}>+{people.length - 3}</span>}
    </span>
  );
}

export function StateMark({ state }: { state: AgentState }) {
  return <span className={`mark ${state}`}><i aria-hidden="true" />{STATE_WORD[state]}</span>;
}

interface Props {
  part: Part;
  state: AgentState;
  screen: PaneScreen | undefined;
  /** Agents in parts inside this one. */
  inside: { pane: Pane; state: AgentState }[];
  changed: number;
  problems: number;
  people: Folk[];
  arriving: Handoff | undefined;
  /** Other parts its code is linked to. */
  links: string[];
  onOpen(): void;
  onGrab(e: React.PointerEvent): void;
  /** The parts beside it that it uses, and that use it. */
  ties: Ties;
  about: About | undefined;
  /** Where the work here stands, if there is any to tell of. */
  tip: { strand: Strand; more: number; by?: string } | null;
  news: boolean;
  now: number;
  /** A snippet: how many other files use it. */
  used?: number | undefined;
}

/** One terminal around the one you are at. */
export const PartCard = memo(function PartCard({ part, state, screen, inside, changed, problems, people, arriving, links, onOpen, onGrab, ties, about, tip, news, now, used }: Props) {
  const lines = screen && state !== 'asleep' ? gist(screen, 3) : [];
  const asking = inside.filter((x) => x.state === 'asking').length;
  const awake = inside.filter((x) => x.state !== 'asleep').length;
  const notes = [
    state !== 'asleep' && !!screen?.stalled && { text: stalledWord(screen.stalled, now), tone: 'warn' },
    arriving && { text: waitingWord(arriving), tone: arriving.state === 'failed' ? 'bad' : 'live' },
    asking > 0 && { text: `${asking} inside needs you`, tone: 'warn' },
    asking === 0 && awake > 0 && { text: `${count(awake, 'agent')} inside`, tone: '' },
    problems > 0 && { text: count(problems, 'finding'), tone: 'bad' },
    changed > 0 && { text: `${count(changed, 'file')} changed`, tone: '' },
  ].filter((x): x is { text: string; tone: string } => Boolean(x));
  // Everything the card shows with colours, dots and lines, in words.
  const more = [people.length > 0 && `${people.map((p) => p.says).join('. ')}.`, links.length > 0 && `Linked to ${links.slice(0, 4).join(', ')}${links.length > 4 ? ` and ${links.length - 4} more` : ''}.`].filter(Boolean).join(' ');
  if (state === 'asleep') {
    // Findings are told by the work they are about.
    const said = notes.filter((n) => n.tone !== 'bad' || arriving);
    const word = tip && (arriving && arriving.taskId === tip.strand.task?.id ? waitingWord(arriving) : tip.by ? `Changed for ${tip.by}` : standWord(tip.strand));
    const at = tip?.strand.at ?? about?.commits[0]?.at;
    return (
      <>
        <header>
          <Icon name={KIND_ICON[part.kind]} size={14} />
          <button className="node-open" onClick={onOpen} aria-label={[`${part.label}: asleep`, word ?? said[0]?.text].filter(Boolean).join(', ')} aria-description={more || undefined}><span className="clip">{part.label}</span></button>
          <People people={people} />
          {at !== undefined && <span className={`age ${news ? 'news' : ''}`}>{news && <b>new</b>} {ago(at, now)}</span>}
        </header>
        <div className="node-body">
          {/* What it is, what it connects, then how the work there stands. Never its code. */}
          <Fit className="what roomy" text={purpose(part, about, used)} />
          <TiesLine ties={ties} />
          {tip && (asking === 0 || !said.length) ? <CardTip strand={tip.strand} more={tip.more} word={word} news={news} by={tip.by} /> : said.length > 0 && <p className={`tip-word ${said[0]!.tone}`}>{said[0]!.text}</p>}
        </div>
        <button className="port" tabIndex={-1} aria-hidden="true" title="Drag onto another terminal to hand something over" onPointerDown={onGrab} />
      </>
    );
  }
  return (
    <>
      <header>
        <Icon name={KIND_ICON[part.kind]} size={14} />
        <button className="node-open" onClick={onOpen} aria-label={[`${part.label}: ${STATE_WORD[state]}`, ...(notes.length ? notes.map((n) => n.text) : [sizeOf(part)])].join(', ')} aria-description={more || undefined}><span className="clip">{part.label}</span></button>
        <People people={people} />
        <StateMark state={state} />
      </header>
      <div className="node-body">
        <Fit className="what" text={purpose(part, about, used)} />
        <TiesLine ties={ties} />
        {lines.length > 0 && <Picture lines={lines} />}
      </div>
      <footer>
        {notes.length ? notes.slice(0, 2).map((n) => <span key={n.text} className={n.tone}>{n.text}</span>) : <span>{sizeOf(part)}</span>}
        <button className="port" tabIndex={-1} aria-hidden="true" title="Drag onto another terminal to hand something over" onPointerDown={onGrab} />
      </footer>
    </>
  );
});

/** Why something handed over has not arrived, in a few words. */
export function waitingWord(h: Handoff): string {
  if (h.state === 'writing') return 'putting it into words';
  if (h.state === 'sending') return h.reason === 'typing' ? 'waits until nobody types there' : 'arriving';
  if (h.state === 'failed') return 'did not arrive';
  if (h.state === 'queued') return h.reason === 'limit' ? 'waiting for a free place' : h.reason === 'busy' ? 'waiting its turn' : h.reason === 'asleep' ? 'read when it wakes' : 'on its way';
  return h.state === 'cancelled' ? 'cancelled' : 'delivered';
}

/** An awake agent with a task that isn't moving, in words. Its work clock is stopped meanwhile. */
export function stalledWord(s: NonNullable<PaneScreen['stalled']>, now: number): string {
  if (s.why === 'limit') return 'waiting out a usage limit';
  const min = Math.max(1, Math.round((now - s.since) / 60_000));
  return `quiet ${min < 60 ? `${min} min` : `${Math.round(min / 60)} h`}, task not done`;
}

/** What a part is for, in a line: its own words, else what it holds, else what it is. */
export function purpose(part: Part, about: About | undefined, used?: number): string {
  const w = wordsOf(part, about);
  if (w) return w;
  if (part.kind === 'snippet') return `A ${part.snippet?.kind ?? 'piece'} of ${count(part.lines, 'line')}${used ? `, used in ${count(used, 'other file')}` : ''}`;
  return sizeOf(part);
}
