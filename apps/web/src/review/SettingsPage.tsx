import { useEffect, useState, type FormEvent } from 'react';
import type { ChecksConfig, GitProvider } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { setLetters, useLetters } from '../lib/keys';
import { setMotion, useMotion } from '../lib/motion';
import { signOut } from '../lib/session';
import { Icon } from '../ui/Icon';
import { incompleteCheck } from './checkRows';
import { useTeam } from '../team/store';

const SOURCE_TEXT: Record<ChecksConfig['source'], string> = {
  repo: 'These come from cic.config.json in the repository. Edit that file to change them.',
  project: '',
  detected: 'CIC found these in the project files. Save to keep them.',
  none: 'CIC found none here. Add the commands that prove this project works.',
};

/** Project settings: the checks that verify agent work, and automatic verification. */
export function SettingsPage({ projectId }: { projectId: string }) {
  const profiles = useAgents((s) => s.profiles);
  const [cfg, setCfg] = useState<ChecksConfig | null>(null);
  const [rows, setRows] = useState<{ name: string; command: string }[]>([]);
  const [setup, setSetup] = useState('');
  const [timeoutSec, setTimeoutSec] = useState(600);
  const [autoRun, setAutoRun] = useState(true);
  const [autoVerifier, setAutoVerifier] = useState<string>('');
  const [verifierApproves, setVerifierApproves] = useState(true);
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    connection.request('checks.config', { projectId }).then(
      (c) => {
        setCfg(c);
        setRows(c.checks.length ? c.checks : [{ name: '', command: '' }]);
        setSetup(c.setup ?? '');
        setTimeoutSec(c.timeoutSec);
        setAutoRun(c.autoRun);
        setAutoVerifier(c.autoVerifier ?? '');
        setVerifierApproves(c.verifierApproves);
      },
      (e) => useApp.getState().setError(message(e)),
    );
  }, [projectId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    // Checks from cic.config.json can't be fixed here, so they don't block the other settings.
    const incomplete = cfg?.source === 'repo' ? null : incompleteCheck(rows);
    setProblem(incomplete);
    if (incomplete) return setSaved(false);
    try {
      const next = await connection.request('checks.setConfig', {
        projectId,
        checks: rows.filter((r) => r.name.trim() && r.command.trim()).map((r) => ({ name: r.name.trim(), command: r.command.trim() })),
        setup: setup.trim() || null,
        timeoutSec,
        autoRun,
        autoVerifier: autoVerifier || null,
        verifierApproves,
      });
      setCfg(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      useApp.getState().setError(message(err));
    }
  }

  if (!cfg) return <div className="skeleton" role="status" aria-label="Loading"><i style={{ width: '20%' }} /><i style={{ width: '60%' }} /><i style={{ width: '60%' }} /></div>;
  const readOnly = cfg.source === 'repo';
  const row = (i: number, change: Partial<{ name: string; command: string }>) => setRows(rows.map((x, j) => (j === i ? { ...x, ...change } : x)));
  return (
    <div className="page">
      <div className="settings">
        <h1>Settings</h1>
        <AgentSettings projectId={projectId} />
        <form onSubmit={save}>
          <section>
            <h2>Checks</h2>
            <p className="hint">The commands that prove this project works. An agent's change can't ship until they pass on exactly that code. {SOURCE_TEXT[cfg.source]}</p>
            <div className="check-rows">
              {rows.map((r, i) => (
                <div key={i} className="row">
                  <input className="input" style={{ width: 130 }} value={r.name} disabled={readOnly} aria-label={`Name of check ${i + 1}`} placeholder="Name" onChange={(e) => row(i, { name: e.target.value })} />
                  <input className="input mono grow" value={r.command} disabled={readOnly} aria-label={`Command of check ${i + 1}`} placeholder="Command, e.g. npm test" onChange={(e) => row(i, { command: e.target.value })} />
                  {!readOnly && <button type="button" className="btn ghost icon-only" aria-label={`Remove ${r.name || `check ${i + 1}`}`} title="Remove" onClick={() => setRows(rows.filter((_, j) => j !== i))}><Icon name="close" size={14} /></button>}
                </div>
              ))}
              {!readOnly && <button type="button" className="btn ghost small" onClick={() => setRows([...rows, { name: '', command: '' }])}><Icon name="plus" size={14} /> Add a check</button>}
            </div>
            <label className="row small">
              Stop a check after
              <input className="input" type="number" min={10} max={7200} style={{ width: 84 }} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} />
              seconds
            </label>
            <label className="check">
              <input type="checkbox" checked={autoRun} onChange={(e) => setAutoRun(e.target.checked)} />
              Run them whenever an agent says it is done
            </label>
          </section>
          <section>
            <h2>New copies of the project</h2>
            <p className="hint">Each agent works in its own copy, which starts without installed dependencies. CIC runs this there once, and again when the lockfile changes.</p>
            <label className="field">
              <span className="label">Setup command</span>
              <input className="input mono" value={setup} disabled={readOnly} placeholder="e.g. npm ci (leave empty for none)" onChange={(e) => setSetup(e.target.value)} />
            </label>
          </section>
          <section>
            <h2>Second opinion</h2>
            <label className="field">
              <span className="label">When an agent finishes, have another agent verify it</span>
              <select className="input" value={autoVerifier} onChange={(e) => setAutoVerifier(e.target.value)}>
                <option value="">No, I'll ask from Reports</option>
                {profiles.filter((p) => p.cicTools && p.command).map((p) => <option key={p.id} value={p.id}>Yes, with {p.label}</option>)}
              </select>
            </label>
            <p className="hint">This uses your AI subscription each time it runs.</p>
            <label className="check">
              <input type="checkbox" checked={verifierApproves} onChange={(e) => setVerifierApproves(e.target.checked)} />
              A verifier's pass counts as approval
            </label>
            <p className="hint">When this is off, work ships only after a person approves it, whatever a verifier or reviewer agent says. Changes to the tests, or to anything sensitive, always need a person.</p>
          </section>
          <div className="save-bar">
            <button className="btn primary">Save</button>
            <span className="ok small" role="status">{saved && 'Saved'}</span>
            {problem && <span className="error small" role="alert">{problem}</span>}
          </div>
        </form>
        <GitHubSettings />
        <section>
          <h2>This browser</h2>
          <MotionSetting />
          <LetterSetting />
          <p className="hint">Signing out ends this browser's session. CIC and its agents keep running.</p>
          <button
            type="button"
            className="btn"
            onClick={() =>
              void signOut().then(() => {
                connection.stop();
                useApp.setState({ auth: 'signed-out', signInNote: 'Signed out.' });
              })
            }
          >
            Sign out
          </button>
        </section>
      </div>
    </div>
  );
}

