import { useEffect, useRef, useState, type ReactNode } from 'react';
import type * as Monaco from 'monaco-editor';
import type { CoeditState, SnippetDetail } from '@cic/protocol';
import { RpcFailure } from '../lib/connection';
import { connection, message } from '../store';
import { loadMonaco, monacoLanguage } from './monaco';
import { SharedSnippet } from './coedit';
import { setSnippetDrag, useAgents } from '../agents/store';
import { TaskDialog } from '../agents/TaskDialog';
import { displayName } from '../lib/universe';
import { Icon } from '../ui/Icon';
import { LinkList, neighbours } from './LinkList';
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
  /** The edge that resizes this panel. */
  children?: ReactNode;
}

type SaveState = { kind: 'idle' } | { kind: 'saving' } | { kind: 'saved' } | { kind: 'error'; text: string; conflict: boolean };

/**
 * The open snippet. Its code is a shared document: everyone who opens the same
 * snippet edits it together live, and anyone can save it (see coedit.ts).
 */
export function Inspector({ projectId, nodeId, version, focusHops, onNavigate, onClose, onFocus, onRenamed, children }: Props) {
  const [detail, setDetail] = useState<SnippetDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [room, setRoom] = useState<CoeditState | null>(null);
  const [save, setSave] = useState<SaveState>({ kind: 'idle' });
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [direction, setDirection] = useState<'incoming' | 'outgoing'>('incoming');
  const [giving, setGiving] = useState(false);
  const canGive = useAgents((s) => s.projectId === projectId);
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

  const title = detail ? displayName(detail) : '…';
  const working = save.kind === 'saving' || Boolean(room?.saving);
  return (
    <aside className="inspector" aria-label="Snippet inspector">
      {children}
      <header className="inspector-head">
        <div className="inspector-title">
          <span
            className="grip draggable"
            title="Drag onto an agent to give it a task"
            draggable={Boolean(detail)}
            onDragStart={(e) => detail && setSnippetDrag(e, { ids: [detail.id], labels: [title] })}
          >
            <Icon name="grip" />
          </span>
          <h2 className="clip grow" title={title}>{title}</h2>
          <button className="btn ghost small icon-only" onClick={onClose} aria-label="Close" title="Close (Esc)"><Icon name="close" /></button>
        </div>
        {detail && (
          <div className="inspector-meta">
            <span className={`kind k-${detail.kind}`}>{detail.kind}</span>
            <span className="path-end meta mono"><bdi>{detail.file}:{detail.startLine + 1}–{detail.endLine + 1}</bdi></span>
          </div>
        )}
      </header>
      <div className="inspector-actions">
        {canGive && (
          <button className="btn small" disabled={!detail} onClick={() => setGiving(true)} title="Make a task about this snippet">
            <Icon name="send" size={14} /> Give to agent
          </button>
        )}
        <button className={`btn small ${focusHops ? 'on' : 'ghost'}`} aria-pressed={focusHops !== null} onClick={() => onFocus(focusHops ? null : 1)} title="Show only this snippet and what it is linked to (F)">
          <Icon name="target" size={14} /> Focus
        </button>
        {focusHops !== null && (
          <div className="segmented" role="radiogroup" aria-label="How far from this snippet">
            {[1, 2, 3].map((h) => (
              <button key={h} role="radio" aria-checked={focusHops === h} aria-label={`${h} ${h === 1 ? 'step' : 'steps'} away`} title={`${h} ${h === 1 ? 'step' : 'steps'} away`} onClick={() => onFocus(h)}>{h}</button>
            ))}
          </div>
        )}
        <span className="grow" />
        <span className="small" role="status">
          {working ? <span className="muted">Saving…</span>
            : save.kind === 'saved' && !dirty ? <span className="ok">Saved</span>
            : dirty ? <span className="warn-text">Unsaved</span>
            : room?.lastSave && room.lastSave.by !== useTeam.getState().me?.name ? <span className="meta">Saved by {room.lastSave.by}, {new Date(room.lastSave.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
            : null}
        </span>
        {dirty && !confirmDiscard && <button className="btn ghost small" disabled={working} onClick={() => void discard()}>Discard</button>}
        {(dirty || working) && (
          <button className="btn primary small" disabled={!dirty || working || Boolean(room?.stale) || Boolean(room?.gone)} title="Save (Ctrl+S)" onClick={() => void doSave()}>Save</button>
        )}
      </div>
      {confirmDiscard && (
        <div className="notice warn" role="alert">
          <Icon name="alert" />
          <span className="grow">This throws away everyone's unsaved edits here.</span>
          <button className="btn danger small" onClick={() => void discard()}>Discard for all</button>
          <button className="btn ghost small" onClick={() => setConfirmDiscard(false)}>Keep</button>
        </div>
      )}
      {save.kind === 'error' && (
        <div className="notice bad" role="alert">
          <Icon name="alert" />
          <span className="grow">{save.text}</span>
          {save.conflict && <button className="btn small" onClick={() => void discard()}>Load the file's code</button>}
        </div>
      )}
      {people.length > 0 && (
        <div className="also-here">
          <span className="muted">Editing together:</span>
          {people.map((p) => (
            <span key={p.userId} className="chip">
              <i className="swatch" style={{ background: p.color }} />
              {p.name}
              {room?.editors.includes(p.userId) ? ' (typing)' : ''}
            </span>
          ))}
        </div>
      )}
      {room?.stale && (
        <div className="notice warn">
          <Icon name="alert" />
          <span>The file changed on disk while there were unsaved edits here, so saving is blocked. Copy what you need, then Discard to load the new code.</span>
        </div>
      )}
      {lost !== null && (
        <div className="notice warn">
          <Icon name="alert" />
          <span className="grow">CIC restarted before your edits to this snippet were saved.</span>
          <button
            className="btn small"
            onClick={() => {
              shared.current?.restore(lost);
              setLost(null);
            }}
          >
            Restore them
          </button>
          <button className="btn ghost small" onClick={() => setLost(null)}>Dismiss</button>
        </div>
      )}
      {room?.gone && (
        <div className="notice warn"><Icon name="alert" /><span>This snippet is no longer in its file: it was removed or renamed elsewhere.</span></div>
      )}
      {error && <div className="notice bad" role="alert"><Icon name="alert" /><span>{error}</span></div>}
      <div className="editor-host" ref={host} />
      {detail && (
        <div className="inspector-links">
          <div className="segmented" role="tablist" aria-label="Links">
            <button role="tab" aria-selected={direction === 'incoming'} onClick={() => setDirection('incoming')}>Used by <span className="n">{neighbours(detail.incoming)}</span></button>
            <button role="tab" aria-selected={direction === 'outgoing'} onClick={() => setDirection('outgoing')}>Uses <span className="n">{neighbours(detail.outgoing)}</span></button>
          </div>
          <LinkList
            links={detail[direction]}
            empty={direction === 'incoming' ? 'Nothing in this project uses it. It may still be used from outside.' : 'It uses nothing else in this project.'}
            onNavigate={onNavigate}
          />
        </div>
      )}
      {giving && detail && <TaskDialog pane={null} snippets={{ ids: [detail.id], labels: [title] }} onClose={() => setGiving(false)} />}
    </aside>
  );
}
