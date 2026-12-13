import { Suspense, lazy, useEffect, useState } from 'react';
import { useApp, type Page } from '../store';
import { useAgents } from '../agents/store';
import { TaskBoard } from '../agents/TaskBoard';
import { ErrorBanner } from './ErrorBanner';
import { TrustBanner } from './Trust';
import { PresenceBar } from '../team/PresenceBar';
import { BranchMenu } from './BranchMenu';
import { CommandPalette } from './CommandPalette';
import { Icon, Mark, type IconName } from '../ui/Icon';
import { Guard } from '../ui/Guard';
import { Splitter, usePanelWidth } from '../ui/Splitter';

// Loaded when first shown, so signing in over a slow connection doesn't wait for the graph and terminal code.
const UniversePage = lazy(() => import('../universe/UniversePage').then((m) => ({ default: m.UniversePage })));
const AgentDock = lazy(() => import('../agents/AgentDock').then((m) => ({ default: m.AgentDock })));
const ReportsPage = lazy(() => import('../review/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import('../review/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const SkillsPage = lazy(() => import('../skills/SkillsPage').then((m) => ({ default: m.SkillsPage })));
const TeamPage = lazy(() => import('../team/TeamPage').then((m) => ({ default: m.TeamPage })));

export const PAGES: { id: Page; label: string; icon: IconName }[] = [
  { id: 'universe', label: 'Universe', icon: 'universe' },
  { id: 'tasks', label: 'Tasks', icon: 'tasks' },
  { id: 'reports', label: 'Reports', icon: 'reports' },
  { id: 'skills', label: 'Skills', icon: 'skills' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
  { id: 'team', label: 'Team', icon: 'team' },
];

const MIN_DOCK = 320;
const defaultDock = () => Math.max(MIN_DOCK, Math.min(520, innerWidth * 0.34));
const maxDock = () => Math.max(MIN_DOCK, innerWidth - 480);

export function Shell() {
  const page = useApp((s) => s.page);
  const status = useApp((s) => s.status);
  const dock = useApp((s) => s.dock);
  const project = useApp((s) => s.projects.find((p) => p.id === s.currentProjectId) ?? null);
  const index = useApp((s) => (s.currentProjectId ? s.indexStatus[s.currentProjectId] : undefined));
  const toReview = useAgents((s) => s.tasks.filter((t) => t.status === 'verifying').length);
  const waiting = useAgents((s) => s.panes.some((p) => p.status === 'running' && ['question', 'unsure'].includes(s.notices[p.id]?.delivery?.reason ?? '')));
  const { setPage, setDock, closeProject } = useApp.getState();
  const [dockWidth, setDockWidth] = usePanelWidth('cic.dock.width', defaultDock);
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // In a terminal Ctrl+K belongs to the program running there.
      const inTerminal = e.target instanceof HTMLElement && e.target.closest('.xterm') !== null;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k' && !inTerminal) {
        e.preventDefault();
        setPalette(true);
      } else if (e.ctrlKey && e.code === 'Backquote') {
        e.preventDefault();
        e.stopPropagation();
        setDock(!useApp.getState().dock);
      }
    };
    // Capture: the terminal would otherwise swallow Ctrl+` before it gets here.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [setDock]);

  return (
    <div className="shell">
      <header className="topbar">
        <button className="brand-btn" onClick={closeProject} title="All projects" aria-label="All projects">
          <Mark />
        </button>
        <span className="project-title clip" title={project?.root}>{project?.name ?? '…'}</span>
        {project && <BranchMenu project={project} />}
        <nav className="tabs" aria-label="Pages">
          {PAGES.map((p) => (
            <button key={p.id} className="tab" aria-current={page === p.id ? 'page' : undefined} aria-label={p.label} title={p.label} onClick={() => setPage(p.id)}>
              <Icon name={p.icon} />
              <span className="word">{p.label}</span>
              {p.id === 'reports' && toReview > 0 && <span className="n" title={`${toReview} finished, waiting for your review`}>{toReview}</span>}
            </button>
          ))}
        </nav>
        <span className="grow" />
        <PresenceBar />
        <button className="btn small find" onClick={() => setPalette(true)} aria-label="Go to a snippet, page or agent" title="Go to… (Ctrl+K)">
          <Icon name="search" />
          <span className="word">Go to…</span>
          <span className="kbd">Ctrl K</span>
        </button>
        <button className={`btn small icon-only ${dock ? 'on' : ''}`} aria-pressed={dock} aria-label="Agents panel" title={`${dock ? 'Hide' : 'Show'} agents (Ctrl+\`)${waiting ? ': one needs you' : ''}`} onClick={() => setDock(!dock)}>
          <Icon name={waiting && !dock ? 'alert' : 'dock'} className={waiting && !dock ? 'warn-text' : ''} />
        </button>
      </header>
      <ErrorBanner />
      {project && <TrustBanner project={project} />}
      <main className={`workspace ${dock ? '' : 'solo'}`} style={{ '--dock': `min(${dockWidth}px, calc(100vw - 420px))` } as React.CSSProperties}>
        <section className="stage" aria-label={PAGES.find((p) => p.id === page)?.label}>
          <Guard key={`${page}:${project?.id}`} what={PAGES.find((p) => p.id === page)?.label ?? 'This page'}>
          <Suspense fallback={<div className="skeleton" aria-label="Loading"><i style={{ width: '30%' }} /><i style={{ width: '70%' }} /><i style={{ width: '55%' }} /></div>}>
            {page === 'team' ? (
              <TeamPage />
            ) : !project ? null : page === 'universe' ? (
              <UniversePage key={project.id} projectId={project.id} />
            ) : page === 'tasks' ? (
              <TaskBoard projectId={project.id} />
            ) : page === 'reports' ? (
              <ReportsPage projectId={project.id} />
            ) : page === 'skills' ? (
              <SkillsPage projectId={project.id} />
            ) : (
              <SettingsPage projectId={project.id} />
            )}
          </Suspense>
          </Guard>
        </section>
        {/* Hidden, not removed, when closed: the terminals keep running and keep their history. */}
        <aside className="dock" aria-label="Agents">
          <Splitter label="Agents panel width" width={dockWidth} min={MIN_DOCK} max={maxDock} reset={defaultDock} onChange={setDockWidth} />
          <Guard what="The agents panel">
            <Suspense fallback={null}>{project && <AgentDock project={project} />}</Suspense>
          </Guard>
        </aside>
      </main>
      <footer className="statusbar">
        <span className={`dot ${status}`} />
        <span role="status">{status === 'open' ? 'Connected' : status === 'connecting' ? 'Connecting…' : 'Disconnected, retrying…'}</span>
        <IndexBadge index={index} />
        <span className="grow" />
        <span className="mono root clip">{project?.root}</span>
      </footer>
      {palette && project && <CommandPalette projectId={project.id} onClose={() => setPalette(false)} />}
    </div>
  );
}

function IndexBadge({ index }: { index: ReturnType<typeof useApp.getState>['indexStatus'][string] | undefined }) {
  if (!index) return null;
  const dot = <span className="sep">·</span>;
  if (index.state === 'indexing') {
    return <>{dot}<span>{index.phase === 'parse' ? `Reading files ${index.done.toLocaleString()} of ${index.total.toLocaleString()}` : 'Mapping the code…'}</span></>;
  }
  if (index.state === 'error') return <>{dot}<span className="error" title={index.error ?? undefined}>Couldn't read the code: {index.error}</span></>;
  if (index.stats) return <>{dot}<span>{index.stats.snippets.toLocaleString()} snippets, {index.stats.edges.toLocaleString()} links</span></>;
  return null;
}
