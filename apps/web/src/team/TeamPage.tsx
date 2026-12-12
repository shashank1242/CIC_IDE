import { useEffect, useState, type FormEvent } from 'react';
import type { AuditEntry, GitHubSignIn, Invite, Sharing, User } from '@cic/protocol';
import { connection, message } from '../store';
import { useTeam } from './store';

const ago = (t: number | null) => {
  if (!t) return 'never';
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return new Date(t).toLocaleDateString();
};

/** People, invites, GitHub sign-in and network sharing. Members see the people list and edit themselves. */
export function TeamPage({ onClose }: { onClose?: () => void }) {
  const me = useTeam((s) => s.me);
  const users = useTeam((s) => s.users);
  const [error, setError] = useState<string | null>(null);
  const owner = me?.role === 'owner';
  const run = (p: Promise<unknown>) => p.catch((e) => setError(message(e)));

  return (
    <div className="team-page">
      <div className="row">
        <h1 style={{ margin: 0, fontSize: 18 }}>Team</h1>
        <span className="grow" />
        {onClose && <button className="btn ghost small" onClick={onClose}>Close</button>}
      </div>
      {error && <p className="error">{error}</p>}
      {me && <Myself me={me} onError={setError} />}
      <section>
        <h2>People</h2>
        <table className="team-table">
          <thead>
            <tr><th>Name</th><th>Role</th><th>Joined with</th><th>Last seen</th>{owner && <th />}</tr>
          </thead>
          <tbody>
            {users.filter((u) => !u.disabled).map((u) => (
              <tr key={u.id}>
                <td><span className={`online-dot ${u.online ? 'on' : ''}`} /><span style={{ color: u.color }}>●</span> {u.name}{u.id === me?.id ? ' (you)' : ''}</td>
                <td>{u.role}</td>
                <td>{u.kind === 'github' ? `GitHub @${u.githubLogin}` : u.kind === 'invite' ? 'invite link' : 'daemon token'}</td>
                <td>{u.online ? 'online' : ago(u.lastSeenAt)}</td>
                {owner && <td>{u.role !== 'owner' && <RemoveButton user={u} onRemove={() => run(connection.request('team.revokeUser', { userId: u.id }))} />}</td>}
              </tr>
            ))}
          </tbody>
        </table>
        {!owner && <p className="muted small">Only the owner can invite or remove people and change how CIC is shared.</p>}
      </section>
      {owner && <Invites onError={setError} />}
      {owner && <SharingSection onError={setError} />}
      {owner && <GitHub onError={setError} />}
      {owner && <Audit />}
    </div>
  );
}

function Myself({ me, onError }: { me: User; onError: (e: string) => void }) {
  const [name, setName] = useState(me.name);
  const [color, setColor] = useState(me.color);
  useEffect(() => {
    setName(me.name);
    setColor(me.color);
  }, [me.name, me.color]);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const u = await connection.request('team.updateUser', { userId: me.id, name: name.trim(), color });
      useTeam.setState({ me: u });
    } catch (err) {
      onError(message(err));
    }
  }
  return (
    <form className="row" onSubmit={save}>
      <span className="muted small">You appear as</span>
      <input className="input" style={{ width: 180 }} maxLength={40} value={name} onChange={(e) => setName(e.target.value)} aria-label="Your name" />
      <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="Your colour" />
      <button className="btn small" disabled={!name.trim() || (name === me.name && color === me.color)}>Save</button>
    </form>
  );
}

function RemoveButton({ user, onRemove }: { user: User; onRemove: () => void }) {
  const [sure, setSure] = useState(false);
  return sure ? (
    <span className="row">
      <button className="btn danger small" onClick={onRemove}>Remove {user.name} now</button>
      <button className="btn ghost small" onClick={() => setSure(false)}>Cancel</button>
    </span>
  ) : (
    <button className="btn ghost small" onClick={() => setSure(true)}>Remove</button>
  );
}

