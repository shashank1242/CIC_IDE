import { useMemo, useState, type FormEvent } from 'react';
import type { Pane } from '@cic/protocol';
import { Dialog } from '../ui/Dialog';
import { useAgents, type DraggedSnippets } from './store';

/** Describe a task, about some snippets or none, and optionally hand it to an agent. */
export function TaskDialog({ pane, snippets, title: typed = '', onClose }: { pane: Pane | null; snippets?: DraggedSnippets; title?: string; onClose: () => void }) {
  // Select the stable array and derive from it: a selector returning a new array every
  // time makes zustand re-render forever (React error #185).
  const allPanes = useAgents((s) => s.panes);
  // Only agents take tasks: a plain shell would run the text as commands.
  const panes = useMemo(() => allPanes.filter((p) => p.status === 'running' && p.agent !== 'shell'), [allPanes]);
  const [target, setTarget] = useState(pane?.id ?? '');
  const [title, setTitle] = useState(typed);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const task = await useAgents.getState().createTask({
      title: title.trim(),
      body: body.trim(),
      ...(snippets ? { snippetIds: snippets.ids } : {}),
      ...(target ? { paneId: target } : {}),
    });
    setBusy(false);
    if (task) onClose();
  }

  return (
    <Dialog title="New task" onClose={onClose} keepOnBackdrop>
      <form onSubmit={submit}>
        {snippets && (
          <div className="field">
            <span className="label">About</span>
            <div className="chips">
              {snippets.labels.map((l, i) => <span key={snippets.ids[i]} className="chip"><span className="clip">{l}</span></span>)}
            </div>
          </div>
        )}
        <label className="field">
          <span className="label">What should happen?</span>
          <input className="input" data-autofocus value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} placeholder={snippets?.labels.length === 1 ? `e.g. Make ${snippets.labels[0]} easier to test` : 'e.g. Split this into two modules'} />
        </label>
        <label className="field">
          <span className="label">Details (optional)</span>
          <textarea className="input" rows={5} value={body} onChange={(e) => setBody(e.target.value)} placeholder="What to keep, what counts as done" />
        </label>
        <label className="field">
          <span className="label">Agent</span>
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">Nobody yet, keep it on the board</option>
            {panes.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <div className="dialog-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !title.trim()}>{busy ? 'Saving…' : target ? 'Send to agent' : 'Add to board'}</button>
        </div>
      </form>
    </Dialog>
  );
}
