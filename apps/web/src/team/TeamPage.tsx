import { useEffect, useState, type FormEvent } from 'react';
import type { AuditEntry, GitHubSignIn, Invite, Sharing, User } from '@cic/protocol';
import { connection, message } from '../store';
import { useTeam } from './store';
import { Icon } from '../ui/Icon';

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
    <div className="page">
      <div className="team-inner">
        <div className="page-head">
          <h1>Team</h1>
          <span className="grow" />
          {onClose && <button className="btn" onClick={onClose}><Icon name="back" size={14} /> Back to projects</button>}
        </div>
        {error && (
          <div className="notice bad" role="alert"><Icon name="alert" /><span className="grow">{error}</span><button className="btn ghost small" onClick={() => setError(null)}>Dismiss</button></div>
        )}
        <section>
          <h2>People</h2>
          {me && <Myself me={me} onError={setError} />}
          <div className="table-wrap">
            <table className="team-table">
              <thead>
                <tr><th>Name</th><th>Role</th><th>Signs in with</th><th>Last seen</th>{owner && <th><span className="sr">Actions</span></th>}</tr>
              </thead>
              <tbody>
                {users.filter((u) => !u.disabled).map((u) => (
                  <tr key={u.id}>
                    <td><span className="person"><i className="swatch" style={{ background: u.color }} />{u.name}{u.id === me?.id ? ' (you)' : ''}</span></td>
                    <td>{u.role === 'owner' ? 'Owner' : 'Member'}</td>
                    <td>{u.kind === 'github' ? `GitHub, @${u.githubLogin}` : u.kind === 'invite' ? 'Invite link' : 'CIC\'s own link'}</td>
                    <td>{u.online ? <span className="person"><i className="dot open" />Online now</span> : ago(u.lastSeenAt)}</td>
                    {owner && <td className="act">{u.role !== 'owner' && <RemoveButton user={u} onRemove={() => run(connection.request('team.revokeUser', { userId: u.id }))} />}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!owner && <p className="hint">Only the owner can invite or remove people and change how CIC is shared.</p>}
        </section>
        {owner && <Invites onError={setError} />}
        {owner && <SharingSection onError={setError} />}
        {owner && <GitHub onError={setError} />}
        {owner && <Audit />}
      </div>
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
    <form className="row" style={{ alignItems: 'end' }} onSubmit={save}>
      <label className="field" style={{ width: 220 }}>
        <span className="label">Your name</span>
        <input className="input" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
      </label>
      <label className="field">
        <span className="label">Colour</span>
        <input className="input" type="color" value={color} onChange={(e) => setColor(e.target.value)} />
      </label>
      <button className="btn" disabled={!name.trim() || (name === me.name && color === me.color)}>Save</button>
    </form>
  );
}

function RemoveButton({ user, onRemove }: { user: User; onRemove: () => void }) {
  const [sure, setSure] = useState(false);
  return sure ? (
    <span className="row">
      <button className="btn danger small" onClick={onRemove}>Remove {user.name}</button>
      <button className="btn ghost small" onClick={() => setSure(false)}>Cancel</button>
    </span>
  ) : (
    <button className="btn ghost small" aria-label={`Remove ${user.name}`} onClick={() => setSure(true)}>Remove…</button>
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
  const [copied, setCopied] = useState(false);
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
      setCopied(false);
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
      <p className="hint">
        A teammate can type into the agents' terminals, which run on this computer as you. Only invite people you would let use it. Each link works once.
      </p>
      <form className="row" style={{ alignItems: 'end' }} onSubmit={create}>
        <label className="field" style={{ width: 220 }}>
          <span className="label">Their name</span>
          <input className="input" maxLength={40} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="field">
          <span className="label">Link works for</span>
          <select className="input" value={hours} onChange={(e) => setHours(Number(e.target.value))}>
            <option value={1}>1 hour</option>
            <option value={24}>1 day</option>
            <option value={168}>7 days</option>
          </select>
        </label>
        <button className="btn primary" disabled={!name.trim()}>Create link</button>
      </form>
      {created && (
        <div className="invite-card">
          <p><b>Send this to {created.name}.</b> It is shown only now.</p>
          <div className="row">
            <input className="input mono" readOnly value={link} aria-label="Invite link" onFocus={(e) => e.currentTarget.select()} />
            <button className="btn" onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => undefined)}>
              <Icon name={copied ? 'check' : 'copy'} size={14} /> {copied ? 'Copied' : 'Copy'}
            </button>
          </div>
          <label className="field">
            <span className="label">Address they'll use</span>
            <select className="input" value={base} onChange={(e) => { setBase(e.target.value); setCopied(false); }}>
              {baseUrls(sharing).map((u) => <option key={u} value={u}>{u}</option>)}
            </select>
          </label>
          {base === location.origin && /^http:\/\/(127\.0\.0\.1|localhost|\[::1\])/.test(base) && (
            <p className="hint">This address only works on this computer, or through an SSH tunnel to it. Share CIC below to get one your team can open.</p>
          )}
        </div>
      )}
      {open.length > 0 && (
        <div className="table-wrap">
          <table className="team-table">
            <thead><tr><th>Waiting to join</th><th>Link expires</th><th><span className="sr">Actions</span></th></tr></thead>
            <tbody>
              {open.map((i) => (
                <tr key={i.id}>
                  <td>{i.name}</td>
                  <td>{new Date(i.expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</td>
                  <td className="act"><button className="btn ghost small" aria-label={`Cancel ${i.name}'s invite`} onClick={() => void connection.request('team.revokeInvite', { id: i.id }).then(refresh, (e) => onError(message(e)))}>Cancel invite</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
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
      <h2>Open CIC from other computers</h2>
      <p className="hint">Pick one way to share it. People still need an invite to sign in.</p>
      <div className="share-way">
        <h3>Tailscale <span className="tag">recommended</span></h3>
        <p className="hint">
          A private network for your team: encrypted device-to-device links that get through home and office routers, with no
          ports opened, and a real HTTPS address only your tailnet can reach. Free for small personal teams.
        </p>
        {!s.tailscale.installed ? (
          <p className="small">Install Tailscale on this machine and your teammates' computers, sign in to the same tailnet, then come back here.</p>
        ) : s.tailscale.serving ? (
          <div className="row wrap small">
            <span className="ok">Shared at</span> <code>{s.tailscale.url}</code>
            <button className="btn ghost small" disabled={busy !== null} onClick={() => void act('ts', connection.request('sharing.tailscaleOff', {}))}>Stop sharing</button>
          </div>
        ) : confirm === 'tailscale' ? (
          <div className="row wrap small">
            <span>This runs <code>tailscale serve --bg</code>, which publishes CIC at {s.tailscale.url ?? 'your Tailscale address'} to everyone in your tailnet (they still need an invite to sign in).</span>
            <button className="btn primary small" disabled={busy !== null} onClick={() => void act('ts', connection.request('sharing.tailscaleOn', {}))}>Share on Tailscale</button>
            <button className="btn ghost small" onClick={() => setConfirm(null)}>Cancel</button>
          </div>
        ) : (
          <div className="row wrap small">
            {s.tailscale.note && <span className="muted">{s.tailscale.note}</span>}
            <button className="btn small" disabled={!s.tailscale.dnsName || busy !== null} onClick={() => setConfirm('tailscale')}>Share on Tailscale…</button>
          </div>
        )}
      </div>

      <div className="share-way">
        <h3>Local network (HTTPS)</h3>
        <p className="hint">
          CIC also listens on one network address of this machine, with a certificate it makes itself. Browsers will warn the
          first time; teammates should continue only if the fingerprint they see matches the one below. Anyone on that network
          can reach the sign-in page, so use this only on networks you trust.
        </p>
        {s.lan.enabled ? (
          <>
            <div className="row wrap small"><span className="ok">Shared at</span> <code>{s.lan.url}</code>
              <button className="btn ghost small" disabled={busy !== null} onClick={() => void act('lan', connection.request('sharing.lanOff', {}))}>Stop sharing</button>
            </div>
            <div className="small">Certificate fingerprint (SHA-256): <code className="fingerprint">{s.lan.fingerprint}</code></div>
          </>
        ) : s.lan.candidates.length === 0 ? (
          <p className="hint">This machine has no network address right now.</p>
        ) : (
          <div className="row wrap small">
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

      <div className="share-way">
        <h3>SSH</h3>
        <p className="hint">
          Teammates with an account on this machine can tunnel in: <code>ssh -N -L 7777:127.0.0.1:{location.port || '7777'} user@this-machine</code>,
          then open the invite link with <code>http://localhost:7777</code>.
        </p>
      </div>

      <details className="more">
        <summary>Other HTTPS addresses (advanced)</summary>
        <div>
        <p className="hint">If you publish CIC some other way (a reverse proxy, another VPN), list its exact https:// address so CIC accepts it.</p>
        <textarea className="input mono small" rows={3} value={origins} onChange={(e) => setOrigins(e.target.value)} aria-label="Extra https addresses" />
        <button className="btn small" disabled={busy !== null} onClick={() => void act('origins', connection.request('sharing.setOrigins', { origins: origins.split(/\s+/).filter(Boolean) }))}>Save addresses</button>
        </div>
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
      <p className="hint">
        Lets the GitHub accounts you list sign in without an invite link. One-time setup: on GitHub go to Settings → Developer
        settings → OAuth Apps → New OAuth App (any homepage and callback URL, e.g. http://localhost), tick <b>Enable Device
        Flow</b>, and paste its <b>Client ID</b> here. No client secret is needed and CIC keeps no GitHub token.
      </p>
      <form className="stack" onSubmit={save}>
        <label className="field"><span className="label">Client ID</span><input className="input mono" placeholder="e.g. Ov23li…" value={clientId} onChange={(e) => setClientId(e.target.value)} /></label>
        <label className="field"><span className="label">Who may sign in (GitHub usernames, one per line)</span><textarea className="input mono" rows={3} value={allowed} onChange={(e) => setAllowed(e.target.value)} /></label>
        <div className="row">
          <button className="btn">Save</button>
          <span className="ok small" role="status">{saved && 'Saved'}</span>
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
      <div className="table-wrap">
        <table className="team-table">
          <thead><tr><th>When</th><th>Who</th><th>What</th><th>Details</th></tr></thead>
          <tbody>
            {log.map((a) => (
              <tr key={a.id}>
                <td className="meta">{new Date(a.at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}</td>
                <td>{a.userName ?? 'CIC'}</td>
                <td className="mono">{a.action}</td>
                <td>{a.detail}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
