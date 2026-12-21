import { Suspense, lazy, useEffect, useState } from 'react';
import { useApp, type Page } from '../store';
import { useAgents, wireAgentEvents } from '../agents/store';
import { TaskBoard } from '../agents/TaskBoard';
import { ErrorBanner } from './ErrorBanner';
import { TrustBanner } from './Trust';
import { PresenceBar } from '../team/PresenceBar';
import { BranchMenu } from './BranchMenu';
import { CommandPalette } from './CommandPalette';
import { Icon, Mark, type IconName } from '../ui/Icon';
import { Guard } from '../ui/Guard';
import { Menu } from '../ui/Menu';
import { useNeedsYou } from '../universe/level';
import { Announcer } from '../agents/Announcer';
import { partName } from '../universe/HandoffDialog';

// Loaded when first shown, so signing in over a slow connection doesn't wait for the graph and terminal code.
const UniversePage = lazy(() => import('../universe/UniversePage').then((m) => ({ default: m.UniversePage })));
const ReportsPage = lazy(() => import('../review/ReportsPage').then((m) => ({ default: m.ReportsPage })));
const SettingsPage = lazy(() => import('../review/SettingsPage').then((m) => ({ default: m.SettingsPage })));
const SkillsPage = lazy(() => import('../skills/SkillsPage').then((m) => ({ default: m.SkillsPage })));
const TeamPage = lazy(() => import('../team/TeamPage').then((m) => ({ default: m.TeamPage })));

export const PAGES: { id: Page; label: string; icon: IconName }[] = [
  { id: 'universe', label: 'Universe', icon: 'terminal' },
  { id: 'tasks', label: 'Tasks', icon: 'tasks' },
  { id: 'reports', label: 'Reports', icon: 'reports' },
  { id: 'skills', label: 'Skills', icon: 'skills' },
  { id: 'settings', label: 'Settings', icon: 'settings' },
  { id: 'team', label: 'Team', icon: 'team' },
];

/** The three you need while working. The others are a click further away, so the bar stays quiet. */
const MAIN: Page[] = ['universe', 'tasks', 'reports'];
const HINTS: Partial<Record<Page, string>> = { skills: 'Instructions agents follow', settings: 'Agents, checks and GitHub', team: 'People, invites and sharing' };

export function Shell() {
  const page = useApp((s) => s.page);
  const status = useApp((s) => s.status);
  const project = useApp((s) => s.projects.find((p) => p.id === s.currentProjectId) ?? null);
  const index = useApp((s) => (s.currentProjectId ? s.indexStatus[s.currentProjectId] : undefined));
  const toReview = useAgents((s) => s.tasks.filter((t) => t.status === 'verifying').length);
  const asking = useNeedsYou();
  const { setPage, closeProject } = useApp.getState();
  const [palette, setPalette] = useState(false);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      // In a terminal Ctrl+K belongs to the program running there.
      const inTerminal = e.target instanceof HTMLElement && e.target.closest('.xterm') !== null;
      if (mod && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k' && !inTerminal) {
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  // The window's name says where you are: it is read out first, and tells tabs apart.
  const part = useApp((s) => s.part);
  useEffect(() => {
    const place = page === 'universe' ? partName(part, '') : PAGES.find((p) => p.id === page)?.label;
    document.title = [place, project?.name, 'CIC'].filter(Boolean).join(' · ');
  }, [page, part, project?.name]);

  const projectId = project?.id;
  useEffect(() => {
    if (!projectId) return;
    wireAgentEvents();
    void useAgents.getState().load(projectId);
  }, [projectId]);

  return (
    <div className="shell">
      <header className="topbar">
        <button className="brand-btn" onClick={closeProject} title="All projects" aria-label="All projects">
          <Mark />
        </button>
        <span className="project-title clip" title={project?.root}>{project?.name ?? '…'}</span>
        {project && <BranchMenu project={project} />}
        <nav className="tabs" aria-label="Pages">
          {PAGES.filter((p) => MAIN.includes(p.id) || p.id === page).map((p) => (
            <button key={p.id} className="tab" aria-current={page === p.id ? 'page' : undefined} aria-label={p.id === 'reports' && toReview > 0 ? `${p.label}, ${toReview} waiting for your review` : p.label} title={p.label} onClick={() => setPage(p.id)}>
              <Icon name={p.icon} />
              <span className="word">{p.label}</span>
              {p.id === 'reports' && toReview > 0 && <span className="n" title={`${toReview} finished, waiting for your review`}>{toReview}</span>}
            </button>
          ))}
          <Menu name="More pages" className="tab icon-tab" label={<Icon name="more" />} items={PAGES.filter((p) => !MAIN.includes(p.id)).map((p) => ({ label: p.label, hint: HINTS[p.id]!, onSelect: () => setPage(p.id) }))} />
        </nav>
        <span className="grow" />
        {asking.length > 0 && page !== 'universe' && (
          <button className="btn small needs-you" onClick={() => useAgents.getState().show(asking[0]!.id)} aria-label={asking.length === 1 ? 'An agent needs you' : `${asking.length} agents need you`}><Icon name="alert" size={14} /> <span className="word">{asking.length === 1 ? 'An agent needs you' : `${asking.length} agents need you`}</span></button>
        )}
        <PresenceBar />
        <button className="btn small find" onClick={() => setPalette(true)} aria-label="Go to a part, snippet, agent or page" title="Go to… (Ctrl+K)">
          <Icon name="search" />
          <span className="word">Go to…</span>
          <span className="kbd">Ctrl K</span>
        </button>
      </header>
      <ErrorBanner />
      {/* The terminals say it themselves, where the prompt would be: once is enough. */}
      {project && page !== 'universe' && <TrustBanner project={project} />}
      <main className="workspace">
        <section className="stage" tabIndex={-1} data-home="page" aria-label={PAGES.find((p) => p.id === page)?.label}>
          <Guard key={`${page}:${project?.id}`} what={PAGES.find((p) => p.id === page)?.label ?? 'This page'}>
          <Suspense fallback={<div className="skeleton" role="status" aria-label="Loading"><i style={{ width: '30%' }} /><i style={{ width: '70%' }} /><i style={{ width: '55%' }} /></div>}>
            {page === 'team' ? (
              <TeamPage />
            ) : !project ? null : page === 'universe' ? (
              <UniversePage key={project.id} project={project} />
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
      </main>
      <StatusLine status={status} index={index} />
      <Announcer />
      {palette && project && <CommandPalette projectId={project.id} onClose={() => setPalette(false)} />}
    </div>
  );
}

/** Only there when there is something to say: the connection is gone, or the code is being read. */
function StatusLine({ status, index }: { status: ReturnType<typeof useApp.getState>['status']; index: ReturnType<typeof useApp.getState>['indexStatus'][string] | undefined }) {
  const words =
    status === 'connecting' ? 'Connecting…'
    : status !== 'open' ? 'Connection lost. CIC tries again by itself; your agents keep running.'
    : index?.state === 'indexing' ? (index.phase === 'parse' && index.total ? 'Reading files' : 'Reading the code…')
    : index?.state === 'error' ? `Couldn't read the code: ${index.error}`
    : null;
  return (
    <div className="status-line" role="status">
      {words && <span className={status !== 'open' && status !== 'connecting' || index?.state === 'error' ? 'bad' : ''}>{words}{/* Seen, not said: it changes many times a second. */}{words === 'Reading files' && index && <span aria-hidden="true">, {index.done.toLocaleString()} of {index.total.toLocaleString()}</span>}</span>}
    </div>
  );
}
