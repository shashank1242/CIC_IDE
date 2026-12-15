import { useEffect } from 'react';
import type { Project } from '@cic/protocol';
import { useApp } from '../store';
import { IndexExplorer } from './IndexExplorer';
import { Universe } from './Universe';

/** The project: as terminals, or as a plain list of its code. */
export function UniversePage({ project }: { project: Project }) {
  const list = useApp((s) => s.list);
  const setList = useApp((s) => s.setList);
  // Going somewhere, from the list or elsewhere, always means its terminal.
  const part = useApp((s) => s.part);
  useEffect(() => setList(false), [part, setList]);
  return list ? <IndexExplorer projectId={project.id} onTerminals={() => setList(false)} /> : <Universe project={project} onList={() => setList(true)} />;
}
