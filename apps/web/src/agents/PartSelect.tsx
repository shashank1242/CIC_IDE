import { useEffect, useState } from 'react';
import { loadLevel } from '../universe/level';
import { useAgents } from './store';

/** The parts worth offering for a task: the Origin, the main parts, and wherever an agent is awake. */
export function usePartChoices(projectId: string | null): { id: string; label: string }[] {
  const [main, setMain] = useState<{ id: string; label: string }[]>([]);
  const panes = useAgents((s) => s.panes);
  useEffect(() => {
    let cancelled = false;
    if (projectId) loadLevel(projectId, '').then((l) => !cancelled && setMain(l.children.filter((c) => c.kind !== 'group').map((c) => ({ id: c.id, label: c.label }))), () => undefined);
    return () => {
      cancelled = true;
    };
  }, [projectId]);
  const seen = new Set(['', ...main.map((m) => m.id)]);
  const awake = panes.filter((p) => p.status === 'running' && p.role === 'worker' && p.agent !== 'shell' && !seen.has(p.part) && seen.add(p.part));
  return [{ id: '', label: 'Origin' }, ...main, ...awake.map((p) => ({ id: p.part, label: p.part.replace(/#[0-9a-f]{16}$/, '') }))];
}
