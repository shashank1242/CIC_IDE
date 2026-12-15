import { useState, type FormEvent } from 'react';
import type { Pane } from '@cic/protocol';
import { connection } from '../store';
import { Dialog } from '../ui/Dialog';
import { Icon } from '../ui/Icon';
import { useTeam } from '../team/store';
import { useAgents } from './store';

/** Ask before a stopped agent's unmerged work is deleted. Returns what to call, and the dialog to show. */
export function useDiscard(pane: Pane | undefined) {
  const [warning, setWarning] = useState<string | null>(null);
  const discard = async () => pane && setWarning(await useAgents.getState().discardPane(pane.id));
  const dialog = warning && pane && (
    <Dialog title="Delete this work?" alert onClose={() => setWarning(null)}>
      <p>{warning}</p>
      <div className="dialog-foot">
        <button className="btn" data-autofocus onClick={() => setWarning(null)}>Keep it</button>
        <button className="btn danger" onClick={() => { setWarning(null); void useAgents.getState().discardPane(pane.id, true); }}>Delete for good</button>
      </div>
    </Dialog>
  );
  return { discard, dialog };
}

const DELIVERY_TEXT = {
  starting: 'CIC has instructions for this agent and will send them once it has started.',
  question: 'This agent is asking you something. Answer it above; CIC sends its instructions afterwards.',
  typing: 'CIC has instructions for this agent and will send them when nobody is typing here.',
  unsure: "CIC has instructions for this agent but can't tell whether it is ready. Is its input box empty and waiting?",
} as const;

/** What the terminal doesn't show: dependencies being installed, and text CIC is holding back. */
export function PaneNoticeBar({ pane }: { pane: Pane }) {
  const notice = useAgents((s) => s.notices[pane.id]);
  if (!notice) return null;
  const { setup, delivery } = notice;
  return (
    <>
      {delivery && pane.status === 'running' && (
        <div className={`pane-notice ${delivery.reason === 'question' || delivery.reason === 'unsure' ? 'attention' : ''}`} role="status">
          <Icon name={delivery.reason === 'question' || delivery.reason === 'unsure' ? 'alert' : 'send'} />
          <span className="grow">{DELIVERY_TEXT[delivery.reason]}</span>
          {delivery.reason === 'unsure' && (
            <button className="btn small" onClick={() => void connection.request('panes.deliverNow', { paneId: pane.id }).catch(() => undefined)}>Yes, send now</button>
          )}
        </div>
      )}
      {setup?.state === 'running' && (
        <div className="pane-notice" role="status"><span>Installing what this copy needs (<span className="mono">{setup.command}</span>)…</span></div>
      )}
      {setup?.state === 'failed' && (
        <details className="pane-notice attention">
          <summary>Installing dependencies failed (<span className="mono">{setup.command}</span>), so checks can&apos;t pass here. Change the command in Settings, or run checks to try again.</summary>
          <pre className="check-output">{setup.output}</pre>
        </details>
      )}
    </>
  );
}

/** Start something other than the part's usual agent: a second one, another CLI, or a plain shell. */
export function StartDialog({ part, where, onClose }: { part: string; where: string; onClose: () => void }) {
  const profiles = useAgents((s) => s.profiles);
  const [agent, setAgent] = useState(profiles.find((p) => p.command)?.id ?? 'shell');
  const [title, setTitle] = useState('');
  const [isolate, setIsolate] = useState(true);
  const [busy, setBusy] = useState(false);
  const chosen = profiles.find((p) => p.id === agent);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    const pane = await useAgents.getState().createPane({ agent, part, isolate, ...(title.trim() ? { title: title.trim() } : {}) });
    setBusy(false);
    if (pane) onClose();
  }

  return (
    <Dialog title={`Start another terminal in ${where}`} onClose={onClose} keepOnBackdrop>
      <form onSubmit={submit}>
        <fieldset className="agent-choices">
          <legend className="label">What should run there?</legend>
          {/* Installed ones first: the rest only show what else would work. */}
          {[...profiles].sort((a, b) => Number(Boolean(b.command)) - Number(Boolean(a.command))).map((p) => (
            <label key={p.id} className={`agent-choice ${p.command ? '' : 'missing'}`}>
              <input type="radio" name="agent" value={p.id} checked={agent === p.id} disabled={!p.command} onChange={() => setAgent(p.id)} />
              <span>{p.label}</span>
              {!p.command ? <span className="meta">not installed</span> : p.cicTools && <span className="tag" title="It can read the project's parts, take tasks and hand over work">CIC tools</span>}
            </label>
          ))}
        </fieldset>
        {chosen?.note && <p className="hint">{chosen.note}</p>}
        <label className="field">
          <span className="label">Name (optional)</span>
          <input className="input" placeholder="e.g. Parser refactor" maxLength={60} value={title} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <label className="check">
          <input type="checkbox" checked={isolate} onChange={(e) => setIsolate(e.target.checked)} />
          Work in its own copy and branch (recommended, needs git)
        </label>
        <div className="dialog-foot">
          <button type="button" className="btn ghost" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy || !chosen?.command}>{busy ? 'Starting…' : 'Start'}</button>
        </div>
      </form>
    </Dialog>
  );
}

/**
 * Who has this pane's keyboard. One person types at a time: typing takes a free pane; others watch until
 * the holder releases it, looks at another pane, disconnects or stops typing for 2 minutes. The owner can take over.
 */
export function PaneLockBar({ paneId }: { paneId: string }) {
  const lock = useTeam((s) => s.locks[paneId]);
  const me = useTeam((s) => s.me);
  const teamSize = useTeam((s) => s.users.filter((u) => !u.disabled).length);
  const [confirm, setConfirm] = useState(false);
  if (!me || !lock?.userId) return null;
  const mine = lock.userId === me.id;
  // Alone on this CIC: nothing worth showing.
  if (mine && teamSize <= 1) return null;
  return (
    <div className={`pane-lock ${mine ? 'mine' : 'other'}`} role="status">
      {mine ? (
        <>
          <span className="grow">You&apos;re typing here. Others can watch.</span>
          <button className="btn ghost small" onClick={() => void connection.request('panes.release', { paneId }).catch(() => undefined)}>Release</button>
        </>
      ) : (
        <>
          <Icon name="lock" />
          <span className="grow"><b>{lock.userName}</b> is typing here. You can watch until they leave it.</span>
          {me.role === 'owner' &&
            (confirm ? (
              <>
                <button className="btn danger small" onClick={() => void connection.request('panes.takeover', { paneId }).catch(() => undefined).finally(() => setConfirm(false))}>
                  Take over from {lock.userName}
                </button>
                <button className="btn ghost small" onClick={() => setConfirm(false)}>Cancel</button>
              </>
            ) : (
              <button className="btn ghost small" onClick={() => setConfirm(true)}>Take over…</button>
            ))}
        </>
      )}
    </div>
  );
}
