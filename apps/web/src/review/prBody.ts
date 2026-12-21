import { agentWords, type Review, type Task } from '@cic/protocol';

/** Default PR description: the task, what the agent said, and how it was verified. */
export function prBody(task: Task | undefined, review: Review | null): string {
  const parts: string[] = [];
  if (task) {
    parts.push(`## ${task.title}`, task.body || '');
    if (task.intent) parts.push(`**Intent:** ${task.intent}`);
    // Not what it said of its checks or commits: that is stale by now, and the verification below says it as it is.
    const words = agentWords(task.summary);
    if (words) parts.push(`**Summary:** ${words}`);
  }
  if (review) {
    parts.push('### Verification', `- Checks: **${review.state.replace(/_/g, ' ')}**${review.evidence ? ` (${review.evidence})` : ''}`);
    for (const s of review.smells) parts.push(`- ⚠ ${s.rule.replace(/_/g, ' ')}: ${s.message} (${s.file}${s.line ? `:${s.line}` : ''})`);
    const r = review.reports[0];
    if (r) {
      parts.push(`### ${r.kind === 'reviewer' ? 'Review' : 'Verifier'}: ${r.verdict.replace('_', ' ')}`, r.summary);
      for (const f of r.findings) parts.push(`- [${f.severity}] ${f.message}${f.file ? ` (${f.file}${f.line ? `:${f.line}` : ''})` : ''}`);
    }
  }
  parts.push('', '_Prepared with CIC: verified changes from agent work._');
  return parts.filter((p, i) => p !== '' || i === parts.length - 2).join('\n\n');
}
