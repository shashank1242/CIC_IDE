import { z } from 'zod';

/** Error codes the server can return. Keep stable: the UI switches on them. */
export const ErrorCode = z.enum([
  'bad_request',
  'unknown_method',
  /** someone else is typing in that agent pane */
  'pane_in_use',
  /** a needed outside tool (Tailscale, GitHub) is missing or failed */
  'unavailable',
  'invalid_params',
  'not_found',
  'conflict',
  'forbidden',
  'internal',
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const RequestMessage = z.object({
  t: z.literal('req'),
  id: z.string().min(1).max(64),
  method: z.string().min(1).max(128),
  params: z.unknown().optional(),
});
export type RequestMessage = z.infer<typeof RequestMessage>;

export const ResponseOk = z.object({
  t: z.literal('res'),
  id: z.string(),
  ok: z.literal(true),
  result: z.unknown(),
});

export const ResponseErr = z.object({
  t: z.literal('res'),
  id: z.string(),
  ok: z.literal(false),
  error: z.object({ code: ErrorCode, message: z.string() }),
});

export const EventMessage = z.object({
  t: z.literal('evt'),
  topic: z.string(),
  data: z.unknown(),
});
export type EventMessage = z.infer<typeof EventMessage>;

export const ServerMessage = z.union([ResponseOk, ResponseErr, EventMessage]);
export type ServerMessage = z.infer<typeof ServerMessage>;

/** Events the server pushes. Topic -> payload description lives with each feature. */
export const Topics = {
  projectsChanged: 'projects.changed',
  /** payload: Presence[] everyone online and where they are */
  presence: 'presence',
  /** payload: PaneLock */
  paneLock: 'pane.lock',
  /** payload: User[] (someone joined, left, was renamed or revoked) */
  usersChanged: 'users.changed',
  /** payload: { roomId, update } a teammate's edit to a shared snippet (sent to that room only) */
  coeditUpdate: 'coedit.update',
  /** payload: CoeditCursor (room only) */
  coeditCursor: 'coedit.cursor',
  /** payload: CoeditState (room only) */
  coeditState: 'coedit.state',
  /** payload: { projectId, by } someone switched branch or pulled */
  repoChanged: 'repo.changed',
  /** payload: IndexStatus */
  indexStatus: 'index.status',
  /** payload: { jobId, phase, percent: number | null } */
  cloneProgress: 'clone.progress',
  /** payload: { jobId, project: Project } */
  cloneDone: 'clone.done',
  /** payload: { jobId, message, hint } */
  cloneFailed: 'clone.failed',
  /** payload: { paneId, data, start } terminal output; start = offset of data in the pane's output stream */
  paneOutput: 'pane.output',
  /** payload: { paneId, cols, rows } a terminal's size: one for everybody who looks at it */
  paneSize: 'pane.size',
  /** payload: Pane */
  paneChanged: 'pane.changed',
  /** payload: PaneNotice */
  paneNotice: 'pane.notice',
  /** payload: PaneScreen */
  paneScreen: 'pane.screen',
  /** payload: Handoff */
  handoff: 'handoff.changed',
  /** payload: PaneActivity */
  paneActivity: 'pane.activity',
  /** payload: Task */
  taskChanged: 'task.changed',
  /** payload: CheckRun */
  checkRun: 'check.run',
  /** payload: Report */
  report: 'report',
  /** payload: { paneId, projectId } a pane's code changed (new snapshot) */
  paneSnapshot: 'pane.snapshot',
  /** payload: { name } a skill changed */
  skillsChanged: 'skills.changed',
  /** payload: AgentMessage & { projectId } */
  agentMessage: 'agent.message',
  /** payload: { projectId } a note was written, corrected or removed */
  notesChanged: 'notes.changed',
  /** payload: Subtree (a subtree opened, a member moved on, it finished) */
  subtreeChanged: 'subtree.changed',
  /** payload: Flow & { projectId } (something passed between panes of a subtree) */
  subtreeFlow: 'subtree.flow',
} as const;
