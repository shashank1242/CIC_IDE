import { z } from 'zod';
import { SnippetDetail } from './models.js';

/**
 * Live co-editing of a snippet. Everyone who opens the same snippet edits one
 * shared document (a Yjs CRDT held by the daemon); keystrokes and cursors are
 * relayed as they happen. Saving writes the shared text to the file, whoever
 * presses Save, and is still refused if the file changed underneath.
 *
 * Yjs updates and relative cursor positions travel base64-encoded.
 */

const Id = z.string().min(1).max(200);
const Ok = z.object({ ok: z.boolean() });
/** base64 of binary Yjs data (one JSON frame is at most 1 MiB). */
const B64 = z.string().max(1_000_000).regex(/^[A-Za-z0-9+/]*={0,2}$/);

export const CoeditMember = z.object({
  /** One browser tab: a person may have several. */
  conn: z.string(),
  userId: z.string(),
  name: z.string(),
  color: z.string(),
});
export type CoeditMember = z.infer<typeof CoeditMember>;

export const CoeditState = z.object({
  /** Changes whenever the room is recreated (everyone left), so stale clients notice. */
  roomId: z.string(),
  projectId: z.string(),
  /** Follows a rename on save. */
  snippetId: z.string(),
  members: z.array(CoeditMember),
  /** The shared text differs from the file. */
  dirty: z.boolean(),
  /** userIds who changed the text since it last matched the file. */
  editors: z.array(z.string()),
  /** The file changed underneath unsaved shared edits: saving will be refused. */
  stale: z.boolean(),
  /** The snippet no longer exists in the index. */
  gone: z.boolean(),
  saving: z.boolean(),
  lastSave: z.object({ by: z.string(), at: z.number() }).nullable(),
});
export type CoeditState = z.infer<typeof CoeditState>;

export const CoeditCursor = z.object({
  roomId: z.string(),
  conn: z.string(),
  userId: z.string(),
  name: z.string(),
  color: z.string(),
  /** Encoded Yjs relative positions; null = no cursor (editor not focused). */
  anchor: z.string().nullable(),
  head: z.string().nullable(),
});
export type CoeditCursor = z.infer<typeof CoeditCursor>;

export const CoeditJoined = CoeditState.extend({
  /** Your connection id in the room (your own cursor is not drawn). */
  you: z.string(),
  /** The whole shared document as one Yjs update. */
  update: z.string(),
  cursors: z.array(CoeditCursor),
});
export type CoeditJoined = z.infer<typeof CoeditJoined>;

export const CoeditMethods = {
  /** Open the shared document of a snippet (leaves any other room this tab is in). */
  'coedit.join': { params: z.object({ projectId: Id, snippetId: Id }).strict(), result: CoeditJoined },
  /** A local change, as a Yjs update. */
  'coedit.update': { params: z.object({ roomId: Id, update: B64 }).strict(), result: Ok },
  'coedit.cursor': { params: z.object({ roomId: Id, anchor: B64.nullable(), head: B64.nullable() }).strict(), result: Ok },
  'coedit.leave': { params: z.object({ roomId: Id }).strict(), result: Ok },
  /** Write the shared text to the file (for everyone in the room). */
  'coedit.save': { params: z.object({ roomId: Id }).strict(), result: SnippetDetail },
  /** Throw away everyone's unsaved edits: the text goes back to what the file has now. */
  'coedit.discard': { params: z.object({ roomId: Id }).strict(), result: Ok },
} as const;
