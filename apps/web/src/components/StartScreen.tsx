import { useEffect, useState, type FormEvent } from 'react';
import type { MethodResult } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { ErrorBanner } from './ErrorBanner';
import { FolderBrowser } from './FolderBrowser';
import { TeamPage } from '../team/TeamPage';
import { PresenceBar } from '../team/PresenceBar';

export function StartScreen() {
  const projects = useApp((s) => s.projects);
  const status = useApp((s) => s.status);
  const { openProject, removeProject } = useApp.getState();
  const [teamOpen, setTeamOpen] = useState(false);

  return (
    <div className="start">
      <header className="start-head">
        <h1 className="brand">CIC</h1>
        <p className="muted">Code as a universe. Agents as your crew.</p>
        <div className="row" style={{ justifyContent: 'center' }}>
          <PresenceBar />
          <button className="btn ghost small" onClick={() => setTeamOpen(true)}>Team &amp; sharing</button>
        </div>
      </header>
      {teamOpen && (
        <div className="team-overlay">
          <TeamPage onClose={() => setTeamOpen(false)} />
        </div>
      )}
      <ErrorBanner />
      <div className="start-grid">
        <OpenFolderCard />
        <CloneCard />
      </div>
      <section className="card">
        <h2>Recent projects</h2>
        {projects.length === 0 ? (
          <p className="muted">No projects yet.</p>
        ) : (
          <ul className="projects">
            {projects.map((p) => (
              <li key={p.id}>
                <button className="project-open" onClick={() => openProject(p.id)}>
                  <span className="project-name">
                    {p.name} {p.source.kind === 'git' && <span className="muted small">· cloned</span>}
                  </span>
                  <span className="mono muted small">{p.root}</span>
                </button>
                {!p.trusted && <span className="badge warn">untrusted</span>}
                <button
                  className="btn ghost small"
                  title="Forget this project (files on disk are not touched)"
                  onClick={() => removeProject(p.id)}
                >
                  Forget
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <footer className="muted small">Daemon: {status}</footer>
    </div>
  );
}

function OpenFolderCard() {
  const status = useApp((s) => s.status);
  const [path, setPath] = useState('');
  const [browsing, setBrowsing] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (path.trim()) await useApp.getState().addProject(path.trim());
  }

  return (
    <section className="card">
      <h2>Open a folder</h2>
      <form className="stack" onSubmit={submit}>
        <input
          className="input mono"
          placeholder="Absolute path, e.g. E:\code\my-repo"
          value={path}
          onChange={(e) => setPath(e.target.value)}
        />
        <div className="row">
          <button type="button" className="btn" disabled={status !== 'open'} onClick={() => setBrowsing(true)}>
            Browse…
          </button>
          <span className="grow" />
          <button className="btn primary" type="submit" disabled={status !== 'open' || !path.trim()}>
            Open
          </button>
        </div>
      </form>
      <p className="hint">Any folder works, git or not. Nothing in it runs until you trust it.</p>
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

function CloneCard() {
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
    <section className="card">
      <h2>Clone a repository</h2>
      <form className="stack" onSubmit={submit}>
        <input
          className="input mono"
          placeholder="owner/repo, https://github.com/…, git@host:org/repo.git"
          value={url}
          disabled={running}
          onChange={(e) => setUrl(e.target.value)}
        />
        <div className="row">
          <input
            className="input mono grow"
            placeholder="branch (optional)"
            value={branch}
            disabled={running}
            onChange={(e) => setBranch(e.target.value)}
          />
          <label className="check small">
            <input type="checkbox" checked={submodules} disabled={running} onChange={(e) => setSubmodules(e.target.checked)} />
            submodules
          </label>
        </div>
        {previewError && <p className="error small">{previewError}</p>}
        {preview && (
          <p className="hint mono">
            {preview.exists ? 'Already on disk: ' : 'Into: '}
            {preview.target}
          </p>
        )}
        {clone && (
          <div className={`clone-status ${clone.state}`}>
            {clone.state === 'running' && (
              <>
                <div className="row small">
                  <span>{clone.phase}…</span>
                  <span className="grow" />
                  {clone.percent !== null && <span>{clone.percent}%</span>}
                </div>
                <div className="progress">
                  <div style={{ width: `${clone.percent ?? 5}%` }} />
                </div>
              </>
            )}
            {clone.state === 'failed' && (
              <>
                <p className="error">{clone.message}</p>
                {clone.hint && <p className="hint">{clone.hint}</p>}
              </>
            )}
            {clone.state === 'done' && <p className="small">Cloned. Opening…</p>}
          </div>
        )}
        <div className="row">
          <span className="grow" />
          {running ? (
            <button type="button" className="btn" onClick={() => void cancelClone()}>Cancel</button>
          ) : (
            <>
              {clone?.state === 'failed' && (
                <button type="button" className="btn ghost" onClick={clearClone}>Dismiss</button>
              )}
              <button className="btn primary" type="submit" disabled={status !== 'open' || !preview}>
                {preview?.exists ? 'Open existing' : 'Clone'}
              </button>
            </>
          )}
        </div>
      </form>
      <p className="hint">
        Private repos use your git credentials (Git Credential Manager or <span className="mono">gh auth setup-git</span>).
        CIC never stores passwords or tokens.
      </p>
    </section>
  );
}
