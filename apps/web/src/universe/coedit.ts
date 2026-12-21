import * as Y from 'yjs';
import type * as Monaco from 'monaco-editor';
import { Topics, type CoeditCursor, type CoeditJoined, type CoeditState, type SnippetDetail } from '@cic/protocol';
import { RpcFailure, type Connection } from '../lib/connection';

/**
 * Live co-editing in the Inspector. The daemon holds one shared Yjs document
 * per open snippet; this keeps a local copy in step with it and with the
 * Monaco model, draws teammates' cursors and gives Ctrl+Z an undo of your
 * own changes only (not your teammates').
 */

export function toB64(u: Uint8Array): string {
  let s = '';
  for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromB64(b: string): Uint8Array {
  const s = atob(b);
  const u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return u;
}

// ---------------------------------------------------------------- text binding

interface Pos {
  lineNumber: number;
  column: number;
}
interface Range {
  startLineNumber: number;
  startColumn: number;
  endLineNumber: number;
  endColumn: number;
}
/** The part of Monaco's ITextModel the binding needs (tests use a plain-string fake). */
export interface TextModelLike {
  getValue(): string;
  setValue(v: string): void;
  getPositionAt(offset: number): Pos;
  applyEdits(edits: { range: Range; text: string }[]): unknown;
  onDidChangeContent(fn: (e: { changes: readonly { rangeOffset: number; rangeLength: number; text: string }[] }) => void): { dispose(): void };
}

const span = (a: Pos, b: Pos): Range => ({ startLineNumber: a.lineNumber, startColumn: a.column, endLineNumber: b.lineNumber, endColumn: b.column });

/** Two-way binding of a Y.Text and an editor model. Local changes are tagged with the binding as origin. */
export class TextBinding {
  private applyingRemote = false;
  private readonly sub: { dispose(): void };
  readonly undo: Y.UndoManager;

  constructor(
    readonly text: Y.Text,
    private readonly model: TextModelLike,
  ) {
    this.resetModel();
    text.observe(this.onY);
    this.sub = model.onDidChangeContent(this.onModel);
    this.undo = new Y.UndoManager(text, { trackedOrigins: new Set([this]), captureTimeout: 400 });
  }

  dispose(): void {
    this.text.unobserve(this.onY);
    this.sub.dispose();
    this.undo.destroy();
  }

  private resetModel() {
    const want = this.text.toString();
    if (this.model.getValue() === want) return;
    this.applyingRemote = true;
    try {
      this.model.setValue(want);
    } finally {
      this.applyingRemote = false;
    }
  }

  private readonly onY = (event: Y.YTextEvent, tr: Y.Transaction) => {
    if (tr.origin === this) return;
    this.applyingRemote = true;
    try {
      let index = 0;
      for (const op of event.delta) {
        if (op.retain !== undefined) index += op.retain;
        else if (typeof op.insert === 'string') {
          const at = this.model.getPositionAt(index);
          this.model.applyEdits([{ range: span(at, at), text: op.insert }]);
          index += op.insert.length;
        } else if (op.delete !== undefined) {
          this.model.applyEdits([{ range: span(this.model.getPositionAt(index), this.model.getPositionAt(index + op.delete)), text: '' }]);
        }
      }
    } finally {
      this.applyingRemote = false;
    }
    // Never let the two drift apart (e.g. a line-ending the editor normalised).
    this.resetModel();
  };

  private readonly onModel = (e: { changes: readonly { rangeOffset: number; rangeLength: number; text: string }[] }) => {
    if (this.applyingRemote) return;
    // Offsets refer to the text before this change: apply from the end backwards.
    const changes = [...e.changes].sort((a, b) => b.rangeOffset - a.rangeOffset);
    this.text.doc!.transact(() => {
      for (const c of changes) {
        if (c.rangeLength > 0) this.text.delete(c.rangeOffset, c.rangeLength);
        if (c.text) this.text.insert(c.rangeOffset, c.text);
      }
    }, this);
  };
}

// ---------------------------------------------------------------- teammates' cursors

const STYLE_ID = 'cic-coedit-cursors';
const safeColor = (c: string) => (/^#[0-9a-f]{6}$/i.test(c) ? c : '#888888');
const classKey = (conn: string) => conn.replace(/[^a-z0-9]/gi, '').slice(0, 32);
/** A CSS string literal that cannot break out of its rule, whatever the name contains. */
const cssString = (s: string) => `"${[...s].map((ch) => (/[a-zA-Z0-9 _.-]/.test(ch) ? ch : `\\${ch.codePointAt(0)!.toString(16)} `)).join('')}"`;

function cursorCss(cursors: Iterable<CoeditCursor>): string {
  let css = '';
  for (const c of cursors) {
    const k = classKey(c.conn);
    const color = safeColor(c.color);
    css += `.coedit-sel-${k}{background:${color}33;}`;
    css += `.coedit-caret-${k}{border-left:2px solid ${color};margin-left:-1px;position:relative;}`;
    css += `.coedit-caret-${k}::after{content:${cssString(c.name)};position:absolute;left:-2px;top:-1.15em;font:10px/1.2 system-ui,sans-serif;padding:0 3px;border-radius:2px;background:${color};color:#0a0a0b;white-space:nowrap;pointer-events:none;z-index:3;}`;
  }
  return css;
}

// ---------------------------------------------------------------- one shared snippet in one editor

export interface SharedCallbacks {
  onState(state: CoeditState): void;
  /** The room could not be (re)joined. */
  onError(message: string): void;
  /**
   * The daemon lost the room (it restarted) while there were unsaved edits:
   * here is the text as it was, for the person to restore if they want.
   */
  onLost?(text: string): void;
}

const LOCAL_ORIGIN_REMOTE = 'remote';

/**
 * The shared document of one snippet, joined over the CIC connection and bound
 * to a Monaco editor. Survives reconnects: on the same room, edits made while
 * offline merge back in; if the room was recreated meanwhile, the text resets
 * to the room's.
 */
export class SharedSnippet {
  projectId: string;
  snippetId: string;
  roomId = '';
  you = '';
  state: CoeditState | null = null;
  private doc = new Y.Doc();
  private binding: TextBinding | null = null;
  private model: Monaco.editor.ITextModel | null = null;
  private editor: Monaco.editor.IStandaloneCodeEditor | null = null;
  private monaco: typeof Monaco | null = null;
  private decorations: Monaco.editor.IEditorDecorationsCollection | null = null;
  private readonly cursors = new Map<string, CoeditCursor>();
  private readonly offs: (() => void)[] = [];
  private cursorTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private wasOpen = true;

  constructor(
    private readonly conn: Connection,
    projectId: string,
    snippetId: string,
    private readonly cb: SharedCallbacks,
  ) {
    this.projectId = projectId;
    this.snippetId = snippetId;
    this.offs.push(
      conn.on(Topics.coeditUpdate, (d) => {
        const { roomId, update } = d as { roomId: string; update: string };
        if (roomId === this.roomId) Y.applyUpdate(this.doc, fromB64(update), LOCAL_ORIGIN_REMOTE);
      }),
      conn.on(Topics.coeditState, (d) => {
        const s = d as CoeditState;
        if (s.roomId !== this.roomId) return;
        this.setState(s);
      }),
      conn.on(Topics.coeditCursor, (d) => {
        const c = d as CoeditCursor;
        if (c.roomId !== this.roomId || c.conn === this.you) return;
        this.cursors.set(c.conn, c);
        this.drawCursors();
      }),
      conn.onStatus((s) => {
        if (s !== 'open') {
          this.wasOpen = false;
          return;
        }
        if (!this.wasOpen && this.roomId) void this.rejoin();
        this.wasOpen = true;
      }),
    );
    this.listenDoc();
  }

  /** Join the room and bind it to the editor (an editor model is created for it). */
  async start(monaco: typeof Monaco, editor: Monaco.editor.IStandaloneCodeEditor, language: () => string): Promise<void> {
    this.monaco = monaco;
    this.editor = editor;
    const joined = await this.conn.request('coedit.join', { projectId: this.projectId, snippetId: this.snippetId });
    if (this.disposed) {
      void this.conn.request('coedit.leave', { roomId: joined.roomId }).catch(() => undefined);
      return;
    }
    this.accept(joined);
    const model = monaco.editor.createModel('', language());
    // The shared text is LF; saving puts the file's own line endings back.
    model.setEOL(monaco.editor.EndOfLineSequence.LF);
    this.model = model;
    this.bind();
    const old = editor.getModel();
    editor.setModel(model);
    if (old && old !== model) old.dispose();
    this.decorations = editor.createDecorationsCollection();
    const selSub = editor.onDidChangeCursorSelection(() => this.sendCursorSoon());
    this.offs.push(() => selSub.dispose());
    this.drawCursors();
  }

  undo(): void {
    this.binding?.undo.undo();
  }

  redo(): void {
    this.binding?.undo.redo();
  }

  setLanguage(language: string): void {
    if (this.model && this.monaco) this.monaco.editor.setModelLanguage(this.model, language);
  }

  async save(): Promise<SnippetDetail> {
    return this.conn.request('coedit.save', { roomId: this.roomId });
  }

  async discard(): Promise<void> {
    await this.conn.request('coedit.discard', { roomId: this.roomId });
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.cursorTimer) clearTimeout(this.cursorTimer);
    for (const off of this.offs) off();
    this.decorations?.clear();
    this.binding?.dispose();
    if (this.roomId) void this.conn.request('coedit.leave', { roomId: this.roomId }).catch(() => undefined);
    this.doc.destroy();
  }

  // ------------------------------------------------------------ internals

  private listenDoc() {
    this.doc.on('update', (update: Uint8Array, origin: unknown) => {
      if (origin === LOCAL_ORIGIN_REMOTE || !this.roomId) return;
      this.conn.request('coedit.update', { roomId: this.roomId, update: toB64(update) }).catch((e) => {
        // The room is gone (e.g. the daemon restarted): join again.
        if (e instanceof RpcFailure && e.code === 'not_found') void this.rejoin();
      });
    });
    this.doc.getText('code').observe(() => this.drawCursors());
  }

  private accept(joined: CoeditJoined) {
    this.roomId = joined.roomId;
    this.you = joined.you;
    Y.applyUpdate(this.doc, fromB64(joined.update), LOCAL_ORIGIN_REMOTE);
    this.cursors.clear();
    for (const c of joined.cursors) this.cursors.set(c.conn, c);
    this.setState(joined);
  }

  private bind() {
    if (!this.model) return;
    this.binding?.dispose();
    this.binding = new TextBinding(this.doc.getText('code'), this.model);
  }

  private setState(s: CoeditState) {
    const { roomId, projectId, snippetId, members, dirty, editors, stale, gone, saving, lastSave } = s;
    this.state = { roomId, projectId, snippetId, members, dirty, editors, stale, gone, saving, lastSave };
    this.snippetId = snippetId;
    // Drop cursors of people who left.
    const here = new Set(members.map((m) => m.conn));
    let changed = false;
    for (const c of [...this.cursors.keys()]) if (!here.has(c)) changed = this.cursors.delete(c) || changed;
    if (changed) this.drawCursors();
    this.cb.onState(this.state);
  }

  /** After a dropped connection: same room -> merge both ways; a new room -> take its text. */
  private async rejoin() {
    if (this.disposed) return;
    let joined: CoeditJoined;
    try {
      joined = await this.conn.request('coedit.join', { projectId: this.projectId, snippetId: this.snippetId });
    } catch (e) {
      this.cb.onError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (this.disposed) return;
    if (joined.roomId === this.roomId) {
      this.accept(joined);
      // Send what we have that the daemon may not (edits made while offline).
      void this.conn.request('coedit.update', { roomId: this.roomId, update: toB64(Y.encodeStateAsUpdate(this.doc)) }).catch(() => undefined);
      return;
    }
    // A different room: our document is from another lineage, start over from the room's.
    const lost = this.state?.dirty ? this.doc.getText('code').toString() : null;
    this.binding?.dispose();
    this.binding = null;
    this.doc.destroy();
    this.doc = new Y.Doc();
    this.listenDoc();
    this.roomId = '';
    this.accept(joined);
    this.bind();
    if (lost !== null && lost !== this.doc.getText('code').toString()) this.cb.onLost?.(lost);
  }

  /** Put text back as your own (undoable) edit, e.g. edits recovered after a daemon restart. */
  restore(next: string): void {
    const model = this.model;
    if (!this.binding || !model) return;
    const cur = model.getValue();
    if (cur === next) return;
    let start = 0;
    const max = Math.min(cur.length, next.length);
    while (start < max && cur[start] === next[start]) start++;
    let end = 0;
    while (end < max - start && cur[cur.length - 1 - end] === next[next.length - 1 - end]) end++;
    // Through the editor, so it is shared and undoable like typing.
    model.pushEditOperations(
      [],
      [{ range: span(model.getPositionAt(start), model.getPositionAt(cur.length - end)), text: next.slice(start, next.length - end) }],
      () => null,
    );
  }

  private sendCursorSoon() {
    if (this.cursorTimer) return;
    this.cursorTimer = setTimeout(() => {
      this.cursorTimer = null;
      const sel = this.editor?.getSelection();
      if (!sel || !this.model || !this.roomId || this.disposed) return;
      const text = this.doc.getText('code');
      const rel = (offset: number) => toB64(Y.encodeRelativePosition(Y.createRelativePositionFromTypeIndex(text, offset)));
      const anchor = rel(this.model.getOffsetAt(sel.getSelectionStart()));
      const head = rel(this.model.getOffsetAt(sel.getPosition()));
      void this.conn.request('coedit.cursor', { roomId: this.roomId, anchor, head }).catch(() => undefined);
    }, 60);
  }

  private drawCursors() {
    if (!this.decorations || !this.model) return;
    const style = document.getElementById(STYLE_ID) ?? document.head.appendChild(Object.assign(document.createElement('style'), { id: STYLE_ID }));
    style.textContent = cursorCss(this.cursors.values());
    const decos: Monaco.editor.IModelDeltaDecoration[] = [];
    const abs = (b64: string | null) => {
      if (!b64) return null;
      try {
        return Y.createAbsolutePositionFromRelativePosition(Y.decodeRelativePosition(fromB64(b64)), this.doc)?.index ?? null;
      } catch {
        return null;
      }
    };
    const len = this.model.getValueLength();
    for (const c of this.cursors.values()) {
      const head = abs(c.head);
      if (head === null) continue;
      const anchor = abs(c.anchor) ?? head;
      const k = classKey(c.conn);
      const at = (o: number) => this.model!.getPositionAt(Math.min(o, len));
      const h = at(head);
      if (anchor !== head) {
        const [s, e] = anchor < head ? [at(anchor), h] : [h, at(anchor)];
        decos.push({ range: span(s, e), options: { className: `coedit-sel-${k}`, stickiness: 1 } });
      }
      decos.push({ range: span(h, h), options: { beforeContentClassName: `coedit-caret-${k}`, hoverMessage: { value: c.name }, stickiness: 1 } });
    }
    this.decorations.set(decos);
  }
}
