import type { PartLevel } from '@cic/protocol';
import { Icon } from '../ui/Icon';
import { People, type Folk } from './PartCard';

interface Props {
  level: PartLevel;
  /** Parts next to this one, in their order on the level above. */
  siblings: { id: string; label: string }[];
  /** Agents that are asking something, anywhere. */
  asking: number;
  onGo(part: string): void;
  /** Teammates by the stop they are at, or nearest to ('' the Origin; this place by its own id). */
  people?: Map<string, Folk[]>;
  onNextAsking(): void;
}

/**
 * The way through the project: a line from the Origin to where you are. Every stop is a terminal you
 * can go back to, and the arrows step to the next one on the same level without going up first.
 */
export function Trail({ level, siblings, asking, onGo, onNextAsking, people }: Props) {
  const at = siblings.findIndex((s) => s.id === level.part.id);
  const step = (by: number) => siblings[(at + by + siblings.length) % siblings.length]!;
  const depth = level.trail.length;
  return (
    <nav className="line" aria-label="Where you are">
      <ol>
        {level.trail.map((t, i) => (
          <li key={t.id} data-stop={t.id}>
            <button className="stop" onClick={() => onGo(t.id)} title={i === depth - 1 ? `Back to ${t.label} (Esc)` : `Back to ${t.label}`}>
              <i aria-hidden="true" /><span className="clip">{t.label}</span>
            </button>
            <People people={people?.get(t.id) ?? []} />
          </li>
        ))}
        {/* Remade for each place, so the light runs up to it every time you arrive. */}
        <li key={`here:${level.part.id}`} className="here" aria-current="location">
          <span className="stop"><i aria-hidden="true" /><span className="clip">{level.part.label}</span></span>
          <People people={people?.get(level.part.id) ?? []} />
        </li>
      </ol>
      {at >= 0 && siblings.length > 1 && (
        <span className="steps">
          <button className="btn ghost small icon-only" onClick={() => onGo(step(-1).id)} aria-label={`Previous: ${step(-1).label}`} title={`${step(-1).label} ([)`}><Icon name="left" size={14} /></button>
          <span className="meta">{at + 1} of {siblings.length}</span>
          <button className="btn ghost small icon-only" onClick={() => onGo(step(1).id)} aria-label={`Next: ${step(1).label}`} title={`${step(1).label} (])`}><Icon name="right" size={14} /></button>
        </span>
      )}
      {asking > 0 && (
        <button className="btn small needs-you" onClick={onNextAsking} title="Go to the next agent waiting for an answer (N)">
          <Icon name="alert" size={14} /> {asking === 1 ? 'An agent needs you' : `${asking} agents need you`}
        </button>
      )}
    </nav>
  );
}
