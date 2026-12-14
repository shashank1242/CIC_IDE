import { useEffect, useRef, useState } from 'react';
import { Topics, type Project, type RepoBranches } from '@cic/protocol';
import { connection, message } from '../store';
import { Icon } from '../ui/Icon';

/**
 * The project checkout's branch, next to its name: fetch, fast-forward pull
 * and switch branches. The checkout is shared by everyone on this CIC.
 */
export function BranchMenu({ project }: { project: Project }) {
  const [b, setB] = useState<RepoBranches | null>(null);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [note, setNote] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [filter, setFilter] = useState('');
  const box = useRef<HTMLDivElement>(null);

  const refresh = () =>
    connection.request('repo.branches', { projectId: project.id }).then(setB, () => undefined);

  useEffect(() => {
    setB(null);
    void refresh();
    const off = connection.on(Topics.repoChanged, (d) => {
      const { projectId, by } = d as { projectId: string; by: string | null };
      if (projectId !== project.id) return;
      void refresh();
      if (by) setNote({ kind: 'ok', text: `${by} changed the checkout.` });
    });
    return off;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.id, project.trusted]);

  useEffect(() => {
    if (!open) return;
    void refresh();
    box.current?.querySelector<HTMLElement>('.branch-pop')?.focus();
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      setOpen(false);
      box.current?.querySelector('button')?.focus();
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Until the project is trusted CIC doesn't run git in it (a folder's git settings can name programs to run).
  if (!b || !b.isGit || !b.canRun) return null;

  async function act(label: string, fn: () => Promise<string | null>) {
    setBusy(label);
    setNote(null);
    try {
      const text = await fn();
      if (text) setNote({ kind: 'ok', text });
    } catch (e) {
      setNote({ kind: 'error', text: message(e) });
    } finally {
      setBusy(null);
    }
  }
  const fetchAll = () =>
    act('fetch', async () => {
      const r = await connection.request('repo.fetch', { projectId: project.id });
      setB(r);
      return r.behind > 0 ? `${r.behind} new commit${r.behind > 1 ? 's' : ''} on ${r.upstream}.` : 'Fetched. Nothing new on the upstream.';
    });
  const pull = () =>
    act('pull', async () => {
      const r = await connection.request('repo.pull', { projectId: project.id });
      setB(r.branches);
      return r.from === r.to ? 'Already up to date.' : `Pulled: ${r.from} → ${r.to}.`;
    });
  const switchTo = (branch: string) =>
    act(`switch:${branch}`, async () => {
      const r = await connection.request('repo.switch', { projectId: project.id, branch });
      setB(r);
      return `Switched to ${r.current}. The universe updates as it re-indexes.`;
    });

  const q = filter.trim().toLowerCase();
  const local = b.local.filter((x) => !q || x.name.toLowerCase().includes(q));
  const remote = b.remote.filter((x) => !q || x.name.toLowerCase().includes(q));
  const label = b.current ?? (b.head ? `detached ${b.head}` : 'no commits');
  const yours = local.filter((x) => !x.name.startsWith('cic/') || x.name === b.current);
  const agents = local.filter((x) => !yours.includes(x));

  return (
    <div className="branch-menu" ref={box}>
      <button
        className="btn ghost small branch-btn"
        onClick={() => setOpen((o) => !o)}
        title="Branches: fetch, pull and switch"
        aria-label={[`Branch ${label}`, b.behind > 0 && `${b.behind} behind`, b.ahead > 0 && `${b.ahead} ahead`, b.dirty > 0 && `${b.dirty} changed file${b.dirty === 1 ? '' : 's'}`].filter(Boolean).join(', ')}
        aria-haspopup="dialog"
        aria-expanded={open}
      >
        <Icon name="branch" size={14} />
        <span className="clip">{label}</span>
        {b.behind > 0 && <span title={`${b.behind} behind ${b.upstream}`}>↓{b.behind}</span>}
        {b.ahead > 0 && <span title={`${b.ahead} ahead of ${b.upstream}`}>↑{b.ahead}</span>}
        {b.dirty > 0 && <i className="swatch" style={{ background: 'var(--warn)' }} title={`${b.dirty} changed file${b.dirty === 1 ? '' : 's'}`} />}
      </button>
      {open && (
        <div className="branch-pop" role="dialog" aria-label="Branches" tabIndex={-1}>
          <>
              <div className="small">
                <div>
                  <b>{b.current ?? `detached at ${b.head ?? '?'}`}</b>
                  {b.upstream && <span className="muted"> → {b.upstream}</span>}
                </div>
                <div className="muted">
                  {b.upstream ? `${b.ahead} ahead · ${b.behind} behind` : 'no upstream'}
                  {b.dirty > 0 && <span className="warn-text"> · {b.dirty} changed file{b.dirty > 1 ? 's' : ''}</span>}
                </div>
              </div>
              <div className="row">
                <button className="btn small" disabled={busy !== null} onClick={() => void fetchAll()}>
                  {busy === 'fetch' ? 'Fetching…' : 'Fetch'}
                </button>
                <button
                  className="btn small primary"
                  disabled={busy !== null || !b.upstream || b.behind === 0}
                  onClick={() => void pull()}
                  title="Fast-forward only: never merges or rebases"
                >
                  {busy === 'pull' ? 'Pulling…' : b.behind > 0 ? `Pull ${b.behind}` : 'Pull'}
                </button>
              </div>
              {note && <p role="status" className={`small ${note.kind === 'error' ? 'error' : 'ok'}`}>{note.text}</p>}
              {b.dirty > 0 && <p className="small warn-text">Commit or stash your changes before switching branches.</p>}
              {b.local.length + b.remote.length > 8 && (
                <input className="input" type="search" placeholder="Filter branches" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Filter branches" />
              )}
              <div className="branch-list">
                {yours.map((x) => <LocalBranch key={x.name} x={x} current={x.name === b.current} busy={busy} blocked={busy !== null || b.dirty > 0} onSwitch={switchTo} />)}
                {agents.length > 0 && (
                  <details className="more" open={Boolean(q)}>
                    <summary className="branch-sub">{agents.length} made by agents</summary>
                    {agents.map((x) => <LocalBranch key={x.name} x={x} current={false} busy={busy} blocked={busy !== null || b.dirty > 0} onSwitch={switchTo} />)}
                  </details>
                )}
                {remote.length > 0 && <div className="branch-sub meta">On the remote</div>}
                {remote.map((x) => (
                  <button key={x.name} className="branch-row" disabled={busy !== null || b.dirty > 0} onClick={() => void switchTo(x.name)}>
                    <span><span className="clip">{x.name}</span></span>
                    <span className="meta">{busy === `switch:${x.name}` ? 'switching…' : `new local ${x.branch}`}</span>
                  </button>
                ))}
              </div>
              <p className="meta">This changes the project folder for everyone using this CIC. Agents keep working in their own copies.</p>
          </>
        </div>
      )}
    </div>
  );
}

function LocalBranch({ x, current, busy, blocked, onSwitch }: { x: RepoBranches['local'][number]; current: boolean; busy: string | null; blocked: boolean; onSwitch: (name: string) => Promise<void> }) {
  return (
    <button className={`branch-row ${current ? 'current' : ''}`} aria-current={current} disabled={blocked || current} onClick={() => void onSwitch(x.name)}>
      <span>{current && <Icon name="check" size={12} />}<span className="clip">{x.name}</span></span>
      <span className="meta">{busy === `switch:${x.name}` ? 'switching…' : x.upstream ?? 'local only'}</span>
    </button>
  );
}
