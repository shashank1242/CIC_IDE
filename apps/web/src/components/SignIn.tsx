import { useEffect, useRef, useState, type FormEvent } from 'react';
import { exchangeToken, joinOptions, joinWithInvite, pendingInvite, pollGitHub, startGitHub, type GitHubStart } from '../lib/session';
import { startConnection, useApp } from '../store';

function signedIn() {
  useApp.setState({ signInNote: null });
  useApp.getState().setAuth('signed-in');
  startConnection();
}

/** Sign-in: an invite link (teammates), GitHub (allowlisted teammates), or the daemon's token (the owner). */
export function SignIn() {
  const note = useApp((s) => s.signInNote);
  const [github, setGithub] = useState(false);
  useEffect(() => {
    void joinOptions().then((o) => setGithub(o.github)).catch(() => undefined);
  }, []);

  if (pendingInvite) return <JoinForm code={pendingInvite} />;
  return (
    <div className="center">
      <div className="card signin">
        <h1 className="brand">CIC</h1>
        {note && <p className="warn-text">{note}</p>}
        {github && <GitHubSignIn />}
        <TokenForm />
        <p className="muted small">
          Invited by a teammate? Open the invite link they sent you. Running CIC on another machine over SSH? Run{' '}
          <code>npm run url</code> there for the tunnel command.
        </p>
      </div>
    </div>
  );
}

function TokenForm() {
  const [token, setToken] = useState('');
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (await exchangeToken(token.trim())) signedIn();
    else setError('That token was not accepted. Copy the URL the daemon printed when it started.');
  }
  return (
    <form className="stack" onSubmit={submit}>
      <p className="muted">Owner: open the link the CIC daemon printed in your terminal, or paste its token here.</p>
      <input className="input mono" type="password" placeholder="token" aria-label="Daemon token" value={token} onChange={(e) => setToken(e.target.value)} />
      {error && <p className="error">{error}</p>}
      <button className="btn" type="submit" disabled={token.trim().length === 0}>Sign in with token</button>
    </form>
  );
}

function JoinForm({ code }: { code: string }) {
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    const r = await joinWithInvite(code, name.trim());
    setBusy(false);
    if (r.ok) signedIn();
    else setError(r.message);
  }
  return (
    <div className="center">
      <form className="card signin" onSubmit={submit}>
        <h1 className="brand">CIC</h1>
        <p>You were invited to work in this CIC.</p>
        <p className="muted small">
          You'll be able to explore the code, give agents tasks and type into their terminals on the owner's machine. Join only
          if you know who sent this link.
        </p>
        <label className="stack">
          <span className="small muted">Your name (shown to the team)</span>
          <input className="input" autoFocus maxLength={40} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sam" />
        </label>
        {error && <p className="error">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || !name.trim()}>{busy ? 'Joining…' : 'Join'}</button>
      </form>
    </div>
  );
}

function GitHubSignIn() {
  const [flow, setFlow] = useState<GitHubStart | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelled = useRef(false);
  useEffect(() => () => void (cancelled.current = true), []);

  async function start() {
    setError(null);
    const r = await startGitHub();
    if ('error' in r) return setError(r.error);
    setFlow(r);
    let wait = Math.max(1, r.interval);
    for (;;) {
      await new Promise((res) => setTimeout(res, wait * 1000));
      if (cancelled.current) return;
      const p = await pollGitHub(r.flowId).catch(() => ({ status: 'error', message: 'Lost contact with CIC.' }) as { status: string; message?: string; interval?: number });
      if (p.status === 'pending') {
        wait = Math.max(1, p.interval ?? wait);
        continue;
      }
      if (p.status === 'done') return signedIn();
      setFlow(null);
      return setError(p.message ?? 'GitHub sign-in failed.');
    }
  }

  if (flow) {
    return (
      <div className="stack github-flow">
        <p>
          Open <a href={flow.verificationUri} target="_blank" rel="noopener noreferrer">{flow.verificationUri}</a> and enter this code:
        </p>
        <div className="device-code mono" aria-label="GitHub device code">{flow.userCode}</div>
        <p className="muted small">Waiting for GitHub… this page continues by itself.</p>
      </div>
    );
  }
  return (
    <div className="stack">
      <button className="btn primary" onClick={() => void start()}>Sign in with GitHub</button>
      {error && <p className="error">{error}</p>}
    </div>
  );
}
