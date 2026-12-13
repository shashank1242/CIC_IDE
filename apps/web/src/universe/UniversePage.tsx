import { useCallback, useEffect, useState } from 'react';
import { useApp } from '../store';
import { IndexExplorer } from './IndexExplorer';
import { UniverseView } from './UniverseView';
import type { UniverseMode } from './ViewSwitch';

const MODE_KEY = 'cic.universe.mode';

function readMode(): UniverseMode {
  try {
    const m = localStorage.getItem(MODE_KEY);
    return m === '3d' || m === 'list' ? m : '2d';
  } catch {
    return '2d';
  }
}

/** The code: as a map (2D or 3D) or as a list. */
export function UniversePage({ projectId }: { projectId: string }) {
  const [view, set] = useState<UniverseMode>(readMode);
  const goTo = useApp((s) => s.goTo);
  const setView = useCallback((v: UniverseMode) => {
    set(v);
    try {
      localStorage.setItem(MODE_KEY, v);
    } catch {
      /* private mode: the choice just isn't remembered */
    }
  }, []);
  // "Show this snippet" always means on the map.
  useEffect(() => {
    if (goTo) set((v) => (v === 'list' ? '2d' : v));
  }, [goTo]);

  return view === 'list' && !goTo ? (
    <IndexExplorer projectId={projectId} onView={setView} />
  ) : (
    <UniverseView projectId={projectId} mode={view === '3d' ? '3d' : '2d'} onView={setView} />
  );
}
