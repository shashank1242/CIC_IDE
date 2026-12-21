import { cut, type PartAbout, type PartLevel, type Project, type Subtree } from '@cic/protocol';
import { Icon } from '../ui/Icon';
import { plain, type Relation, type Tiers } from './architecture';
import { sizeOf } from './PartCard';


const and = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? '') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`);
const STATE: Record<string, string> = { waiting: 'waits its turn', asked: 'was asked', working: 'at work', answered: 'answered', 'left-out': 'left out' };

/** The project, or the pane you are at, in words: what it is, how its parts relate, what is going on. */
export function About({ project, level, about, beside, rel, tiers, awake, going, firstVisit, onTour, onNoTour, onGo, onProcess, onTalk, canTalk }: {
  project: Project;
  level: PartLevel;
  about: PartAbout | null;
  /** Among the parts beside it: what it uses and what uses it. */
  beside: { uses: string[]; usedBy: string[] } | null;
  rel: Relation[];
  tiers: Tiers;
  awake: { part: string; state: string }[];
  going: Subtree[];
  firstVisit: boolean;
  onTour(): void;
  onNoTour(): void;
  onGo(part: string): void;
  onProcess(id: string): void;
  onTalk(): void;
  canTalk: boolean;
}) {
  const label = (id: string) => level.children.find((c) => c.id === id)?.label ?? id;
  const words = (id: string) => plain(about?.children.find((a) => a.part === id)?.words ?? '') || null;
  const origin = level.part.id === '';
  const main = tiers.rows.flat();
  const strong = rel.filter((r) => !r.weak);
  // What the most rely on: the place to start reading.
  const weight = (id: string) => strong.filter((r) => r.to === id).reduce((a, r) => a + r.weight, 0);
  // Only when something relies on it: otherwise there is no place to start from.
  const start = [...main].sort((a, b) => weight(b) - weight(a)).find((id) => weight(id) > 0);
  const used = main.filter((id) => strong.some((r) => r.to === id)).sort((a, b) => weight(b) - weight(a));
  const asking = awake.filter((a) => a.state === 'asking').map((a) => label(a.part));
  const working = awake.filter((a) => a.state === 'working').map((a) => label(a.part));
  const idle = awake.filter((a) => a.state === 'ready' || a.state === 'starting').map((a) => label(a.part));
  const mine = going.filter((s) => s.rootPart === level.part.id || s.members.some((m) => m.part === level.part.id || m.part.startsWith(`${level.part.id}/`)));

  return (
    <section className="node center-node about-panel" data-part={level.part.id} data-center="" data-home="" tabIndex={-1} aria-label={origin ? `${project.name} in one minute` : `About ${level.part.label}`}>
      <div className="about-body">
        {origin ? (
          <>
            <h2>{project.name} in one minute</h2>
            {about?.here.words && plain(about.here.words) && <p className="about-says">{cut(plain(about.here.words), 220)}</p>}
            {firstVisit && main.length > 0 && (
              <div className="tour-ask" role="note">
                <p>New here? CIC can show you around: what each part is and how they fit, a stop at a time.</p>
                <div className="row">
                  <button className="btn primary small" onClick={onTour}>Show me around</button>
                  <button className="btn ghost small" onClick={onNoTour}>Not now</button>
                </div>
              </div>
            )}
            {start && (
              <div className="start-here">
                <span className="eyebrow">Start here</span>
                <button className="link-part" onClick={() => onGo(start)}><b className="pname">{label(start)}</b></button>
                <p>{words(start) ? `${cut(words(start)!, 140).replace(/[.\s]+$/, '')}. ` : ''}{(() => { const users = strong.filter((r) => r.to === start).map((r) => label(r.from)); return `${and(users)} ${users.length === 1 ? 'relies' : 'rely'} on it: read it first, then what is built on it.`; })()}</p>
              </div>
            )}
            {used.length > 0 && (
              <>
                <h3 className="about-h">How the parts relate</h3>
                <ul className="about-list">
                  {used.slice(0, 6).map((id) => {
                    const users = strong.filter((r) => r.to === id).map((r) => label(r.from));
                    return <li key={id}>{and(users)} {users.length === 1 ? 'uses' : 'use'} <b>{label(id)}</b>.</li>;
                  })}
                  {tiers.aside.length > 0 && <li className="muted">{and(tiers.aside.map(label))} {tiers.aside.length === 1 ? 'stands' : 'stand'} on {tiers.aside.length === 1 ? 'its' : 'their'} own.</li>}
                </ul>
              </>
            )}
          </>
        ) : (
          <>
            <h2>{level.part.label} <span className="meta mono">{level.part.path}</span></h2>
            <p className="about-says">{(about?.here.words && plain(about.here.words)) || `It does not say what it is for. ${sizeOf(level.part)}.`}</p>
            {(() => {
              const uses = beside?.uses.length ? beside.uses : (about?.uses ?? []).map((t) => t.label);
              const usedBy = beside?.usedBy.length ? beside.usedBy : (about?.usedBy ?? []).map((t) => t.label);
              if (!uses.length && !usedBy.length) return null;
              return (
                <>
                  <h3 className="about-h">What it connects</h3>
                  <ul className="about-list">
                    {uses.length > 0 && <li>It uses <b>{and(uses.slice(0, 5))}</b>.</li>}
                    {usedBy.length > 0 && <li><b>{and(usedBy.slice(0, 5))}</b> {usedBy.length === 1 ? 'uses' : 'use'} it.</li>}
                  </ul>
                </>
              );
            })()}
            {level.children.length > 0 && <p className="meta">Inside: {level.children.slice(0, 8).map((c) => c.label).join(', ')}{level.children.length > 8 ? ` and ${level.children.length - 8} more` : ''}. {sizeOf(level.part)}.</p>}
          </>
        )}
        <h3 className="about-h">{origin ? 'Right now' : 'Its processes'}</h3>
        <ul className="about-list">
          {origin && asking.length > 0 && <li className="needs"><b>{and(asking)}</b> {asking.length === 1 ? 'needs' : 'need'} you.</li>}
          {origin && working.length > 0 && <li>{and(working)} {working.length === 1 ? 'has an agent' : 'have agents'} at work.</li>}
          {origin && idle.length > 0 && <li>{and(idle)} {idle.length === 1 ? 'has an agent' : 'have agents'} awake and ready for you.</li>}
          {(origin ? going : mine).map((s) => {
            const m = s.members.find((x) => x.part === level.part.id) ?? s.members.find((x) => x.part.startsWith(`${level.part.id}/`) && x.state !== 'left-out');
            return (
              <li key={s.id} className={`proc-row ${going.some((x) => x.id === s.parent) ? 'nested' : ''}`}>
                <button className="process" onClick={() => onProcess(s.id)}><span className="num">{s.number}</span><span className="clip">{s.goal}</span></button>
                {!origin && s.rootPart === level.part.id && <span className="meta"> opened it</span>}
                {!origin && s.rootPart !== level.part.id && m && <span className="meta"> {m.part !== level.part.id ? `${m.part.slice(level.part.id.length + 1)} ` : ''}{STATE[m.state]}{m.ask ? `: ${cut(m.ask, 90)}` : ''}</span>}
              </li>
            );
          })}
          {(origin ? !going.length && !awake.length : !mine.length) && <li className="muted">{origin ? 'Nothing is running. Every agent sleeps until someone gives it work.' : 'None now.'}</li>}
        </ul>
      </div>
      <footer className="about-foot">
        {!firstVisit && origin && <button className="btn ghost small" onClick={onTour}><Icon name="home" size={14} /> Tour (T)</button>}
        <span className="grow" />
        {canTalk && <button className="btn primary small" onClick={onTalk}>Talk to its agent</button>}
      </footer>
    </section>
  );
}
