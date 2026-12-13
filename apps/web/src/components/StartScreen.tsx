import { Suspense, lazy, useEffect, useState, type FormEvent } from 'react';
import type { MethodResult } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { ErrorBanner } from './ErrorBanner';
import { FolderBrowser } from './FolderBrowser';
import { PresenceBar } from '../team/PresenceBar';
import { Icon, Mark } from '../ui/Icon';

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
  const { openProject, removeProject } = useApp.getState();
  const [teamOpen, setTeamOpen] = useState(false);
  const projects = [...all].sort((a, b) => (b.lastOpenedAt ?? b.addedAt) - (a.lastOpenedAt ?? a.addedAt));
  const first = projects.length === 0;

  return (
    <div className="page">
      <main className="start">
        <header className="start-head">
          <Mark size={24} />
          <h1>CIC</h1>
          <span className="grow" />
          {status !== 'open' && <span className="meta row" role="status"><i className={`dot ${status}`} />{status === 'connecting' ? 'Connecting…' : 'Disconnected, retrying…'}</span>}
          <PresenceBar />
          <button className="btn ghost" onClick={() => setTeamOpen(true)}><Icon name="team" /> Team</button>
        </header>
        {teamOpen && (
          <div className="team-overlay">
            <Suspense fallback={null}><TeamPage onClose={() => setTeamOpen(false)} /></Suspense>
          </div>
        )}
        <ErrorBanner />
        {first ? (
          <>
            <div className="intro">
              <h2>See your whole codebase, and put agents to work in it</h2>
              <p>Open a project and CIC draws it as a map: every function, class and style is a point, linked to what it uses. Then hand pieces of it to Claude Code, Codex or other agents, and review exactly what they changed.</p>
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
                    <button className="btn ghost small icon-only" aria-label={`Remove ${p.name} from this list`} title="Remove from this list (the files stay where they are)" onClick={() => removeProject(p.id)}>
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
    </div>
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
                  {clone.percent !== null && <span>{clone.percent}%</span>}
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
