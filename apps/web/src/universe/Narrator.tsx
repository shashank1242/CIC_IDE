import { useEffect, useRef } from 'react';
import { Icon } from '../ui/Icon';
import type { Stop, Words } from './tour';
import { reasonOf, type Branch, type Line } from './story';
import type { Subtree } from './subtrees';

/** A sentence whose names of parts stand out (and say which part they are). Words from the project are shown as text, never run. */
export function Said({ words, name }: { words: Words; name(part: string): string }) {
  return <>{words.map((w, i) => (typeof w === 'string' ? w : <b key={i} className="pname" data-names={w.part}>{name(w.part)}</b>))}</>;
}

/** The tour: CIC tells the project, a stop at a time, and lights on the map what each stop names. */
export function Tour({ stops, at, onAt, onEnd, name }: { stops: Stop[]; at: number; onAt(i: number): void; onEnd(): void; name(part: string): string }) {
  const stop = stops[at]!;
  const last = at === stops.length - 1;
  const next = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    next.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="node center-node narrator" data-center="" data-home="" tabIndex={-1} aria-label="A tour of the project" aria-roledescription="tour">
      <header>
        <span className="eyebrow"><Icon name="home" size={14} />Tour</span>
        <span className="meta">{at + 1} of {stops.length}</span>
        <button className="btn ghost small" onClick={onEnd}>Skip the tour</button>
      </header>
      <div className="narr-body" aria-live="polite">
        <h2 key={stop.id}>{stop.title}</h2>
        <p className="narr-words" key={`w${stop.id}`}><Said words={stop.words} name={name} /></p>
        {stop.spot.length === 1 && (
          <dl className="narr-ties">
            {[['Uses', stop.edges.filter(([a]) => a === stop.spot[0]).map(([, b]) => b)], ['Used by', stop.edges.filter(([, b]) => b === stop.spot[0]).map(([a]) => a)]].map(([k, xs]) => (xs as string[]).length > 0 && (
              <div key={k as string}><dt>{k as string}</dt><dd>{(xs as string[]).map((x) => <b key={x} className="pname">{name(x)}</b>)}</dd></div>
            ))}
            {stop.inside && stop.inside.length > 0 && <div><dt>Inside</dt><dd className="mono inside">{stop.inside.join('  ')}</dd></div>}
          </dl>
        )}
      </div>
      <nav className="narr-stops" aria-label="Stops of the tour">
        {stops.map((s, i) => (
          <button key={s.id} className={i === at ? 'here' : i < at ? 'seen' : ''} aria-current={i === at ? 'step' : undefined} aria-label={`${i + 1}: ${s.title}`} title={s.title} onClick={() => onAt(i)}><i aria-hidden="true" /></button>
        ))}
      </nav>
      <footer>
        <span className="meta grow">Arrow keys step through it, Esc ends it, T starts it again.</span>
        <button className="btn ghost small" disabled={at === 0} onClick={() => onAt(at - 1)}>Back</button>
        <button ref={next} className="btn primary small" onClick={() => (last ? onEnd() : onAt(at + 1))}>{last ? 'Start using the map' : 'Next'}</button>
      </footer>
    </section>
  );
}

const KIND_WORD: Record<Line['kind'], string> = { open: 'opened', ask: 'asked', answer: 'answered', context: 'context', result: 'reported', fetch: 'fetched', now: 'now' };
const BRANCH: Record<Branch['state'], string> = { root: 'started it', waiting: 'waits its turn', asked: 'was asked', working: 'at work', answered: 'answered', 'left-out': 'left out' };
const STATE: Record<Subtree['state'], string> = { gathering: 'choosing panes', working: 'at work', reporting: 'reporting', done: 'done', failed: 'failed', cancelled: 'cancelled' };

