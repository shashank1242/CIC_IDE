import { useEffect, useState, type FormEvent } from 'react';
import type { ChecksConfig, GitProvider } from '@cic/protocol';
import { connection, message, useApp } from '../store';
import { useAgents } from '../agents/store';
import { signOut } from '../lib/session';

const SOURCE_TEXT: Record<ChecksConfig['source'], string> = {
  repo: 'From cic.config.json in the repository (edit that file to change them).',
  project: 'Saved in CIC for this project.',
  detected: 'Detected from the project files. Save to keep or edit them.',
  none: 'No checks found. Add the commands that prove this project works.',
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
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    connection.request('checks.config', { projectId }).then(
      (c) => {
        setCfg(c);
        setRows(c.checks.length ? c.checks : [{ name: 'test', command: '' }]);
        setSetup(c.setup ?? '');
        setTimeoutSec(c.timeoutSec);
        setAutoRun(c.autoRun);
        setAutoVerifier(c.autoVerifier ?? '');
      },
      (e) => useApp.getState().setError(message(e)),
    );
  }, [projectId]);

  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const next = await connection.request('checks.setConfig', {
        projectId,
        checks: rows.filter((r) => r.name.trim() && r.command.trim()).map((r) => ({ name: r.name.trim(), command: r.command.trim() })),
        setup: setup.trim() || null,
        timeoutSec,
        autoRun,
        autoVerifier: autoVerifier || null,
      });
      setCfg(next);
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      useApp.getState().setError(message(err));
    }
  }

  if (!cfg) return <div className="center muted">Loading…</div>;
  const readOnly = cfg.source === 'repo';
  return (
    <form className="settings" onSubmit={save}>
      <h2>Checks</h2>
      <p className="muted small">{SOURCE_TEXT[cfg.source]} They run in the agent&apos;s worktree when you click Run checks, when an agent calls cic_checks_run, and (if enabled) when an agent completes a task. They only run in trusted projects.</p>
      <div className="check-rows">
        {rows.map((r, i) => (
          <div key={i} className="row">
            <input className="input" style={{ width: 120 }} value={r.name} disabled={readOnly} placeholder="name" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} />
            <input className="input mono grow" value={r.command} disabled={readOnly} placeholder="command, e.g. npm test" onChange={(e) => setRows(rows.map((x, j) => (j === i ? { ...x, command: e.target.value } : x)))} />
            {!readOnly && <button type="button" className="btn ghost small" onClick={() => setRows(rows.filter((_, j) => j !== i))}>✕</button>}
          </div>
        ))}
        {!readOnly && <button type="button" className="btn ghost small" onClick={() => setRows([...rows, { name: '', command: '' }])}>＋ Add check</button>}
      </div>
      <h2>Worktree setup</h2>
      <p className="muted small">
        Each agent works in a fresh copy of the project, without installed dependencies. CIC runs this command there once, and again when the lockfile changes.
      </p>
      <input className="input mono" aria-label="Setup command" value={setup} disabled={readOnly} placeholder="e.g. npm ci (leave empty for none)" onChange={(e) => setSetup(e.target.value)} />
      <label className="row small">
        Timeout per check
        <input className="input" type="number" min={10} max={7200} style={{ width: 90 }} value={timeoutSec} onChange={(e) => setTimeoutSec(Number(e.target.value))} />
        seconds
      </label>
      <h2>Verification</h2>
      <label className="check small">
        <input type="checkbox" checked={autoRun} onChange={(e) => setAutoRun(e.target.checked)} />
        Run checks automatically when an agent completes a task
      </label>
      <label className="row small">
        Start a verifier agent automatically:
        <select className="input" value={autoVerifier} onChange={(e) => setAutoVerifier(e.target.value)}>
          <option value="">no (start one from Reports)</option>
          {profiles.filter((p) => p.cicTools && p.command).map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
      </label>
      <p className="hint">A verifier agent uses your AI subscription each time it runs, so it is off unless you choose one.</p>
      <div className="row">
        <button className="btn primary">Save</button>
        {saved && <span className="ok small">Saved</span>}
      </div>
      <GitHubSettings />
      <section className="github-settings">
        <h2>This browser</h2>
        <p className="hint">
          Signing out removes this browser's session; the daemon and its agents keep running. Useful on shared
          machines or after opening CIC through an SSH tunnel.
        </p>
        <div className="row">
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
        </div>
      </section>
    </form>
  );
}

/** How CIC opens pull requests: the gh CLI (default) or the GitHub API with a keychain-stored token. */
function GitHubSettings() {
  const [provider, setProvider] = useState<GitProvider | null>(null);
  const [token, setToken] = useState('');
  const fail = (e: unknown) => useApp.getState().setError(message(e));
  useEffect(() => {
    connection.request('git.provider', {}).then(setProvider, fail);
  }, []);
  if (!provider) return null;
  return (
    <section className="github-settings">
      <h2>GitHub (pull requests)</h2>
      <label className="row small">
        Open pull requests with
        <select className="input" value={provider.kind} onChange={(e) => connection.request('git.setProvider', { kind: e.target.value as GitProvider['kind'] }).then(setProvider, fail)}>
          <option value="gh">GitHub CLI (gh), recommended</option>
          <option value="api">GitHub API with a token</option>
        </select>
      </label>
      <p className={`small ${provider.ready ? 'ok' : 'muted'}`}>{provider.detail}</p>
      {provider.kind === 'api' && (
        <div className="row">
          <input
            className="input mono grow"
            type="password"
            autoComplete="off"
            placeholder={provider.ready ? 'Replace the stored token' : 'Fine-grained token with Pull requests: read/write'}
            value={token}
            onChange={(e) => setToken(e.target.value)}
          />
          <button
            type="button"
            className="btn small"
            disabled={token.trim().length < 20}
            onClick={() => connection.request('git.setToken', { token: token.trim() }).then((p) => { setProvider(p); setToken(''); }, fail)}
          >
            Save to keychain
          </button>
          {provider.ready && (
            <button type="button" className="btn ghost small danger" onClick={() => connection.request('git.deleteToken', {}).then(setProvider, fail)}>
              Remove
            </button>
          )}
        </div>
      )}
      <p className="hint">Tokens go to the operating system keychain only; CIC never shows them again or writes them to disk.</p>
    </section>
  );
}
