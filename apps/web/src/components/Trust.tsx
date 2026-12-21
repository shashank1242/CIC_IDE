import { useEffect, useState } from 'react';
import type { MethodResult, Project } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { useTeam } from '../team/store';

type TrustInfo = MethodResult<'projects.trustInfo'>;

export function TrustBanner({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  // What runs on this computer is for its owner to decide.
  const member = useTeam((s) => s.me?.role === 'member');
  if (project.trusted) return null;
  return (
    <>
      <div className="notice flat" role="status">
        <Icon name="lock" />
        {member ? (
          <span className="grow"><b>Read only.</b> CIC reads this project but runs nothing in it. Agents and checks start once the owner of this CIC trusts it.</span>
        ) : (
          <>
            <span className="grow"><b>Read only.</b> CIC reads this project but runs nothing in it. Agents and checks need your trust.</span>
            <button className="btn small" onClick={() => setOpen(true)}>Review and trust…</button>
          </>
        )}
      </div>
      {open && <TrustDialog project={project} onClose={() => setOpen(false)} />}
    </>
  );
}

/** The one button that leads to trusting a project, for where a person would look for it. */
export function TrustButton({ project }: { project: Project }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="btn small" onClick={() => setOpen(true)}>Review and trust…</button>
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
    <Dialog title={`Trust “${project.name}”?`} onClose={onClose}>
      <p>CIC will then be able to:</p>
      <ul className="plain">
        <li>start agents such as Claude Code and Codex in this folder</li>
        <li>run its tests, checks and build commands</li>
        <li>let agents edit and commit its code</li>
      </ul>
      <p className="meta mono">{project.root}{project.source.kind === 'git' && <><br />from {project.source.url}</>}</p>
      {error && <p className="error small" role="alert">{error}</p>}
      {info && info.instructionFiles.length > 0 && (
        <div className="notice warn" style={{ alignItems: 'start' }}>
          <Icon name="alert" />
          <div className="stack" style={{ gap: 6 }}>
            <span>Agents will follow instructions in these files. If you didn't write this code, read them first.</span>
            <ul className="plain mono">{info.instructionFiles.map((f) => <li key={f}>{f}</li>)}</ul>
          </div>
        </div>
      )}
      <div className="dialog-foot">
        <button className="btn ghost" data-autofocus onClick={onClose}>Not now</button>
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
    </Dialog>
  );
}