/** A process told as a story: who asked whom and what came back, a line at a time, lit on the map as it goes. */
export function Story({ root, tree, lines, at, playing, onAt, onPlay, onClose, onTalk, name }: {
  root: Subtree; tree: Branch[]; lines: Line[]; at: number; playing: boolean; onAt(i: number): void; onPlay(p: boolean): void; onClose(): void; onTalk(): void; name(part: string): string;
}) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // Newer browsers answer scrolling with a promise: never hand that to React as a cleanup.
    void list.current?.querySelector('.is-now')?.scrollIntoView({ block: 'nearest' });
  }, [at]);
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus({ preventScroll: true });
  }, []);
  return (
    <section className="node center-node narrator story" data-center="" data-home="" tabIndex={-1} aria-label={`Process ${root.number}, told as a story`}>
      <header>
        <span className="eyebrow"><Icon name="handoff" size={14} />Process {lines[at]?.process ?? root.number}</span>
        <span className={`meta state-${root.state}`}>{lines[at] && lines[at]!.process !== root.number ? `inside process ${root.number}` : STATE[root.state]}</span>
        <button ref={close} className="btn ghost small" onClick={onClose}>Close</button>
      </header>
      <div className="narr-body">
        <h2>{lines.find((l) => l.kind === 'open' && l.subtree === lines[at]?.subtree)?.quote ?? root.goal}</h2>
        <ul className="story-tree" aria-label="The panes in it">
          {tree.map((b, i) => {
            const line = lines[at];
            // The pane that opened a smaller process speaks in it too: from its own row.
            const opens = tree[i + 1] && tree[i + 1]!.depth === b.depth + 1 && tree[i + 1]!.subtree !== b.subtree ? tree[i + 1]!.subtree : null;
            const hot = line && (line.subtree === b.subtree || line.subtree === opens) && (b.part === line.from || b.part === line.to) && b.state !== 'left-out';
            return (
              <li key={`${b.subtree}:${b.part}:${i}`} className={`${b.state} ${hot ? 'hot' : ''}`} style={{ paddingInlineStart: b.depth * 22 }} title={b.state === 'root' ? undefined : b.why}>
                {b.depth > 0 && <span className="twig" aria-hidden="true" />}
                <b className="pname">{name(b.part)}</b>
                <span className="st">{BRANCH[b.state]}</span>
                {b.state === 'left-out' && reasonOf(b.why) && <span className="why">{reasonOf(b.why)}</span>}
              </li>
            );
          })}
        </ul>
        <h3 className="about-h">What passed</h3>
        <ol className="story-lines" ref={list}>
          {lines.map((l, i) => (
            <li key={l.id} className={`k-${l.kind} ${i === at ? 'is-now' : i < at ? 'is-past' : 'is-later'}`} style={{ marginInlineStart: l.depth * 22 }} aria-current={i === at ? 'step' : undefined}>
              <button className="story-line" onClick={() => onAt(i)} tabIndex={i === at ? 0 : -1}>
                <span className="sl-kind">{l.n !== null && <i className="sl-n" aria-label={`Step ${l.n}`}>{l.n}</i>}<span aria-hidden="true">{KIND_WORD[l.kind]}</span>{l.process !== root.number && <span className="sl-in">in {l.process}</span>}</span>
                <span className="sl-said">
                  <Said words={l.words} name={name} />
                  {l.quote && <q>{l.quote}</q>}
                </span>
              </button>
              {l.leftOut.length > 0 && i <= at && (
                <ul className="story-out" aria-label="Left out">
                  {l.leftOut.map((m) => <li key={m.part}><b className="pname">{name(m.part)}</b> left out{reasonOf(m.why) ? `: ${reasonOf(m.why)}` : ''}</li>)}
                </ul>
              )}
            </li>
          ))}
        </ol>
      </div>
      <footer>
        <button className="btn ghost small" disabled={at === 0} onClick={() => onAt(at - 1)} aria-label="The line before">Back</button>
        <button className="btn ghost small" onClick={() => onPlay(!playing)}>{playing ? 'Pause' : at >= lines.length - 1 ? 'Tell it again' : 'Go on telling'}</button>
        <button className="btn ghost small" disabled={at >= lines.length - 1} onClick={() => onAt(at + 1)} aria-label="The next line">Next</button>
        <span className="grow" />
        <button className="btn primary small" onClick={onTalk}>Talk to {name(root.rootPart)}</button>
      </footer>
    </section>
  );
}
