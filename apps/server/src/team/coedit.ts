import crypto from 'node:crypto';
import * as Y from 'yjs';
import { Topics, type CoeditCursor, type CoeditJoined, type CoeditState, type Project, type SnippetDetail } from '@cic/protocol';
import { RpcError } from '../errors.js';
import type { Hub } from '../hub.js';
import type { IndexStore } from '../indexing/store.js';

/** The editor works in LF; saving puts the file's own line endings back. */
const lf = (s: string) => s.replace(/\r\n?/g, '\n');
const toB64 = (u: Uint8Array) => Buffer.from(u).toString('base64');
const fromB64 = (s: string) => new Uint8Array(Buffer.from(s, 'base64'));

/** Unsaved shared edits survive everyone dropping off this long: going to look at another terminal must not cost them. */
const EMPTY_ROOM_GRACE_MS = 12 * 3600_000;
/** Origin of changes the daemon makes itself (file changed, discard). */
const SERVER = 'server';

interface Person {
  id: string;
  name: string;
  color: string;
}

interface Member {
  conn: string;
  userId: string;
  name: string;
  color: string;
  anchor: string | null;
  head: string | null;
}

interface Room {
  id: string;
  projectId: string;
  snippetId: string;
  doc: Y.Doc;
  text: Y.Text;
  /** The snippet's code in the file (as indexed): saving is refused if the file no longer has it. */
  baseline: string;
  members: Map<string, Member>;
  editors: Set<string>;
  dirty: boolean;
  stale: boolean;
  gone: boolean;
  saving: Promise<SnippetDetail> | null;
  lastSave: { by: string; at: number } | null;
  emptyTimer: NodeJS.Timeout | null;
}

export interface CoeditDeps {
  hub: Hub;
  indexStore: IndexStore;
  /** Throws not_found for unknown projects. */
  project(id: string): Project;
  save(project: Project, snippetId: string, code: string, expected: string): Promise<SnippetDetail>;
}

/**
 * Shared editing documents, one per open snippet. The daemon holds the Yjs
 * document: it relays each tab's changes to the others in the room, keeps the
 * text in step with the file when nobody has unsaved edits, and saves the
 * shared text when anyone asks.
 */
export class CoeditService {
  private readonly rooms = new Map<string, Room>();
  /** conn -> roomId: a tab is in at most one room (its Inspector shows one snippet). */
  private readonly byConn = new Map<string, string>();

  constructor(private readonly deps: CoeditDeps) {}

  join(person: Person, conn: string, projectId: string, snippetId: string): CoeditJoined {
    this.deps.project(projectId);
    const current = this.byConn.get(conn);
    let room = this.find(projectId, snippetId);
    if (current && current !== room?.id) this.leave(conn);
    if (!room) {
      const loc = this.deps.indexStore.location(projectId, snippetId);
      if (!loc) throw new RpcError('not_found', 'That snippet no longer exists (the file changed). Reopen it.');
      room = this.create(projectId, snippetId, loc.code);
    }
    if (room.emptyTimer) {
      clearTimeout(room.emptyTimer);
      room.emptyTimer = null;
    }
    room.members.set(conn, { conn, userId: person.id, name: person.name, color: person.color, anchor: null, head: null });
    this.byConn.set(conn, room.id);
    this.publish(room);
    return {
      ...this.state(room),
      you: conn,
      update: toB64(Y.encodeStateAsUpdate(room.doc)),
      cursors: [...room.members.values()].filter((m) => m.conn !== conn && (m.anchor || m.head)).map((m) => this.cursorOf(room, m)),
    };
  }

  update(conn: string, roomId: string, update: string): void {
    const { room, member } = this.member(conn, roomId);
    try {
      Y.applyUpdate(room.doc, fromB64(update), conn);
    } catch {
      throw new RpcError('invalid_params', 'Malformed edit');
    }
    // The doc's update listener relays it and tracks who edited.
    const newEditor = !room.editors.has(member.userId);
    room.editors.add(member.userId);
    this.recompute(room, newEditor);
  }

