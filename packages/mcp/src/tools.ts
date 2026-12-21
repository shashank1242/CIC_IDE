import { z } from 'zod';

/**
 * CIC's agent tools. Each one maps to a daemon `agent.*` method; the daemon
 * derives the project and pane from the agent's token, so tools never take a
 * project or pane id.
 */
export interface ToolDef {
  name: string;
  method: string;
  description: string;
  input: z.ZodRawShape;
  /** Optional plain-text rendering of the result for the agent. */
  render?: (result: any) => string;
  readOnly: boolean;
}

const snippetId = z.string().describe('A snippet id from cic_search / cic_overview');
const snippetIds = z.array(z.string()).describe('Snippet ids');

const line = (s: { kind: string; qualifiedName: string; file: string; startLine: number; endLine: number; id: string }) =>
  `${s.kind} ${s.qualifiedName.replace(/^#(block|section):/, '')}  ${s.file}:${s.startLine + 1}-${s.endLine + 1}  id=${s.id}`;

export const TOOLS: ToolDef[] = [
  {
    name: 'cic_overview',
    method: 'agent.overview',
    description:
      'Start here. Project map: size, languages, main clusters of code, entry points, the part of the project you look after, your working directory (a git worktree when isolated) and the task you were given.',
    input: {},
    readOnly: true,
    render: (r) =>
      [
        `Project: ${r.project}`,
        `Working directory: ${r.workingDirectory}${r.isolated ? ` (isolated worktree on branch ${r.branch})` : ' (shared project folder)'}`,
        r.setup === 'running' ? "CIC is installing this worktree's dependencies; don't install them yourself. cic_checks_run waits for it." : r.setup === 'failed' ? "Installing this worktree's dependencies failed: run cic_checks_run to see why." : '',
        r.part ? `You look after: ${r.part}` : 'You are the Origin, the project\'s main agent.',
        r.standing ? `\n${r.standing}\n` : '',
        `Index: ${r.snippets} snippets, ${r.links} links. Languages: ${r.languages.map((l: any) => `${l.lang} ${l.files}f`).join(', ')}`,
        r.task ? `\nYour task T-${r.task.number} [${r.task.status}] ${r.task.title}\n${r.task.body}\nSnippets in scope: ${r.task.snippetIds.join(', ') || 'none'}` : '\nNo task assigned yet.',
        `\nClusters of related code:\n${r.clusters.map((g: any) => `- ${g.label} (${g.size} snippets, mostly ${g.area})`).join('\n')}`,
        `\nEntry points:\n${r.entryPoints.map((s: any) => `- ${line(s)}`).join('\n')}`,
      ].filter((l) => l !== '').join('\n'),
  },
  {
    name: 'cic_search',
    method: 'agent.search',
    description: 'Find snippets (functions, classes, types, blocks) by name or file path.',
    input: { query: z.string().describe('Name or path fragment'), limit: z.number().int().min(1).max(100).optional() },
    readOnly: true,
    render: (r) => (r.length ? r.map((s: any) => line(s)).join('\n') : 'No matches.'),
  },
  {
    name: 'cic_snippet',
    method: 'agent.snippet',
    description: 'The code of one snippet plus what it uses and what uses it. Code comes from the main checkout index; read the file in your working directory for your own edits.',
    input: { id: snippetId },
    readOnly: true,
    render: (r) => `${line(r.snippet)}\n\n${r.code}\n\nUses: ${r.uses.join(', ') || 'nothing indexed'}\nUsed by: ${r.usedBy.join(', ') || 'nothing indexed'}`,
  },
  {
    name: 'cic_neighbors',
    method: 'agent.neighbors',
    description: 'Snippets directly linked to a snippet: what it calls/references and what calls/references it.',
    input: { id: snippetId },
    readOnly: true,
    render: (r) =>
      `Uses:\n${r.uses.map((l: any) => `- [${l.kind}] ${line(l.snippet)}`).join('\n') || '- nothing'}\n\nUsed by:\n${r.usedBy.map((l: any) => `- [${l.kind}] ${line(l.snippet)}`).join('\n') || '- nothing'}`,
  },
  {
    name: 'cic_path',
    method: 'agent.path',
    description: 'Shortest chain of links between two snippets (how A reaches B).',
    input: { from: snippetId, to: snippetId },
    readOnly: true,
    render: (r) => (r.path ? r.path.map((s: any, i: number) => `${i}. ${line(s)}`).join('\n') : 'Not connected.'),
  },
  {
    name: 'cic_impact',
    method: 'agent.impact',
    description: 'What could break if a snippet changes: everything that (transitively) depends on it, and the tests that exercise those. Run these tests after editing.',
    input: { id: snippetId, depth: z.number().int().min(1).max(5).optional().describe('How many links upstream (default 3)') },
    readOnly: true,
    render: (r) =>
      `Affected (${r.affected.length}):\n${r.affected.map((s: any) => `- ${line(s)}`).join('\n') || '- nothing'}\n\nTests to run (${r.tests.length}):\n${r.tests.map((s: any) => `- ${line(s)}`).join('\n') || '- none found'}`,
  },
  {
    name: 'cic_intent',
    method: 'agent.intent',
    description: 'Say what you are about to change and why, BEFORE editing. The user sees it live and the reviewer compares your changes against it.',
    input: { text: z.string().describe('One or two sentences'), snippetIds: snippetIds.optional() },
    readOnly: false,
  },
  {
    name: 'cic_tasks',
    method: 'agent.tasks',
    description: 'All tasks on the project board with their status and assignee.',
    input: {},
    readOnly: true,
    render: (r) => r.map((t: any) => `T-${t.number} [${t.status}] ${t.title}${t.paneId ? ` (pane ${t.paneId.slice(0, 8)})` : ''}  id=${t.id}`).join('\n') || 'No tasks.',
  },
  {
    name: 'cic_task_create',
    method: 'agent.task_create',
    description: 'File follow-up work you noticed but should not do now. It goes to the board as queued.',
    input: { title: z.string(), body: z.string().optional(), snippetIds: snippetIds.optional() },
    readOnly: false,
  },
  {
    name: 'cic_task_update',
    method: 'agent.task_update',
    description: 'Mark your task working/queued/cancelled or add a progress note.',
    input: { id: z.string(), status: z.enum(['working', 'queued', 'cancelled']).optional(), note: z.string().optional() },
    readOnly: false,
  },
  {
    name: 'cic_task_complete',
    method: 'agent.task_complete',
    description: 'Finish your task with a short summary of what changed and how you verified it. A verifier reviews it next.',
    input: { id: z.string(), summary: z.string() },
    readOnly: false,
  },
  {
    name: 'cic_claim',
    method: 'agent.claim',
    description: 'Mark snippets you are about to edit so other agents avoid them. Reports any other agent already holding them.',
    input: { snippetIds: snippetIds },
    readOnly: false,
  },
  {
    name: 'cic_release',
    method: 'agent.release',
    description: 'Release snippets you claimed (omit ids to release all of yours).',
    input: { snippetIds: snippetIds.optional() },
    readOnly: false,
  },
  {
    name: 'cic_parts',
    method: 'agent.parts',
    description: 'The parts of the project, each looked after by its own agent: what they are for and whether their agent is asleep, idle or working. Pass a part to see the smaller parts inside it, and what is open and was done lately there.',
    input: { part: z.string().optional().describe('A part id or folder/file path; leave out for the top level') },
    readOnly: true,
    render: (r) =>
      `${r.standing ? `${r.standing}\n\n` : ''}${r.part || 'Origin'}${r.part === r.yours ? ' (you)' : ''} holds:\n` +
      (r.parts.map((p: any) => `- ${p.id}  [${p.kind}, ${p.files} files, ${p.snippets} snippets, agent ${p.agent}]${p.id === r.yours ? ' (you)' : ''}${p.about ? ` ${p.about}` : p.inside.length ? ` ${p.inside.join(', ')}` : ''}`).join('\n') || '- nothing smaller'),
  },
  {
    name: 'cic_handoff',
    method: 'agent.handoff',
    description:
      "Hand work to another part's agent, or share what you found out with it. It starts by itself if it is asleep, has not seen your conversation, and works in its own copy of the merged code, so the context must hold everything it needs: what to do, what you learned, decisions and why, files that matter. Its result comes back to you. Give each piece of work to one part only. If the work needs changes that are not merged yet (yours, or another agent's), pass their task as startFrom.",
    input: {
      to: z.string().describe("The part: an id from cic_parts, a folder or file path, or 'origin'"),
      title: z.string().optional().describe('What should be done, in one line (required for work)'),
      context: z.string().describe('Everything the other agent needs to know'),
      work: z.boolean().optional().describe('false to only share context, with nothing to do (default true)'),
      snippetIds: snippetIds.optional(),
      startFrom: z.string().optional().describe("A task whose changes this work needs although they are not merged yet, e.g. 'T-5' (your own task counts). The other agent's copy starts from that code as it is right now, and CIC ships that task first"),
      handoffId: z.string().optional().describe('Only when CIC asked you to write the context of a handoff: its id'),
    },
    readOnly: false,
    render: (r) => `Handed to ${r.toPart || 'the Origin'} (${r.state}).${r.kind === 'work' ? ' Its result will come back to you; carry on with your own work.' : ''}`,
  },
  {
    name: 'cic_relevant',
    method: 'agent.relevant',
    description:
      'The parts of the project that matter for a goal, ranked, each with one line saying why (from what the parts are for, their ties, notes and recent work). Wakes nobody. Use it to choose the few members of a subtree, and leave the rest out.',
    input: { goal: z.string().describe('The goal in one sentence'), limit: z.number().int().min(1).max(30).optional().describe('How many parts at most (default 8)') },
    readOnly: true,
    render: (r) =>
      (r.parts.length ? r.parts.map((p: any) => `- ${p.part || 'origin'}  [${p.kind}, agent ${p.agent}] ${p.why}`).join('\n') : 'No part stands out for this goal: do it yourself, or look with cic_parts.') +
      (r.notChosen ? `\n(${r.notChosen} other parts do not seem to matter.)` : ''),
  },
  {
    name: 'cic_subtree',
    method: 'agent.subtree',
    description:
      'Open a subtree from your pane: wake only the parts the goal needs, each with one ask. Each member gets a short letter with the goal, its ask and its own part, nothing else, and they work at the same time. When all have reported, one merged result is typed into your terminal. Choose members with cic_relevant; fewer is better.',
    input: {
      goal: z.string().describe('What the whole process is for, in one sentence'),
      members: z
        .array(z.object({ part: z.string().describe('A part id from cic_relevant or cic_parts, or a folder/file path'), ask: z.string().describe('What this part should find out or do') }))
        .describe('The parts to wake, each with its own ask'),
    },
    readOnly: false,
    render: (r) =>
      `Opened S-${r.number} (depth ${r.depth}) with ${r.members.filter((m: any) => m.state !== 'left-out').map((m: any) => m.part || 'origin').join(', ')}.` +
      `${r.members.some((m: any) => m.state === 'left-out') ? ` Left out: ${r.members.filter((m: any) => m.state === 'left-out').map((m: any) => m.part || 'origin').join(', ')}.` : ''}` +
      ' Their merged result will be typed here; carry on meanwhile.',
  },
  {
    name: 'cic_ask',
    method: 'agent.ask',
    description: 'Inside a subtree: ask another part one question and get one answer back, typed into your terminal. The part need not be a member; its agent wakes if it is asleep. Ask instead of reading its code.',
    input: { part: z.string().describe('The part to ask'), question: z.string().describe('One question') },
    readOnly: false,
    render: (r) => `Asked ${r.part || 'the Origin'} (S-${r.subtree}, question ${r.askId}). The answer will be typed here; carry on meanwhile.`,
  },
  {
    name: 'cic_fetch',
    method: 'agent.fetch',
    description: 'Inside a subtree: record that you brought in information from outside the project just now (a web page, docs), where from and why. Get it with your own tools first; CIC only records and shows it.',
    input: {
      source: z.string().describe('Where it came from: a URL or a document name'),
      why: z.string().describe('Why it was needed, in one line'),
      size: z.number().int().min(0).optional().describe('About how many characters you read'),
    },
    readOnly: false,
    render: () => 'Recorded.',
  },
  {
    name: 'cic_report',
    method: 'agent.report',
    description:
      "Report to your subtree in one paragraph: what you found or changed, decisions and why, and what the others need to know. To answer a question from cic_ask, pass its askId instead.",
    input: { summary: z.string().describe('One paragraph'), askId: z.string().optional().describe('Only when answering a question: its id') },
    readOnly: false,
    render: (r) => (r.merged ? `Reported to S-${r.subtree}: everyone has answered, so its root gets the merged result now.` : `Reported to S-${r.subtree}.`),
  },
  {
    name: 'cic_build_on',
    method: 'agent.build_on',
    description:
      "Bring another task's changes into your copy of the code before they are merged, when your work needs them (say, a type another part just added). Your copy then starts from that code as it is right now, with your own changes on top, not committed. Call it again to get a newer version. CIC remembers it and ships that task first. Your copy can build on one task at a time.",
    input: { task: z.string().describe("The task, e.g. 'T-5' (cic_tasks lists them)") },
    readOnly: false,
    render: (r) =>
      (r.merged ? `T-${r.number} is merged already: your copy now starts from the latest code, with your own changes on top.` : `Your copy now starts from T-${r.number} "${r.title}", with your own changes on top. Leave its changes to its agent. Files may differ from what you read earlier.`) +
      (r.clash.length ? `\nYou both changed the same lines in: ${r.clash.join(', ')}. Those files now hold conflict markers, with the other task's version first and yours second: settle them before you go on.` : ''),
  },
  {
    name: 'cic_note',
    method: 'agent.note',
    description:
      'Leave a short note with the part you look after, for the people and agents who come after you: something you found out that the code does not show, such as a decision and its reason, an order that matters, a trap, or what is not covered. One thought per note, in plain words. Not for progress: your task summary is kept as a note by itself.',
    input: { text: z.string().max(600).describe('One to three sentences') },
    readOnly: false,
    render: (r) => `Kept with ${r.part || 'the Origin'}.`,
  },
  {
    name: 'cic_message',
    method: 'agent.message',
    description: 'Send a message to another agent pane (or to all agents with to=null).',
    input: { to: z.string().nullable().describe('Pane id from cic_agents, or null for everyone'), text: z.string() },
    readOnly: false,
  },
  {
    name: 'cic_messages',
    method: 'agent.messages',
    description: 'Read new messages from other agents.',
    input: {},
    readOnly: false,
    render: (r) => r.map((m: any) => `[${new Date(m.createdAt).toISOString()}] from ${m.from}${m.to ? '' : ' (to all)'}: ${m.text}`).join('\n') || 'No new messages.',
  },
  {
    name: 'cic_agents',
    method: 'agent.agents',
    description: 'Other agent panes in this project: who they are, their task and intent.',
    input: {},
    readOnly: true,
    render: (r) => r.map((a: any) => `${a.paneId}  ${a.agent} "${a.title}" in ${a.part || 'Origin'} [${a.status}] task=${a.task ?? '-'} intent=${a.intent ?? '-'}`).join('\n') || 'No other agents.',
  },
  {
    name: 'cic_checks_run',
    method: 'agent.checks_run',
    description:
      "Run the project's configured checks (tests, lint, typecheck) on the code in your working directory (for verifiers: the work under review). Waits for the result. Use this instead of running tests yourself so CIC records that the code was verified.",
    input: {},
    readOnly: false,
    render: (r) =>
      `Checks ${r.status.toUpperCase()}${r.note ? `\n${r.note}` : ''}\n` +
      r.results
        .map((c: any) => `- ${c.name} (${c.command}): ${c.timedOut ? 'TIMED OUT' : c.exitCode === 0 ? 'passed' : `failed (exit ${c.exitCode})`} in ${Math.round(c.durationMs / 1000)}s${c.exitCode === 0 ? '' : `\n${c.output.slice(-3000)}`}`)
        .join('\n'),
  },
  {
    name: 'cic_verification_status',
    method: 'agent.verification_status',
    description: 'Whether the current code was verified by checks (verified / checks_altered = passed, but the change touched the tests or how they run, so a person must approve / failed / checked_then_edited / never_checked), plus suspicious patterns ("smells") in the diff such as skipped tests, deleted assertions or a changed test command.',
    input: { paneId: z.string().optional().describe('Pane to inspect (default: yours, or the one you review)') },
    readOnly: true,
    render: (r) =>
      `State: ${r.state}${r.evidence ? `\nEvidence: ${r.evidence}` : ''}\nSmells:\n${r.smells.map((s: any) => `- [${s.rule}] ${s.file}${s.line ? `:${s.line}` : ''} ${s.message}`).join('\n') || '- none'}`,
  },
  {
    name: 'cic_diff',
    method: 'agent.diff',
    description: "The full diff of a task's work against its starting point (default: the work you are reviewing, or your own), with per-file attention hints.",
    input: { taskId: z.string().optional(), maxChars: z.number().int().min(1000).max(400000).optional() },
    readOnly: true,
    render: (r) =>
      `Branch: ${r.branch ?? '(shared folder)'}\nFiles:\n${r.files.map((f: any) => `- ${f.file} [${f.status}] +${f.additions} -${f.deletions} attention=${f.attention}`).join('\n') || '- none'}\n\n${r.diff}${r.truncated ? '\n[diff truncated; pass a larger maxChars]' : ''}`,
  },
  {
    name: 'cic_report_submit',
    method: 'agent.report_submit',
    description: '(Verifier/reviewer panes) Submit your verdict on a task with findings tied to snippets or file+line. needs_changes/fail sends the findings back to the worker agent.',
    input: {
      taskId: z.string(),
      verdict: z.enum(['pass', 'needs_changes', 'fail']),
      summary: z.string(),
      findings: z
        .array(
          z.object({
            severity: z.enum(['blocker', 'major', 'minor', 'info']),
            message: z.string(),
            snippetId: z.string().optional(),
            file: z.string().optional(),
            line: z.number().int().min(1).optional(),
          }),
        )
        .optional(),
    },
    readOnly: false,
  },
  {
    name: 'cic_skills',
    method: 'agent.skills',
    description: "The project's skills: reusable team instructions (how to verify, review, release, style rules). Read the ones that fit your task with cic_skill.",
    input: {},
    readOnly: true,
    render: (r) => r.map((s: any) => `- ${s.name}: ${s.description}`).join('\n') || 'No skills enabled for this project.',
  },
  {
    name: 'cic_skill',
    method: 'agent.skill',
    description: 'The full instructions of one skill by name (from cic_skills). Follow them for the matching work.',
    input: { name: z.string().describe('Skill name, e.g. cic-graph-navigator') },
    readOnly: true,
    render: (r) => `# ${r.name}\n${r.description}\n\n${r.body}`,
  },
];

/** Translate tool arguments into daemon params (only fields that differ). */
export function toParams(tool: ToolDef, args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(args ?? {})) if (v !== undefined) out[k] = v;
  if (tool.method === 'agent.release' && out.snippetIds === undefined) out.snippetIds = null;
  return out;
}
