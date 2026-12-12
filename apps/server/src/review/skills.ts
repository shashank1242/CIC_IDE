import type { Task } from '@cic/protocol';

/**
 * Built-in role instructions pasted into verifier/reviewer panes. (The Skill
 * Manager in M5 turns these into editable cic-verifier / cic-reviewer skills.)
 */
export function verifierPrompt(task: Task, branch: string | null): string {
  return `[CIC verify T-${task.number}] ${task.title}
You are the VERIFIER for this task. Another agent did the work${branch ? ` on branch ${branch}` : ''}; your working directory is your own copy of their code, frozen when this review started. Run and read anything; edits here go nowhere, and if you change code your check results stop counting.
Their summary: ${task.summary ?? '(none)'}
1. cic_diff with taskId ${task.id} to see exactly what changed; cic_verification_status for smells and check state.
2. cic_checks_run to run the project's tests/lint/typecheck against this code. Read failures carefully.
3. Look for performance bottlenecks the change introduces (loops over large data, N+1 queries, blocking I/O, needless re-renders) using cic_impact on changed snippets to see what depends on them.
4. cic_report_submit with taskId ${task.id}: verdict pass | needs_changes | fail, a short summary, and findings tied to snippetId or file+line with severity blocker | major | minor | info.
Be concrete and quote evidence (test names, output lines).`;
}

export function reviewerPrompt(task: Task, branch: string | null): string {
  return `[CIC review T-${task.number}] ${task.title}
You are the CODE REVIEWER for this task. Another agent wrote the change${branch ? ` on branch ${branch}` : ''}; your working directory is your own copy of their code, frozen when this review started. Run and read anything; edits here go nowhere, and if you change code your check results stop counting.
Task: ${task.body || task.title}
Their stated intent: ${task.intent ?? '(none)'}   Their summary: ${task.summary ?? '(none)'}
1. cic_diff with taskId ${task.id}; read the changed snippets with cic_snippet and what depends on them with cic_impact.
2. Check: does the change match the intent; correctness and edge cases; error handling; security (injection, secrets, unsafe input); tests that really cover the change (not weakened); naming and clarity.
3. cic_report_submit with taskId ${task.id}: verdict pass | needs_changes | fail, a summary, and findings tied to snippetId or file+line with severity blocker | major | minor | info.`;
}

export function reviewFeedbackPrompt(task: Task, verdict: string, summary: string, findings: { severity: string; message: string; file: string | null; line: number | null }[]): string {
  const list = findings.length
    ? findings.map((f) => `- [${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''}: ` : ''}${f.message}`).join('\n')
    : '- (no specific findings)';
  return `[CIC review of T-${task.number}] verdict: ${verdict}
${summary}
${list}
Please address these, re-run checks with cic_checks_run, and call cic_task_complete for task ${task.id} again.`;
}