/** Addresses a teammate could open: this page's own, plus what Sharing publishes. */
function baseUrls(sharing: Sharing | null): string[] {
  const out = new Set<string>([location.origin]);
  for (const o of sharing?.publicOrigins ?? []) out.add(o);
  if (sharing?.lan.url) out.add(sharing.lan.url);
  return [...out];
}

function Invites({ onError }: { onError: (e: string) => void }) {
  const [invites, setInvites] = useState<Invite[]>([]);
  const [name, setName] = useState('');
  const [hours, setHours] = useState(24);
  const [created, setCreated] = useState<{ code: string; name: string } | null>(null);
  const [sharing, setSharing] = useState<Sharing | null>(null);
  const [base, setBase] = useState(location.origin);
  const refresh = () => connection.request('team.invites', {}).then(setInvites, (e) => onError(message(e)));
  useEffect(() => {
    void refresh();
    void connection.request('sharing.status', {}).then((s) => {
      setSharing(s);
      const shared = baseUrls(s).find((u) => u !== location.origin);
      if (shared) setBase(shared);
    }, () => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await connection.request('team.createInvite', { name: name.trim(), hours });
      setCreated({ code: r.code, name: r.invite.name });
      setName('');
      await refresh();
    } catch (err) {
      onError(message(err));
    }
  }
  const link = created ? `${base}/?invite=${encodeURIComponent(created.code)}` : '';
  const open = invites.filter((i) => !i.usedAt && i.expiresAt > Date.now());
  return (
    <section>
      <h2>Invite someone</h2>
      <p className="muted small">
        A teammate can type into the agent terminals, which run on <b>this machine as you</b>. Invite only people you'd give a
        shell to. Each link works once.
      </p>
      <form className="row" onSubmit={create}>
        <input className="input" style={{ width: 200 }} maxLength={40} placeholder="Their name" value={name} onChange={(e) => setName(e.target.value)} aria-label="Invitee name" />
        <select className="input" style={{ width: 130 }} value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Link valid for">
          <option value={1}>valid 1 hour</option>
          <option value={24}>valid 1 day</option>
          <option value={168}>valid 7 days</option>
        </select>
        <button className="btn primary small" disabled={!name.trim()}>Create invite link</button>
      </form>
      {created && (
        <div className="share-card">
          <div className="small">Send this to {created.name}. It is shown only now.</div>
          <div className="row small">
            <span className="muted">Address they'll use:</span>
            <select className="input" style={{ width: 'auto' }} value={base} onChange={(e) => setBase(e.target.value)} aria-label="Invite address">
              {baseUrls(sharing).map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </div>
          <div className="invite-link">
            <input className="input mono small" readOnly value={link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <button className="btn small" onClick={() => void navigator.clipboard?.writeText(link)}>Copy</button>
          </div>
          {base === location.origin && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(base) && (
            <div className="muted small">This is a loopback address: it only works for someone who reaches CIC through an SSH tunnel to this port. Share CIC below to use a team address.</div>
          )}
        </div>
      )}
      {open.length > 0 && (
        <table className="team-table">
          <thead><tr><th>Open invite</th><th>Expires</th><th /></tr></thead>
          <tbody>
            {open.map((i) => (
              <tr key={i.id}>
                <td>{i.name}</td>
                <td>{new Date(i.expiresAt).toLocaleString()}</td>
                <td><button className="btn ghost small" onClick={() => void connection.request('team.revokeInvite', { id: i.id }).then(refresh, (e) => onError(message(e)))}>Revoke</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

function SharingSection({ onError }: { onError: (e: string) => void }) {
  const [s, setS] = useState<Sharing | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'tailscale' | 'lan' | null>(null);
  const [address, setAddress] = useState('');
  const [port, setPort] = useState(7443);
  const [origins, setOrigins] = useState('');
  useEffect(() => {
    void connection.request('sharing.status', {}).then((r) => {
      setS(r);
      setAddress(r.lan.address ?? r.lan.candidates[0]?.address ?? '');
      setPort(r.lan.port ?? 7443);
      setOrigins(r.publicOrigins.join('\n'));
    }, (e) => onError(message(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const act = async (what: string, p: Promise<Sharing>) => {
    setBusy(what);
    setConfirm(null);
    try {
      const r = await p;
      setS(r);
      setOrigins(r.publicOrigins.join('\n'));
    } catch (e) {
      onError(message(e));
    } finally {
      setBusy(null);
    }
  };
  if (!s) return null;
  return (
    <section>
      <h2>Reach this CIC from other computers</h2>
      <div className="share-card">
        <h3>Tailscale <span className="badge">recommended</span></h3>
        <p className="muted small">
          A private network for your team: encrypted device-to-device links that get through home and office routers, with no
          ports opened, and a real HTTPS address only your tailnet can reach. Free for small personal teams.
        </p>
        {!s.tailscale.installed ? (
          <p className="small">Install Tailscale on this machine and your teammates' computers, sign in to the same tailnet, then come back here.</p>
        ) : s.tailscale.serving ? (
          <div className="row small">
            <span className="ok">Shared at</span> <code>{s.tailscale.url}</code>
            <button className="btn ghost small" disabled={busy !== null} onClick={() => void act('ts', connection.request('sharing.tailscaleOff', {}))}>Stop sharing</button>
          </div>
        ) : confirm === 'tailscale' ? (
          <div className="row small">
            <span>This runs <code>tailscale serve --bg</code>, which publishes CIC at {s.tailscale.url ?? 'your Tailscale address'} to everyone in your tailnet (they still need an invite to sign in).</span>
            <button className="btn primary small" disabled={busy !== null} onClick={() => void act('ts', connection.request('sharing.tailscaleOn', {}))}>Share on Tailscale</button>
            <button className="btn ghost small" onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        ) : (
          <div className="row small">
            {s.tailscale.note && <span className="muted">{s.tailscale.note}</span>}
            <button className="btn small" disabled={!s.tailscale.dnsName || busy !== null} onClick={() => setConfirm('tailscale')}>Share on Tailscale…</button>
          </div>
        )}
      </div>

      <div className="share-card">
        <h3>Local network (HTTPS)</h3>
        <p className="muted small">
          CIC also listens on one network address of this machine, with a certificate it makes itself. Browsers will warn the
          first time; teammates should continue only if the fingerprint they see matches the one below. Anyone on that network
          can reach the sign-in page, so use this only on networks you trust.
        </p>
        {s.lan.enabled ? (
          <>
            <div className="row small"><span className="ok">Shared at</span> <code>{s.lan.url}</code>
              <button className="btn ghost small" disabled={busy !== null} onClick={() => void act('lan', connection.request('sharing.lanOff', {}))}>Stop sharing</button>
            </div>
            <div className="small">Certificate fingerprint (SHA-256): <code className="fingerprint">{s.lan.fingerprint}</code></div>
          </>
        ) : s.lan.candidates.length === 0 ? (
          <p className="small muted">This machine has no network address right now.</p>
        ) : (
          <div className="row small">
            <select className="input" style={{ width: 'auto' }} value={address} onChange={(e) => setAddress(e.target.value)} aria-label="Network address">
              {s.lan.candidates.map((c) => <option key={c.address} value={c.address}>{c.address} ({c.name})</option>)}
            </select>
            <input className="input" type="number" min={1024} max={65535} style={{ width: 90 }} value={port} onChange={(e) => setPort(Number(e.target.value))} aria-label="Port" />
            {confirm === 'lan' ? (
              <>
                <span>Open CIC to everyone on the network of {address}?</span>
                <button className="btn primary small" disabled={busy !== null} onClick={() => void act('lan', connection.request('sharing.lanOn', { address, port }))}>Yes, share</button>
                <button className="btn ghost small" onClick={() => setConfirm(null)}>Cancel</button>
              </>
            ) : (
              <button className="btn small" disabled={!address || busy !== null} onClick={() => setConfirm('lan')}>Share on this network…</button>
            )}
          </div>
        )}
      </div>

      <div className="share-card">
        <h3>SSH</h3>
        <p className="muted small">
          Teammates with an account on this machine can tunnel in: <code>ssh -N -L 7777:127.0.0.1:{location.port || '7777'} user@this-machine</code>,
          then open the invite link with <code>http://localhost:7777</code>.
        </p>
      </div>

      <details>
        <summary className="small muted">Other HTTPS addresses (advanced)</summary>
        <p className="muted small">If you publish CIC some other way (a reverse proxy, another VPN), list its exact https:// address so CIC accepts it.</p>
        <textarea className="input mono small" rows={3} value={origins} onChange={(e) => setOrigins(e.target.value)} aria-label="Extra https addresses" />
        <button className="btn small" disabled={busy !== null} onClick={() => void act('origins', connection.request('sharing.setOrigins', { origins: origins.split(/\s+/).filter(Boolean) }))}>Save addresses</button>
      </details>
    </section>
  );
}

function GitHub({ onError }: { onError: (e: string) => void }) {
  const [cfg, setCfg] = useState<GitHubSignIn | null>(null);
  const [clientId, setClientId] = useState('');
  const [allowed, setAllowed] = useState('');
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    void connection.request('team.github', {}).then((c) => {
      setCfg(c);
      setClientId(c.clientId ?? '');
      setAllowed(c.allowed.join('\n'));
    }, (e) => onError(message(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  async function save(e: FormEvent) {
    e.preventDefault();
    try {
      const c = await connection.request('team.setGithub', { clientId: clientId.trim() || null, allowed: allowed.split(/[\s,]+/).map((l) => l.replace(/^@/, '')).filter(Boolean) });
      setCfg(c);
      setAllowed(c.allowed.join('\n'));
      setSaved(true);
      setTimeout(() => setSaved(false), 2000);
    } catch (err) {
      onError(message(err));
    }
  }
  if (!cfg) return null;
  return (
    <section>
      <h2>Sign in with GitHub</h2>
      <p className="muted small">
        Lets the GitHub accounts you list sign in without an invite link. One-time setup: on GitHub go to Settings → Developer
        settings → OAuth Apps → New OAuth App (any homepage and callback URL, e.g. http://localhost), tick <b>Enable Device
        Flow</b>, and paste its <b>Client ID</b> here. No client secret is needed and CIC keeps no GitHub token.
      </p>
      <form className="stack" onSubmit={save}>
        <input className="input mono" placeholder="Client ID (e.g. Ov23li…)" value={clientId} onChange={(e) => setClientId(e.target.value)} aria-label="GitHub OAuth client ID" />
        <textarea className="input mono" rows={3} placeholder="Allowed GitHub usernames, one per line" value={allowed} onChange={(e) => setAllowed(e.target.value)} aria-label="Allowed GitHub usernames" />
        <div className="row">
          <button className="btn small">Save</button>
          {saved && <span className="ok small">Saved</span>}
        </div>
      </form>
    </section>
  );
}

function Audit() {
  const [log, setLog] = useState<AuditEntry[]>([]);
  useEffect(() => {
    void connection.request('team.audit', { limit: 50 }).then(setLog, () => undefined);
  }, []);
  if (log.length === 0) return null;
  return (
    <section>
      <h2>Recent activity</h2>
      <table className="team-table">
        <tbody>
          {log.map((a) => (
            <tr key={a.id}>
              <td className="muted small">{new Date(a.at).toLocaleString()}</td>
              <td>{a.userName ?? '—'}</td>
              <td>{a.action}</td>
              <td className="small">{a.detail}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
