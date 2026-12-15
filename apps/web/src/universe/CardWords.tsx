import { changeWords, needsPerson, standWord, type Strand } from '@cic/protocol';
import { Fit } from '../ui/Fit';

/** A knot on the thread: its shape says how the work stands, so it reads without colour. */
export const Knot = ({ s }: { s: Strand }) => <i className={`knot ${needsPerson(s) ? 'needs' : s.stand}`} aria-hidden="true" />;

/** What to say about a piece of work in one breath: what is wrong with it if something is, else what it is. */
export const gistOf = (s: Strand): string =>
  (s.stand === 'changes' || s.stand === 'lost' ? s.said : null) || s.title || s.said || (s.proof ? changeWords(s.proof) : '');

/** The end of the thread, on a sleeping terminal's card. */
export function CardTip({ strand, more, word, news }: { strand: Strand; more: number; word: string | null; news: boolean }) {
  return (
    <div className={`tip ${needsPerson(strand) ? 'needs' : ''} ${news ? 'news' : ''}`}>
      <p className="tip-word"><Knot s={strand} /><span className="clip">{word ?? standWord(strand)}</span>{more > 0 && <span className="meta">+{more} more</span>}</p>
      <Fit className="tip-gist" text={gistOf(strand)} />
    </div>
  );
}
