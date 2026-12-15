import { z } from 'zod';
import { PartId } from './parts.js';

/**
 * What agents and people wrote down about a part, so the next one knows it too (after idle-c). What an
 * agent says when it finishes a task becomes one; agents can leave one on purpose, and people can write,
 * correct or remove them. A correction by a person is never overwritten.
 */
export const Note = z.object({
  id: z.string(),
  projectId: z.string(),
  part: PartId,
  text: z.string(),
  /** "user:<id>", or the pane of the agent that wrote it. */
  by: z.string(),
  /** The person who corrected it ("user:<id>"), if anyone. */
  editedBy: z.string().nullable(),
  /** What an agent said when it finished this task; null when the note was left on purpose. */
  taskId: z.string().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Note = z.infer<typeof Note>;
export const NOTE_MAX = 4000;

const Id = z.string().min(1).max(100);
export const NoteMethods = {
  'notes.list': { params: z.object({ projectId: Id }).strict(), result: z.array(Note) },
  /** Write a note, or correct one (`id`). */
  'notes.save': {
    params: z.object({ projectId: Id, id: Id.optional(), part: PartId, text: z.string().trim().min(1).max(NOTE_MAX) }).strict(),
    result: z.object({ id: z.string() }),
  },
  'notes.remove': { params: z.object({ projectId: Id, id: Id }).strict(), result: z.object({ removed: z.boolean() }) },
} as const;

export const NoteAgentMethods = {
  'agent.note': { params: z.object({ text: z.string().trim().min(1).max(600) }).strict(), result: z.object({ id: z.string(), part: PartId }) },
} as const;