/** Whether things move. Follows the computer unless chosen here. */
function MotionSetting() {
  const { choice, systemCalm } = useMotion();
  return (
    <label className="field">
      <span className="label">Animations</span>
      <select className="input" value={choice ?? ''} onChange={(e) => setMotion((e.target.value || null) as 'on' | 'off' | null)}>
        <option value="">As this computer is set ({systemCalm ? 'off' : 'on'})</option>
        <option value="on">On</option>
        <option value="off">Off</option>
      </select>
    </label>
  );
}

/** Whether N, H, Z, [ and ] do something by themselves. */
function LetterSetting() {
  return (
    <label className="check">
      <input type="checkbox" checked={useLetters()} onChange={(e) => setLetters(e.target.checked)} />
      Single keys are shortcuts in the universe: N, H, Z, [ and ]
    </label>
  );
}

/** Which agent works in this project, and how many at a time. */
function AgentSettings({ projectId }: { projectId: string }) {
  const project = useApp((s) => s.projects.find((p) => p.id === projectId));
  const profiles = useAgents((s) => s.profiles).filter((p) => p.command && p.id !== 'shell');
  if (!project) return null;
  const set = (patch: { agent?: string; maxAwake?: number }) => void connection.request('projects.setAgents', { id: projectId, ...patch }).catch((e) => useApp.getState().setError(message(e)));
  const usual = project.agent ?? profiles.find((p) => p.cicTools)?.id ?? profiles[0]?.id ?? '';
  return (
    <section>
      <h2>Agents</h2>
      <p className="hint">Every terminal in this project runs the same agent, each with its own conversation and its own copy of the code. A change applies to agents started from now on.</p>
      <label className="field">
        <span className="label">Agent</span>
        <select className="input" value={usual} disabled={profiles.length === 0} onChange={(e) => set({ agent: e.target.value })}>
          {profiles.length === 0 && <option value="">None installed</option>}
          {profiles.map((p) => <option key={p.id} value={p.id}>{p.label}{p.cicTools ? '' : ' (cannot hand over work)'}</option>)}
        </select>
      </label>
      <label className="row small">
        At most
        <input className="input" type="number" min={1} max={20} style={{ width: 72 }} defaultValue={project.maxAwake} onBlur={(e) => { const n = Math.round(Number(e.target.value)); if (n >= 1 && n <= 20 && n !== project.maxAwake) set({ maxAwake: n }); else e.target.value = String(project.maxAwake); }} />
        agents awake at once. Work handed to another one waits until there is room.
      </label>
    </section>
  );
}

/** How CIC opens pull requests: the gh CLI (default) or the GitHub API with a keychain-stored token. */
function GitHubSettings() {
  const [provider, setProvider] = useState<GitProvider | null>(null);
  const [token, setToken] = useState('');
  const fail = (e: unknown) => useApp.getState().setError(message(e));
  // The credentials are the owner's.
  const member = useTeam((s) => s.me?.role === 'member');
  useEffect(() => {
    connection.request('git.provider', {}).then(setProvider, fail);
  }, []);
  if (!provider) return null;
  return (
    <section>
      <h2>GitHub</h2>
      {member && <p className="hint">Only the owner of this CIC can change how pull requests are opened.</p>}
      <label className="field">
        <span className="label">Open pull requests with</span>
        <select className="input" value={provider.kind} disabled={member} onChange={(e) => connection.request('git.setProvider', { kind: e.target.value as GitProvider['kind'] }).then(setProvider, fail)}>
          <option value="gh">GitHub CLI (recommended)</option>
          <option value="api">A GitHub token</option>
        </select>
      </label>
      <p className="row small"><Icon name={provider.ready ? 'check' : 'alert'} className={provider.ready ? 'ok' : 'warn-text'} />{provider.detail}</p>
      {provider.kind === 'api' && !member && (
        <>
          <div className="row">
            <input
              className="input mono grow"
              type="password"
              autoComplete="off"
              aria-label="GitHub token"
              placeholder={provider.ready ? 'Replace the stored token' : 'Fine-grained token with “Pull requests: read and write”'}
              value={token}
              onChange={(e) => setToken(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={token.trim().length < 20}
              onClick={() => connection.request('git.setToken', { token: token.trim() }).then((p) => { setProvider(p); setToken(''); }, fail)}
            >
              Save token
            </button>
            {provider.ready && (
              <button type="button" className="btn ghost danger" onClick={() => connection.request('git.deleteToken', {}).then(setProvider, fail)}>
                Remove
              </button>
            )}
          </div>
          <p className="hint">The token goes into your system's keychain only. CIC never writes it to disk or shows it again.</p>
        </>
      )}
    </section>
  );
}
