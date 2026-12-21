import { Suspense, lazy, useEffect, useRef, useState, type FormEvent } from 'react';
import type { MethodResult } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { ErrorBanner } from './ErrorBanner';
import { FolderBrowser } from './FolderBrowser';
import { PresenceBar } from '../team/PresenceBar';
import { Icon, Mark } from '../ui/Icon';
import { Dialog } from '../ui/Dialog';

const TeamPage = lazy(() => import('../team/TeamPage').then((m) => ({ default: m.TeamPage })));

const opened = (t: number | null) => {
  if (!t) return 'Never opened';
  const days = Math.floor((Date.now() - t) / 86_400_000);
  if (days < 1) return new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return days < 7 ? `${days} day${days === 1 ? '' : 's'} ago` : new Date(t).toLocaleDateString([], { dateStyle: 'medium' });
};

export function StartScreen() {
  const all = useApp((s) => s.projects);
  const status = useApp((s) => s.status);
  const { openProject } = useApp.getState();
  const [teamOpen, setTeamOpen] = useState(false);
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const back = useRef(false);
  const projects = [...all].sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt));
  const first = projects.length === 0;
  useEffect(() => {
    document.title = teamOpen ? 'Team · CIC' : 'Projects · CIC';
  }, [teamOpen]);

  // Instead of the projects, not on top of them: what can't be seen must not be reached with Tab either.
  if (teamOpen) {
    return (
      <main className="team-overlay" tabIndex={-1} data-home="" aria-label="Team">
        <Suspense fallback={null}><TeamPage onClose={() => { back.current = true; setTeamOpen(false); }} /></Suspense>
      </main>
    );
  }
  return (
    <div className="page">
      <main className="start" tabIndex={-1} data-home="" aria-label="Projects">
        <header className="start-head">
          <Mark size={24} />
          <h1>CIC</h1>
          <span className="grow" />
          {status !== 'open' && <span className="meta row" role="status"><i className={`dot ${status}`} />{status === 'connecting' ? 'Connecting…' : 'Disconnected, retrying…'}</span>}
          <PresenceBar />
          <button className="btn ghost" autoFocus={back.current} onClick={() => setTeamOpen(true)}><Icon name="team" /> Team</button>
        </header>
        <ErrorBanner />
        {first ? (
          <>
            <div className="intro">
              <h2>See your whole codebase, and put agents to work in it</h2>
              <p>Open a project and each part of it gets a terminal with its own agent, drawn as its own code. Tell the main one what you want: it does the work or hands pieces to the others, and you review exactly what they changed before anything is merged.</p>
            </div>
            <div className="start-add first"><OpenFolder /><Clone /></div>
          </>
        ) : (
          <div className="start-grid">
            <section>
              <h2>Projects</h2>
              <ul className="projects">
                {projects.map((p) => (
                  <li key={p.id}>
                    <button className="project-open" onClick={() => openProject(p.id)}>
                      <span className="project-name"><span className="clip">{p.name}</span>{!p.trusted && <span className="tag" title="CIC only reads this project. Nothing in it runs.">read only</span>}</span>
                      <span className="meta">{opened(p.lastOpenedAt)}</span>
                      <span className="path-end mono meta"><bdi>{p.root}</bdi></span>
                    </button>
                    <button className="btn ghost small icon-only" aria-label={`Remove ${p.name} from this list`} title="Remove from this list (the files stay where they are)" onClick={() => setRemoving({ id: p.id, name: p.name })}>
                      <Icon name="close" size={14} />
                    </button>
                  </li>
                ))}
              </ul>
            </section>
            <div className="start-add"><OpenFolder /><Clone /></div>
          </div>
        )}
      </main>
      {removing && <RemoveProject project={removing} onClose={() => setRemoving(null)} />}
    </div>
  );
}

const list = (names: string[]) => (names.length <= 3 ? names.join(names.length === 2 ? ' and ' : ', ').replace(/, ([^,]*)$/, ' and $1') : `${names.slice(0, 3).join(', ')} and ${names.length - 3} more`);

/** Removing a project stops every agent in it, for everyone: ask first, and name what stops. */
function RemoveProject({ project, onClose }: { project: { id: string; name: string }; onClose: () => void }) {
  const [what, setWhat] = useState<MethodResult<'projects.removal'> | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    connection.request('projects.removal', { id: project.id }).then(setWhat, (e) => setFailed(message(e)));
  }, [project.id]);
  const n = what?.awake.length ?? 0;
  return (
    <Dialog title={`Remove ${project.name} from CIC?`} alert onClose={onClose}>
      {failed ? <p>{failed}</p> : !what ? <p className="muted">Looking at what would stop…</p> : (
        <>
          {n > 0
            ? <p><b>This stops {n === 1 ? 'the agent' : `all ${n} agents`} at work in it, for everyone: {list(what.awake)}.</b> What they were doing is cut off.</p>
            : <p>No agent is awake in it.</p>}
          {what.people.length > 0 && <p>{list(what.people)} {what.people.length === 1 ? 'is' : 'are'} in it right now and will lose it too.</p>}
          <p>
            {what.openTasks > 0 ? `Its ${what.openTasks} open task${what.openTasks === 1 ? '' : 's'}, and everything` : 'Everything'} CIC knows of it (tasks, handoffs, reviews) goes with it.
            {' '}The files stay where they are, and you can open the folder again later.
          </p>
        </>
      )}
      <div className="dialog-foot">
        <button className="btn" data-autofocus onClick={onClose}>Keep it</button>
        <button className="btn danger" disabled={!what} onClick={() => { onClose(); void useApp.getState().removeProject(project.id); }}>
          {n > 0 ? `Stop ${n === 1 ? 'the agent' : `${n} agents`} and remove` : 'Remove'}
        </button>
      </div>
    </Dialog>
  );
}

