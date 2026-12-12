import { useMemo, useState, type FormEvent } from 'react';
import type { GalaxyInfo, GraphNode } from '@cic/protocol';
import { useAgents } from '../agents/store';
import { galaxyName } from './model';

export interface RefactorProposal {
  node: GraphNode;
  galaxy: GalaxyInfo;
  members: GraphNode[];
}

/**
 * A snippet was Alt+dragged onto another galaxy: turn that into a precise
 * refactor task for an agent. The agent moves the code in its own worktree,
 * checks run, and you approve the diff in Reports before anything ships.
 */
export function RefactorDialog({ proposal, onClose }: { proposal: RefactorProposal; onClose: () => void }) {
  const allPanes = useAgents((s) => s.panes);
  const agents = useMemo(() => allPanes.filter((p) => p.status === 'running' && p.role === 'worker' && p.agent !== 'shell'), [allPanes]);
  const { node, galaxy, members } = proposal;
  // Where the target galaxy's code lives: its most common files.
  const targetFiles = useMemo(() => {
    const count = new Map<string, number>();
    for (const m of members) count.set(m.file, (count.get(m.file) ?? 0) + 1);
    return [...count].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([f]) => f);
  }, [members]);
  const name = node.qualifiedName.replace(/^#(block|section):/, '');
  const [target, setTarget] = useState(agents[0]?.id ?? '');
  const [notes, setNotes] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const body =
      `Move \`${name}\` (${node.file}:${node.startLine + 1}-${node.endLine + 1}) into the part of the codebase around ${galaxyName(galaxy)} ` +
      `(${galaxy.area}). Likely destination files: ${targetFiles.join(', ')}.\n` +
      `- Relocate the code; do not change its behaviour.\n` +
      `- Update every import and reference (use cic_neighbors / cic_impact on the snippet to find them).\n` +
      `- Run cic_checks_run until everything passes, then cic_task_complete.` +
      (notes.trim() ? `\nNotes: ${notes.trim()}` : '');
    const hub = members.reduce((best, m) => (m.degIn + m.degOut > best.degIn + best.degOut ? m : best), members[0]!);
    const task = await useAgents.getState().createTask({
      title: `Move ${name} into ${galaxy.area}`,
      body,
      snippetIds: [node.id, hub.id],
      ...(target ? { paneId: target } : {}),
    });
    setBusy(false);
    if (task) onClose();
  }

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <form className="modal task-dialog" onClick={(e) => e.stopPropagation()} onSubmit={submit}>
        <h2>Move code</h2>
        <p className="small">
          Move <b>{name}</b> <span className="mono muted">({node.file})</span> into <b>{galaxyName(galaxy)}</b>{' '}
          <span className="muted">({galaxy.size} snippets, mostly in {galaxy.area})</span>.
        </p>
        <p className="muted small">Likely destination: <span className="mono">{targetFiles.join(', ')}</span></p>
        <textarea className="input" rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Anything the agent should know (optional)" />
        <label className="small muted">
          Agent{' '}
          <select className="input" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="">nobody yet (queue it)</option>
            {agents.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
        </label>
        <p className="hint">The agent works in its own worktree; checks run when it finishes and you approve the diff in Reports.</p>
        <div className="row">
          <span className="grow" />
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy}>{target ? 'Send to agent' : 'Add to board'}</button>
        </div>
      </form>
    </div>
  );
}
