import { useState, type FormEvent } from 'react';
import { Dialog } from '../ui/Dialog';
import { usePartChoices } from './PartSelect';
import { useAgents } from './store';

const BOARD = '//board';

/** Describe a task, and optionally hand it to the agent of a part. */
export function TaskDialog({ title: typed = '', onClose }: { title?: string; onClose: () => void }) {
  const choices = usePartChoices(useAgents((s) => s.projectId));
  const [target, setTarget] = useState(BOARD);
  const [title, setTitle] = useState(typed);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { createTask, handOff } = useAgents.getState();
    const done = target === BOARD ? await createTask({ title: title.trim(), body: body.trim() }) : await handOff({ from: null, to: target, work: title.trim(), note: body.trim() });
    setBusy(false);
    if (done) onClose();
  }

  return (
    <Dialog title="New task" onClose={onClose} keepOnBackdrop>
      <form onSubmit={submit}>
        <label className="field">
          <span className="label">What should happen?</span>
          <input className="input" data-autofocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Split this into two modules" />
        </label>
        <label className="field">
          <span className="label">Details (optional)</span>
          <textarea className="input" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What to keep, what counts as done" />
        </label>
        <label className="field">
          <span className="label">Who does it?</span>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value={BOARD}>Nobody yet, keep it on the board</option>
            {choices.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <div className="dialog-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim()}>{busy ? 'Saving…' : target === BOARD ? 'Add to board' : 'Send to agent'}</button>
        </div>
      </form>
    </Dialog>
  );
}
