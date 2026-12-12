---
name: cic-graph-navigator
description: How to explore and change a codebase with CIC's graph tools (search, snippets, neighbours, impact, claims, intent). Use at the start of any coding task inside CIC.
---
# Working with the CIC graph

CIC indexes the project as a graph of snippets (functions, classes, types, blocks) and the links between them (calls, references, imports, tests).

- Start with `cic_overview`: your task, working directory, main code clusters and entry points.
- Find code with `cic_search`, read it with `cic_snippet`, and follow links with `cic_neighbors`. Use `cic_path` to see how one snippet reaches another.
- Before changing a snippet, run `cic_impact` on it: it lists everything that depends on it and the tests to run.
- Say what you are about to do with `cic_intent`, and `cic_claim` the snippets you will edit so other agents avoid them.
- Verify with `cic_checks_run` (not your own test command) so CIC records that this exact code passed.
- Finish with `cic_task_complete` and a summary of what changed and how you verified it. File follow-ups with `cic_task_create` instead of widening your task.
