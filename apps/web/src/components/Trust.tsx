import { useEffect, useState } from 'react';
import type { MethodResult, Project } from '@cic/protocol';
import { connection, message, useApp } from '../store';

type TrustInfo = MethodResult<'projects.trustInfo'>;

export function TrustBanner({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  if (project.trusted) return null;
  return (
    <>
      <div className="trust-banner" role="status">
        <span>
          <strong>Restricted mode.</strong> CIC only reads and parses this project. Agents, checks and scripts stay off
          until you trust it.
        </span>
        <button className="btn small" onClick={() => setOpen(true)}>Review &amp; trust…</button>
      </div>
      {open && <TrustDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}

function TrustDialog({ project, onClose }: { project: Project; onClose: () => void }) {
  const [info, setInfo] = useState<TrustInfo | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    connection.request('projects.trustInfo', { id: project.id }).then(setInfo, (e) => setError(message(e)));
  }, [project.id]);

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal trust" role="dialog" aria-label="Trust this project" onClick={(e) => e.stopPropagation()}>
        <h2>Trust “{project.name}”?</h2>
        <p>Trusting lets CIC:</p>
        <ul>
          <li>start terminal agents (claude, codex, …) inside this folder,</li>
          <li>run its test, lint and build commands,</li>
          <li>let agents edit, commit and push its code.</li>
        </ul>
        <p className="muted small mono">{project.root}</p>
        {project.source.kind === 'git' && <p className="small">Cloned from <span className="mono">{project.source.url}</span></p>}
        {error && <p className="error">{error}</p>}
        {info && info.instructionFiles.length > 0 && (
          <div className="warn-box">
            <strong>Agents will read these instruction files from the repository:</strong>
            <ul className="mono small">
              {info.instructionFiles.map((f) => <li key={f}>{f}</li>)}
            </ul>
            <span className="small">Read them first if you did not write this code: they can steer what agents do.</span>
          </div>
        )}
        <div className="row">
          <span className="grow" />
          <button className="btn ghost" onClick={onClose}>Not now</button>
          <button
            className="btn primary"
            onClick={() => {
              void useApp.getState().setTrusted(project.id, true);
              onClose();
            }}
          >
            Trust this project
          </button>
        </div>
      </div>
    </div>
  );
}