function OpenFolder() {
  const status = useApp((s) => s.status);
  const [path, setPath] = useState('');
  const [browsing, setBrowsing] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (path.trim()) await useApp.getState().addProject(path.trim());
  }

  return (
    <section>
      <h2>Open a folder</h2>
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span className="label">Where is it?</span>
          <input className="input mono" placeholder="Paste a full path" spellCheck={false} value={path} onChange={(e) => setPath(e.target.value)} />
        </label>
        <div className="row">
          <button className="btn primary" type="submit" disabled={status !== 'open' || !path.trim()}>Open</button>
          <button type="button" className="btn" disabled={status !== 'open'} onClick={() => setBrowsing(true)}><Icon name="folder" /> Browse…</button>
        </div>
      </form>
      <p className="hint">Any folder works, with or without git. CIC only reads it until you trust it.</p>
      {browsing && (
        <FolderBrowser
          initial={path.trim() || null}
          onClose={() => setBrowsing(false)}
          onPick={(p) => {
            setBrowsing(false);
            setPath(p);
            void useApp.getState().addProject(p);
          }}
        />
      )}
    </section>
  );
}

type Preview = MethodResult<'repos.preview'>;

function Clone() {
  const status = useApp((s) => s.status);
  const clone = useApp((s) => s.clone);
  const { startClone, cancelClone, clearClone } = useApp.getState();
  const [url, setUrl] = useState('');
  const [branch, setBranch] = useState('');
  const [submodules, setSubmodules] = useState(false);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  // Live preview of where the repository will go, debounced.
  useEffect(() => {
    setPreview(null);
    setPreviewError(null);
    const u = url.trim();
    if (!u || status !== 'open') return;
    const t = setTimeout(() => {
      connection.request('repos.preview', { url: u }).then(
        (p) => {
          setPreview(p);
          if (p.branch && !branch) setBranch(p.branch);
        },
        (err) => setPreviewError(message(err)),
      );
    }, 250);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [url, status]);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (preview) await startClone(url.trim(), branch, submodules);
  }

  const running = clone?.state === 'running';
  return (
    <section>
      <h2>Clone a repository</h2>
      <form className="stack" onSubmit={submit}>
        <label className="field">
          <span className="label">Address</span>
          <input className="input mono" placeholder="owner/repo, or any git address" spellCheck={false} value={url} disabled={running} onChange={(e) => setUrl(e.target.value)} />
        </label>
        {url.trim() && (
          <div className="row" style={{ alignItems: 'end' }}>
            <label className="field grow">
              <span className="label">Branch (optional)</span>
              <input className="input mono" spellCheck={false} value={branch} disabled={running} onChange={(e) => setBranch(e.target.value)} />
            </label>
            <label className="check">
              <input type="checkbox" checked={submodules} disabled={running} onChange={(e) => setSubmodules(e.target.checked)} />
              With submodules
            </label>
          </div>
        )}
        {previewError && <p className="error small" role="alert">{previewError}</p>}
        {preview && <p className="hint">{preview.exists ? 'Already on this computer, in' : 'Goes into'} <span className="mono">{preview.target}</span></p>}
        {clone && (
          <div className="clone-status small" role="status">
            {clone.state === 'running' && (
              <>
                <div className="row">
                  <span className="grow">{clone.phase}…</span>
                  {/* Not announced at every percent: the phase is. */}
                  {clone.percent !== null && <span aria-hidden="true">{clone.percent}%</span>}
                </div>
                <div className="progress"><div style={{ width: `${clone.percent ?? 5}%` }} /></div>
              </>
            )}
            {clone.state === 'failed' && (
              <>
                <p className="error">{clone.message}</p>
                {clone.hint && <p className="hint">{clone.hint}</p>}
              </>
            )}
            {clone.state === 'done' && <p>Cloned. Opening…</p>}
          </div>
        )}
        <div className="row">
          {running ? (
            <button type="button" className="btn" onClick={() => void cancelClone()}>Cancel</button>
          ) : (
            <>
              <button className="btn primary" type="submit" disabled={status !== 'open' || !preview}>{preview?.exists ? 'Open it' : 'Clone'}</button>
              {clone?.state === 'failed' && <button type="button" className="btn ghost" onClick={clearClone}>Dismiss</button>}
            </>
          )}
        </div>
      </form>
      <p className="hint">Private repositories use the git sign-in you already have. CIC never stores passwords or tokens for them.</p>
    </section>
  );
}
