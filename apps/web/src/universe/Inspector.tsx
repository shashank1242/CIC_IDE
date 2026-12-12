import { useEffect, useRef, useState } from 'react';
import type * as Monaco from 'monaco-editor';
import type { CoeditState, SnippetDetail } from '@cic/protocol';
import { RpcFailure } from '../lib/connection';
import { connection, message } from '../store';
import { loadMonaco, monacoLanguage } from './monaco';
import { SharedSnippet } from './coedit';
import { setSnippetDrag } from '../agents/store';
import { useTeam } from '../team/store';

interface Props {
  projectId: string;
  nodeId: string;
  /** Bumped when the index changes, so the snippet's details reload. */
  version: number;
  focusHops: number | null;
  onNavigate(id: string): void;
  onClose(): void;
  onFocus(hops: number | null): void;
  onRenamed(id: string): void;
}

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; text: string; conflict: boolean };

/**
 * The open snippet. Its code is a shared document: everyone who opens the same
 * snippet edits it together live, and anyone can save it (see coedit.ts).
 */
export function Inspector({ projectId, nodeId, version, focusHops, onNavigate, onClose, onFocus, onRenamed }: Props) {
  const [detail, setDetail] = useState<SnippetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [room, setRoom] = useState<CoeditState | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  /** Unsaved edits the daemon lost (it restarted), offered back. */
  const [lost, setLost] = useState<string | null>(null);
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const ready = useRef<Promise<{ monaco: typeof Monaco; editor: Monaco.editor.IStandaloneCodeEditor }> | null>(null);
  const shared = useRef<SharedSnippet | null>(null);
  const lang = useRef('plaintext');
  const startLine = useRef(0);
  const latest = useRef({ nodeId, onRenamed, room });
  latest.current = { nodeId, onRenamed, room };

  const meId = useTeam((s) => s.me?.id);
  const dirty = room?.dirty ?? false;
  const iEdited = dirty && Boolean(meId) && (room?.editors.includes(meId!) ?? false);
  // Presence: tell the team I have unsaved edits here.
  useEffect(() => {
    useTeam.getState().setMyEditing(iEdited ? nodeId : null);
  }, [iEdited, nodeId]);
  useEffect(() => () => useTeam.getState().setMyEditing(null), []);

  // Details and links (the code itself comes from the shared document).
  useEffect(() => {
    let cancelled = false;
    connection.request('snippets.get', { projectId, id: nodeId }).then(
      (d) => {
        if (cancelled) return;
        setDetail(d);
        setError(null);
      },
      (e) => !cancelled && setError(message(e)),
    );
    return () => {
      cancelled = true;
    };
  }, [projectId, nodeId, version]);

  useEffect(() => {
    if (!detail) return;
    lang.current = monacoLanguage(detail.lang);
    startLine.current = detail.startLine;
    shared.current?.setLanguage(lang.current);
    applyLineNumbers();
  }, [detail]);

  function applyLineNumbers() {
    const start = startLine.current;
    editor.current?.updateOptions({ lineNumbers: (n: number) => String(n + start) });
  }

  /** The Monaco editor, created once; models come and go with the shared snippet. */
  function editorReady() {
    ready.current ??= loadMonaco().then((monaco) => {
      if (!host.current) throw new Error('The inspector was closed');
      const ed = monaco.editor.create(host.current, {
        model: null,
        theme: 'cic',
        automaticLayout: true,
        minimap: { enabled: false },
        fontSize: 13,
        fontFamily: "'JetBrains Mono', 'Cascadia Code', Consolas, monospace",
        scrollBeyondLastLine: false,
        renderLineHighlight: 'line',
        padding: { top: 8 },
        readOnly: true,
      });
      // Undo / redo your own changes only, never a teammate's.
      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyZ, () => shared.current?.undo());
      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyY, () => shared.current?.redo());
      ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.KeyZ, () => shared.current?.redo());
      editor.current = ed;
      return { monaco, editor: ed };
    });
    return ready.current;
  }

  // Join the snippet's shared document (unless we just followed it through a rename).
  useEffect(() => {
    const cur = shared.current;
    if (cur && cur.projectId === projectId && cur.snippetId === nodeId) return;
    cur?.dispose();
    setRoom(null);
    setSave({ kind: 'idle' });
    setConfirmDiscard(false);
    setLost(null);
    const s = new SharedSnippet(connection, projectId, nodeId, {
      onState: (st) => {
        if (shared.current !== s) return;
        setRoom(st);
        if (st.dirty) setSave((prev) => (prev.kind === 'saved' ? { kind: 'idle' } : prev));
        editor.current?.updateOptions({ readOnly: st.gone });
        // A teammate saved a rename: follow the snippet's new id.
        if (st.snippetId !== latest.current.nodeId) latest.current.onRenamed(st.snippetId);
      },
      onError: (m) => shared.current === s && setError(m),
      onLost: (text) => shared.current === s && setLost(text),
    });
    shared.current = s;
    editor.current?.updateOptions({ readOnly: true });
    void editorReady()
      .then(({ monaco, editor: ed }) => s.start(monaco, ed, () => lang.current).then(() => ed))
      .then(
        (ed) => {
          if (shared.current !== s) return;
          applyLineNumbers();
          ed.updateOptions({ readOnly: Boolean(s.state?.gone) });
        },
        (e) => shared.current === s && setError(message(e)),
      );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId, nodeId]);

  useEffect(
    () => () => {
      shared.current?.dispose();
      shared.current = null;
      editor.current?.getModel()?.dispose();
      editor.current?.dispose();
      editor.current = null;
    },
    [],
  );

  async function doSave() {
    const s = shared.current;
    if (!s || !latest.current.room?.dirty) return;
    setSave({ kind: 'saving' });
    try {
      const next = await s.save();
      setDetail(next);
      setSave({ kind: 'saved' });
      if (next.id !== latest.current.nodeId) latest.current.onRenamed(next.id);
    } catch (e) {
      setSave({ kind: 'error', text: message(e), conflict: e instanceof RpcFailure && e.code === 'conflict' });
    }
  }
  const saveRef = useRef(doSave);
  saveRef.current = doSave;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void saveRef.current();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const you = shared.current?.you;
  const others = (room?.members ?? []).filter((m) => m.conn !== you && m.userId !== meId);
  const people = [...new Map(others.map((m) => [m.userId, m])).values()];

  async function discard() {
    if (people.length > 0 && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    setConfirmDiscard(false);
    try {
      await shared.current?.discard();
      setSave({ kind: 'idle' });
    } catch (e) {
      setSave({ kind: 'error', text: message(e), conflict: false });
    }
  }

  const title = detail?.qualifiedName.replace(/^#(block|section):/, '') ?? '…';
  return (
    <aside className="inspector" aria-label="Snippet inspector">
      <header className="inspector-head">
        <div className="inspector-title">
          {detail && <span className={`kind k-${detail.kind}`}>{detail.kind}</span>}
          <h2
            title={`${title}: drag onto an agent pane to give it a task`}
            className="draggable"
            draggable={Boolean(detail)}
            onDragStart={(e) => detail && setSnippetDrag(e, { ids: [detail.id], labels: [title] })}
          >
            ⠿ {title}
          </h2>
        </div>
        <button className="btn ghost small" onClick={onClose} title="Close (Esc)">✕</button>
      </header>
      {detail && (
        <div className="inspector-meta mono small muted">
          {detail.file}:{detail.startLine + 1}–{detail.endLine + 1} · {detail.lang}
        </div>
      )}
      {people.length > 0 && (
        <div className="also-here small">
          <span className="muted">Editing together:</span>
          {people.map((p) => (
            <span key={p.userId} className="chip" style={{ borderColor: p.color }}>
              <i style={{ background: p.color }} />
              {p.name}
              {room?.editors.includes(p.userId) ? ' (typing)' : ''}
            </span>
          ))}
          <span className="muted">Changes appear live for everyone here; anyone can save.</span>
        </div>
      )}
      {room?.stale && (
        <p className="warn-text small pad">
          The file changed on disk while there were unsaved edits here, so saving is blocked. Copy what you need, then Discard to load the new code.
        </p>
      )}
      {lost !== null && (
        <p className="warn-text small pad">
          CIC restarted and your unsaved edits to this snippet were not saved.{' '}
          <button
            className="link"
            onClick={() => {
              shared.current?.restore(lost);
              setLost(null);
            }}
          >
            Restore my edits
          </button>{' '}
          <button className="link" onClick={() => setLost(null)}>
            Dismiss
          </button>
        </p>
      )}
      {room?.gone && <p className="warn-text small pad">This snippet no longer exists in its file (it was removed or renamed elsewhere).</p>}
      <div className="inspector-actions">
        <button className={`btn small ${focusHops ? 'primary' : ''}`} onClick={() => onFocus(focusHops ? null : 1)} title="Show only this snippet and its neighbours (F)">
          Focus
        </button>
        {focusHops !== null && (
          <span className="row small">
            hops
            {[1, 2, 3].map((h) => (
              <button key={h} className={`btn ghost small ${focusHops === h ? 'on' : ''}`} onClick={() => onFocus(h)}>{h}</button>
            ))}
          </span>
        )}
        <span className="grow" />
        <span className="muted small">Shift+click another node to trace a path</span>
      </div>
      {error && <p className="error small pad">{error}</p>}
      <div className="editor-host" ref={host} />
      <div className="editor-bar small">
        {(save.kind === 'saving' || room?.saving) && <span className="muted">Saving…</span>}
        {save.kind === 'saved' && !dirty && !room?.saving && <span className="ok">Saved and re-indexed</span>}
        {save.kind === 'error' && (
          <span className="error">
            {save.text} {save.conflict && <button className="link" onClick={() => void discard()}>Load the file's code</button>}
          </span>
        )}
        {save.kind === 'idle' && !room?.saving && dirty && <span className="muted">Unsaved changes</span>}
        {save.kind === 'idle' && !dirty && room?.lastSave && room.lastSave.by !== useTeam.getState().me?.name && (
          <span className="muted">Saved by {room.lastSave.by} at {new Date(room.lastSave.at).toLocaleTimeString()}</span>
        )}
        <span className="grow" />
        {confirmDiscard ? (
          <>
            <span className="warn-text">Discard everyone's unsaved edits?</span>
            <button className="btn danger small" onClick={() => void discard()}>Discard for all</button>
            <button className="btn ghost small" onClick={() => setConfirmDiscard(false)}>Keep</button>
          </>
        ) : (
          <button className="btn ghost small" disabled={!dirty} onClick={() => void discard()}>Discard</button>
        )}
        <button
          className="btn primary small"
          disabled={!dirty || save.kind === 'saving' || Boolean(room?.saving) || Boolean(room?.stale) || Boolean(room?.gone)}
          onClick={() => void doSave()}
        >
          Save (Ctrl+S)
        </button>
      </div>
      {detail && (
        <div className="inspector-links">
          <LinkList title="Uses" links={detail.outgoing} onNavigate={onNavigate} />
          <LinkList title="Used by" links={detail.incoming} onNavigate={onNavigate} />
        </div>
      )}
    </aside>
  );
}

function LinkList({ title, links, onNavigate }: { title: string; links: SnippetDetail['outgoing']; onNavigate: (id: string) => void }) {
  return (
    <div className="link-list">
      <h3>{title} <span className="muted">({links.length})</span></h3>
      {links.length === 0 && <p className="muted small">none</p>}
      <ul>
        {links.map((l) => (
          <li key={`${l.kind}-${l.snippet.id}`}>
            <button className="link-row" onClick={() => onNavigate(l.snippet.id)}>
              <span className="edge-kind">{l.kind}</span>
              <span>{l.snippet.qualifiedName.replace(/^#(block|section):/, '')}</span>
              <span className="mono muted small">{l.snippet.file}</span>
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}