  cursor(conn: string, roomId: string, anchor: string | null, head: string | null): void {
    const { room, member } = this.member(conn, roomId);
    member.anchor = anchor;
    member.head = head;
    this.deps.hub.sendTo(this.others(room, conn), Topics.coeditCursor, this.cursorOf(room, member));
  }

  /** This tab left the room (closed the snippet, or its connection closed). */
  leave(conn: string, roomId?: string): void {
    const id = this.byConn.get(conn);
    if (!id || (roomId && roomId !== id)) return;
    this.byConn.delete(conn);
    const room = this.rooms.get(id);
    if (!room) return;
    room.members.delete(conn);
    if (room.members.size > 0) {
      this.publish(room);
      return;
    }
    if (room.saving) return; // dropped when the save finishes
    if (!room.dirty) return this.destroy(room);
    room.emptyTimer = setTimeout(() => {
      if (room.members.size === 0) this.destroy(room);
    }, EMPTY_ROOM_GRACE_MS);
    room.emptyTimer.unref();
  }

  async save(person: Person, conn: string, roomId: string): Promise<SnippetDetail> {
    const { room } = this.member(conn, roomId);
    while (room.saving) await room.saving.catch(() => undefined);
    if (room.gone) throw new RpcError('not_found', 'That snippet no longer exists in the file. Copy what you need, then discard.');
    const code = room.text.toString();
    const project = this.deps.project(room.projectId);
    room.saving = this.deps.save(project, room.snippetId, code, room.baseline);
    this.publish(room);
    try {
      const detail = await room.saving;
      room.snippetId = detail.id;
      room.baseline = this.deps.indexStore.location(room.projectId, detail.id)?.code ?? detail.code;
      room.stale = false;
      room.gone = false;
      // Unchanged while saving: show the snippet as it now is (an edit that added
      // a second definition leaves just this one here, as after a reload).
      if (room.text.toString() === code) this.setText(room, lf(room.baseline));
      room.lastSave = { by: person.name, at: Date.now() };
      return detail;
    } finally {
      room.saving = null;
      this.recompute(room, true);
      if (room.members.size === 0) this.destroy(room);
    }
  }

  /** Back to what the file has now, for everyone in the room. */
  discard(conn: string, roomId: string): void {
    const { room } = this.member(conn, roomId);
    if (room.saving) throw new RpcError('conflict', 'A save is in progress');
    const loc = this.deps.indexStore.location(room.projectId, room.snippetId);
    if (!loc) throw new RpcError('not_found', 'That snippet no longer exists in the file.');
    room.baseline = loc.code;
    room.stale = false;
    room.gone = false;
    this.setText(room, lf(loc.code));
    this.recompute(room, true);
  }

  /**
   * The project was re-indexed (an agent, a teammate's save, an editor outside
   * CIC). Rooms without unsaved edits follow the file; rooms with unsaved edits
   * are marked stale, so nobody overwrites the newer file by accident.
   */
  onIndexed(projectId: string): void {
    for (const room of this.rooms.values()) {
      if (room.projectId !== projectId || room.saving) continue;
      const loc = this.deps.indexStore.location(projectId, room.snippetId);
      if (!loc) {
        if (!room.gone) {
          room.gone = true;
          this.publish(room);
        }
        continue;
      }
      const wasGone = room.gone;
      room.gone = false;
      if (loc.code === room.baseline) {
        if (wasGone) this.publish(room);
        continue;
      }
      if (!room.dirty || lf(loc.code) === room.text.toString()) {
        room.baseline = loc.code;
        room.stale = false;
        this.setText(room, lf(loc.code));
      } else {
        room.stale = true;
      }
      this.recompute(room, true);
    }
  }

  /** Rooms (for tests and diagnostics). */
  list(): CoeditState[] {
    return [...this.rooms.values()].map((r) => this.state(r));
  }

