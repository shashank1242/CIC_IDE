import { useEffect, useRef, useState, type FormEvent } from 'react';
import { exchangeToken, joinOptions, joinWithInvite, pendingInvite, pollGitHub, startGitHub, type GitHubStart } from '../lib/session';
import { startConnection, useApp } from '../store';
import { Icon, Mark } from '../ui/Icon';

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

  useEffect(() => {
    document.title = pendingInvite ? 'Join · CIC' : 'Sign in · CIC';
  }, []);

  if (pendingInvite) return <JoinForm code={pendingInvite} />;
  return (
    <div className="center">
      <main className="signin">
        <Brand />
        {note && <div className="notice"><Icon name="lock" /><span>{note}</span></div>}
        {github && (
          <>
            <GitHubSignIn />
            <div className="or">or</div>
          </>
        )}
        <TokenForm />
        <p className="hint">
          Invited by a teammate? Open the link they sent you. Is CIC on another machine over SSH? Run <code>npm run url</code> there to get its link.
        </p>
      </main>
    </div>
  );
}

function Brand() {
  return <div className="signin-brand"><Mark size={28} /><h1>CIC</h1></div>;
}

function TokenForm() {
  const [typed, setTyped] = useState('');
  const [error, setError] = useState<string | null>(null);
  /** The whole link works too, not only the token in it. */
  const token = /[?&]token=([^&\s]+)/.exec(typed)?.[1] ?? typed.trim();
  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (await exchangeToken(token)) signedIn();
    else setError('CIC did not accept that. Copy the link it printed when it started (a restart makes a new one).');
  }
  return (
    <form className="stack" onSubmit={submit}>
      <p>CIC printed a link in your terminal when it started. Open it, or paste it here.</p>
      <label className="field">
        <span className="label">Link or token</span>
        <input className="input mono" type="password" autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
      </label>
      {error && <p className="error small" role="alert">{error}</p>}
      <button className="btn primary" type="submit" disabled={!token}>Sign in</button>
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
    <main className="center">
      <form className="signin" onSubmit={submit}>
        <Brand />
        <div className="stack">
          <h2>You're invited to work here</h2>
          <p>You'll be able to read the code, give agents tasks, and type into their terminals on the owner's computer.</p>
        </div>
        <label className="field">
          <span className="label">Your name, shown to the team</span>
          <input className="input" autoFocus maxLength={40} autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        {error && <p className="error small" role="alert">{error}</p>}
        <button className="btn primary" type="submit" disabled={busy || !name.trim()}>{busy ? 'Joining…' : 'Join'}</button>
        <p className="hint">Only join if you know who sent you this link.</p>
      </form>
    </main>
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
        <p className="hint" role="status">Waiting for GitHub. This page continues by itself.</p>
      </div>
    );
  }
  return (
    <div className="stack">
      <button className="btn primary" onClick={() => void start()}>Sign in with GitHub</button>
      {error && <p className="error small" role="alert">{error}</p>}
    </div>
  );
}
