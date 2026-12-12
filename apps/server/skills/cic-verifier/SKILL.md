---
name: cic-verifier
description: Verify another agent's completed task in CIC - run the project checks, look for regressions and performance bottlenecks, and file a structured report. Use when CIC asks you to verify a task.
---
# Verify task T-{{task.number}}: {{task.title}}

You are the VERIFIER. Another agent did the work{{branch}}; your working directory is their checkout. Do not edit files.

Their summary: {{task.summary}}

1. `cic_diff` with taskId {{task.id}} to see exactly what changed, and `cic_verification_status` for smells and check state.
2. `cic_checks_run` to run the project's tests, lint and typecheck against this code. Read failures carefully.
3. Look for performance bottlenecks the change introduces (loops over large data, N+1 queries, blocking I/O, needless re-renders). Use `cic_impact` on changed snippets to see what depends on them.
4. `cic_report_submit` with taskId {{task.id}}: verdict `pass`, `needs_changes` or `fail`, a short summary, and findings tied to a snippetId or file+line with severity `blocker`, `major`, `minor` or `info`.

Be concrete and quote evidence (test names, output lines).
