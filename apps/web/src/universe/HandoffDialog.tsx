import { useState, type FormEvent } from 'react';
import { partSnippet, type Handoff, type PartLevel } from '@cic/protocol';
import { useAgents } from '../agents/store';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { waitingWord } from './PartCard';

export const partName = (id: string | null, project: string) => (id === null ? 'You' : id === '' ? 'Origin' : id === project ? project : shortName(id));
/** "apps/server/src/a.ts#…" is "a.ts"; a folder is its last two steps when the last one says little. */
function shortName(id: string): string {
  const steps = id.replace(/#[0-9a-f]{16}$/, '').replace(/\/\/.*$/, '').split('/');
  const last = steps.at(-1)!;
  return /^(src|lib|tests?)$/.test(last) && steps.length > 1 ? steps.slice(-2).join('/') : last;
}

interface Props {
  level: PartLevel;
  from: string;
  to: string | null;
  onClose(): void;
}

/** Hand work, or only what an agent knows, from one terminal to another. */
export function HandoffDialog({ level, from, to: given, onClose }: Props) {
  const panes = useAgents((s) => s.panes);
  const profiles = useAgents((s) => s.profiles);
  const labels = new Map([...level.trail.map((t) => [t.id, t.label] as const), [level.part.id, level.part.label] as const, ...level.children.map((c) => [c.id, c.label] as const)]);
  const name = (id: string) => labels.get(id) ?? partName(id, '');
  const awake = panes.filter((p) => p.status === 'running' && p.role === 'worker' && p.agent !== 'shell');
  // Near first, then whoever is awake elsewhere.
  const targets = [...new Set([...level.children.filter((c) => c.kind !== 'group').map((c) => c.id), level.part.id, ...level.trail.map((t) => t.id), ...awake.map((p) => p.part)])].filter((id) => id !== from && !id.includes('//'));
  const [to, setTo] = useState(given ?? [...level.children].sort((a, b) => b.snippets - a.snippets).find((c) => targets.includes(c.id))?.id ?? targets[0] ?? '');
  const [work, setWork] = useState('');
  const [note, setNote] = useState('');
  const source = awake.filter((p) => p.part === from).at(-1);
  const canAsk = Boolean(source?.spoken && profiles.find((p) => p.id === source.agent)?.cicTools);
  const [ask, setAsk] = useState(canAsk);
  const [busy, setBusy] = useState(false);
  const snippet = level.children.find((c) => c.id === from)?.snippet ?? (level.part.id === from ? level.part.snippet : null);
  const isWork = work.trim() !== '';

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const id = partSnippet(from);
    const h = await useAgents.getState().handOff({ from, to, work: work.trim(), note: note.trim(), ...(id ? { snippetIds: [id] } : {}), ...(canAsk && ask ? { ask: true } : {}) });
    setBusy(false);
    if (h) onClose();
  }

  return (
    <Dialog title="Hand off" onClose={onClose} keepOnBackdrop>
      <form onSubmit={submit}>
        <div className="from-to">
          <span className="stop-name">{name(from)}</span>
          <Icon name="right" />
          <select className="input" aria-label="Hand to" value={to} onChange={(e) => setTo(e.target.value)}>
            {targets.map((id) => <option key={id} value={id}>{name(id)}</option>)}
          </select>
        </div>
        <label className="field">
          <span className="label">What should {name(to)} do?</span>
          <input className="input" data-autofocus maxLength={200} value={work} onChange={(e) => setWork(e.target.value)} placeholder="Leave empty to only share what is known" />
        </label>
        {snippet && !work && (
          <div className="chips">
            <button type="button" className="chip" onClick={() => setWork(`Move ${snippet.name} here from ${snippet.file}, update every import, and keep its behaviour`.slice(0, 200))}>Move this code there</button>
          </div>
        )}
        <label className="field">
          <span className="label">Anything to add? (optional)</span>
          <textarea className="input" rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
        </label>
        {canAsk && (
          <label className="check">
            <input type="checkbox" checked={ask} onChange={(e) => setAsk(e.target.checked)} />
            Let {name(from)} write down what it knows first
          </label>
        )}
        <p className="hint">CIC adds what it has on record: the task, the files changed, and the snippets involved.{isWork && !awake.some((p) => p.part === to) ? ` ${name(to)} is asleep and will be woken.` : ''}</p>
        <div className="dialog-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !targets.length || (!isWork && !note.trim() && !(canAsk && ask))}>{isWork ? 'Hand over the work' : 'Share it'}</button>
        </div>
      </form>
    </Dialog>
  );
}

const WHAT: Record<Handoff['kind'], string> = { work: 'Work', context: 'Shared', result: 'Result' };

/** Everything that was handed over lately, and what it said. */
export function HandoffLog({ open: first, onGo, onClose }: { open: string | null; onGo: (part: string) => void; onClose: () => void }) {
  const handoffs = useAgents((s) => s.handoffs);
  const [open, setOpen] = useState(first);
  const act = useAgents.getState().handoffAct;
  return (
    <Dialog title="Handoffs" className="log" onClose={onClose}>
      {handoffs.length === 0 && <p className="hint">Nothing has been handed over yet. Drag one terminal onto another, or ask the Origin for something big.</p>}
      <ul className="log-list">
        {[...handoffs].reverse().map((h) => (
          <li key={h.id}>
            <details open={open === h.id} onToggle={(e) => (e.currentTarget.open ? setOpen(h.id) : open === h.id && setOpen(null))}>
              <summary>
                <Icon name="right" size={12} />
                <span className="log-way">{partName(h.fromPart, '')} <Icon name="right" size={12} /> {partName(h.toPart, '')}</span>
                <span className="clip">{h.title || 'Shared what it knows'}</span>
                <span className={`meta ${h.state === 'failed' ? 'bad' : ''}`}>{waitingWord(h)}</span>
              </summary>
              <div className="log-body">
                <span className="meta">{WHAT[h.kind]}, {new Date(h.createdAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</span>
                {h.context ? <p className="said">{h.context}</p> : <p className="muted">Nothing was added in words.</p>}
                {h.state === 'failed' && h.reason && <p className="bad">{h.reason}</p>}
                <div className="row wrap">
                  <button className="btn small" onClick={() => onGo(h.toPart)}>Go to {partName(h.toPart, '')}</button>
                  {(h.state === 'queued' || h.state === 'writing' || h.state === 'failed') && <button className="btn small" onClick={() => void act('handoffs.now', h.id)}>{h.state === 'failed' ? 'Send again' : 'Send now'}</button>}
                  {(h.state === 'queued' || h.state === 'writing' || (h.state === 'sending' && h.reason === 'typing')) && <button className="btn ghost small" onClick={() => void act('handoffs.cancel', h.id)}>Cancel it</button>}
                </div>
              </div>
            </details>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}
