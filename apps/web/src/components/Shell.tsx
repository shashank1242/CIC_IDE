import { useState } from 'react';
import { useApp, type Page } from '../store';
import { UniverseView } from '../universe/UniverseView';
import { AgentDock } from '../agents/AgentDock';
import { TaskBoard } from '../agents/TaskBoard';
import { ReportsPage } from '../review/ReportsPage';
import { SettingsPage } from '../review/SettingsPage';
import { SkillsPage } from '../skills/SkillsPage';
import { ErrorBanner } from './ErrorBanner';
import { IndexExplorer } from './IndexExplorer';
import { TrustBanner } from './Trust';
import { TeamPage } from '../team/TeamPage';
import { PresenceBar } from '../team/PresenceBar';
import { BranchMenu } from './BranchMenu';

const PAGES: { id: Page; label: string }[] = [
  { id: 'universe', label: 'Universe' },
  { id: 'tasks', label: 'Tasks' },
  { id: 'reports', label: 'Reports' },
  { id: 'skills', label: 'Skills' },
  { id: 'settings', label: 'Settings' },
  { id: 'team', label: 'Team' },
];

export function Shell() {
  const page = useApp((s) => s.page);
  const status = useApp((s) => s.status);
  const project = useApp((s) => s.projects.find((p) => p.id === s.currentProjectId) ?? null);
  const index = useApp((s) => (s.currentProjectId ? s.indexStatus[s.currentProjectId] : undefined));
  const { setPage, closeProject } = useApp.getState();
  const [view, setView] = useState<'graph' | 'list'>('graph');
  const openSnippet = (id: string) => {
    if (!project) return;
    history.replaceState(null, '', `#/p/${project.id}/n/${id}`);
    setView('graph');
    setPage('universe');
  };

  return (
    <div className="shell">
      <header className="topbar">
        <button className="brand-btn" onClick={closeProject} title="Back to projects">
          CIC
        </button>
        <span className="project-title">{project?.name ?? '…'}</span>
        {project && <BranchMenu project={project} />}
        {project && !project.trusted && <span className="badge warn">untrusted</span>}
        <nav className="tabs">
          {PAGES.map((p) => (
            <button
              key={p.id}
              className={`tab ${page === p.id ? 'active' : ''}`}
              onClick={() => setPage(p.id)}
            >
              {p.label}
            </button>
          ))}
        </nav>
        <PresenceBar />
      </header>
      <ErrorBanner />
      {project && <TrustBanner project={project} />}
      <main className="workspace">
        <section className="stage">
          {page === 'universe' && project ? (
            view === 'graph' ? (
              <UniverseView key={project.id} projectId={project.id} onShowList={() => setView('list')} />
            ) : (
              <IndexExplorer projectId={project.id} onShowGraph={() => setView('graph')} />
            )
          ) : page === 'tasks' && project ? (
            <TaskBoard projectId={project.id} onOpenSnippet={openSnippet} />
          ) : page === 'reports' && project ? (
            <ReportsPage projectId={project.id} onOpenSnippet={openSnippet} />
          ) : page === 'skills' && project ? (
            <SkillsPage projectId={project.id} />
          ) : page === 'settings' && project ? (
            <SettingsPage projectId={project.id} />
          ) : page === 'team' ? (
            <TeamPage />
          ) : (
            <Placeholder page={page} />
          )}
        </section>
        <aside className="dock">{project && <AgentDock project={project} />}</aside>
      </main>
      <footer className="statusbar">
        <span className={`dot ${status}`} /> daemon {status}
        <span className="sep">·</span>
        <IndexBadge index={index} />
        <span className="grow" />
        <span className="mono muted">{project?.root}</span>
      </footer>
    </div>
  );
}

function IndexBadge({ index }: { index: ReturnType<typeof useApp.getState>['indexStatus'][string] | undefined }) {
  if (!index) return null;
  if (index.state === 'indexing') {
    return <span>indexing {index.phase === 'parse' ? `${index.done}/${index.total}` : index.phase}…</span>;
  }
  if (index.state === 'error') return <span className="error">index error</span>;
  if (index.stats) return <span>{index.stats.snippets.toLocaleString()} snippets · {index.stats.edges.toLocaleString()} links</span>;
  return null;
}

function Placeholder({ page }: { page: Page }) {
  return (
    <div className="center muted">
      {page[0]!.toUpperCase() + page.slice(1)}: coming in a later milestone.
    </div>
  );
}