  close(): void {
    for (const room of [...this.rooms.values()]) this.destroy(room);
    this.byConn.clear();
  }

  // ---------------------------------------------------------------- internals

  private create(projectId: string, snippetId: string, code: string): Room {
    const doc = new Y.Doc();
    const text = doc.getText('code');
    const room: Room = {
      id: crypto.randomBytes(12).toString('base64url'),
      projectId,
      snippetId,
      doc,
      text,
      baseline: code,
      members: new Map(),
      editors: new Set(),
      dirty: false,
      stale: false,
      gone: false,
      saving: null,
      lastSave: null,
      emptyTimer: null,
    };
    doc.transact(() => text.insert(0, lf(code)), SERVER);
    // Relay every change to the tabs that did not make it.
    doc.on('update', (update: Uint8Array, origin: unknown) => {
      const targets = typeof origin === 'string' && origin !== SERVER ? this.others(room, origin) : room.members.keys();
      this.deps.hub.sendTo(targets, Topics.coeditUpdate, { roomId: room.id, update: toB64(update) });
    });
    this.rooms.set(room.id, room);
    return room;
  }

  private destroy(room: Room): void {
    if (room.emptyTimer) clearTimeout(room.emptyTimer);
    for (const conn of room.members.keys()) this.byConn.delete(conn);
    room.doc.destroy();
    this.rooms.delete(room.id);
  }

  private find(projectId: string, snippetId: string): Room | undefined {
    for (const r of this.rooms.values()) if (r.projectId === projectId && r.snippetId === snippetId) return r;
    return undefined;
  }

  private member(conn: string, roomId: string): { room: Room; member: Member } {
    const room = this.rooms.get(roomId);
    const member = room?.members.get(conn);
    if (!room || !member) throw new RpcError('not_found', 'This snippet was closed for editing. Reopen it.');
    return { room, member };
  }

  private *others(room: Room, conn: string): Iterable<string> {
    for (const c of room.members.keys()) if (c !== conn) yield c;
  }

  /** Replace the text with the smallest edit (keeps everyone's cursors where they were). */
  private setText(room: Room, next: string): void {
    const cur = room.text.toString();
    if (cur === next) return;
    let start = 0;
    const max = Math.min(cur.length, next.length);
    while (start < max && cur.charCodeAt(start) === next.charCodeAt(start)) start++;
    let end = 0;
    while (end < max - start && cur.charCodeAt(cur.length - 1 - end) === next.charCodeAt(next.length - 1 - end)) end++;
    room.doc.transact(() => {
      if (cur.length - start - end > 0) room.text.delete(start, cur.length - start - end);
      const ins = next.slice(start, next.length - end);
      if (ins) room.text.insert(start, ins);
    }, SERVER);
  }

  /** Recompute "unsaved" and tell the room if anything about it changed. */
  private recompute(room: Room, force = false): void {
    const dirty = room.text.toString() !== lf(room.baseline);
    const changed = dirty !== room.dirty;
    room.dirty = dirty;
    if (!dirty) {
      room.editors.clear();
      room.stale = false;
    }
    if (changed || force) this.publish(room);
  }

  private publish(room: Room): void {
    this.deps.hub.sendTo(room.members.keys(), Topics.coeditState, this.state(room));
  }

  private state(room: Room): CoeditState {
    return {
      roomId: room.id,
      projectId: room.projectId,
      snippetId: room.snippetId,
      members: [...room.members.values()].map(({ conn, userId, name, color }) => ({ conn, userId, name, color })),
      dirty: room.dirty,
      editors: [...room.editors],
      stale: room.stale,
      gone: room.gone,
      saving: room.saving !== null,
      lastSave: room.lastSave,
    };
  }

  private cursorOf(room: Room, m: Member): CoeditCursor {
    return { roomId: room.id, conn: m.conn, userId: m.userId, name: m.name, color: m.color, anchor: m.anchor, head: m.head };
  }
}
