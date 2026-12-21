---
name: cic-subtrees
description: How to swarm only the panes a task needs (cic_relevant, cic_subtree, cic_ask, cic_fetch, cic_report). Use when work spans several parts of the project, or needs facts that other parts hold.
---
# Subtrees: wake only the panes that matter

Every part of the project has an agent of its own. A subtree is one process: you, its root, wake only the parts your goal needs, each gets a short letter about its own part, they work at the same time, and you get one merged result back. Everything that passes between them is recorded and shown to people.

## When to open one
- The work spans several parts, or you need facts held by other parts (how a type is used, when something is ready, what a module promises).
- Not for a question or a change you can do in one or two files yourself. Not to hand over a single piece of work: that is `cic_handoff`.

## Choosing members
1. Call `cic_relevant` with the goal in one sentence. It ranks the parts that matter, each with why, from what CIC knows of them. Nothing is woken yet.
2. Choose the fewest parts that can answer. Leave the rest out: every member costs a whole agent, and every letter fills a conversation. Parts you considered and did not choose are shown as left out, so nobody wonders.
3. Call `cic_subtree` with the goal and, for each member, one `ask`: what that part should find out or do, in a sentence or two. Write what only you know into the ask; CIC adds the goal and the member's own part, nothing more.

## While it runs
- Ask instead of pre-loading: when you, or a member, need one fact from another part, call `cic_ask` with that part and one question. The answer comes back into your terminal. The asked part need not be a member.
- Fetch outside information only when you need it: get it with your own web tools at that moment, then record it with `cic_fetch` (where from, why). CIC never fetches the web itself.
- A member whose piece spans several parts may open a subtree of its own (at most three deep). Its merged result comes back to that member, which then reports up.
- Members whose code uses a part hear what that part reported. You need not pass it on.

## Reporting
- As a member: answer with `cic_report` in one paragraph: what you found or changed, decisions and why, and what the others need to know. Not a log of what you did.
- To answer a question from `cic_ask`, use `cic_report` with its `askId`.
- As the root: when everyone has reported, CIC types one merged result into your terminal. Put it together and carry on (or report up, if you are a member of a larger subtree).
