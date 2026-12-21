# CIC IDE

A graph-first IDE built around agents. Your project is a **universe of terminals**: the Origin, your main agent, sits in the middle, and every part of the project around it has an agent of its own that sleeps until there is something to do. Agents (Claude Code, Codex, …) hand work and knowledge to each other, and you see it travel. A verifier agent checks every change before it ships.

## Status

| Milestone | Status |
|---|---|
| M0 Skeleton: daemon, auth, project registry, web shell | done |
| M1 Load any repo (folder, GitHub, any git URL) and index it | done |
| M2 Link graph of the code | done |
| M3 Agent panes and MCP | done |
| M4 Verify, review and reports | done |
| M5 Skill Manager | done |
| M6 Ship (commit, PR) | done |
| Universe of terminals, with handoffs between agents | done |
| Remote use over SSH (hardening) | done |
| Multiplayer: teams, presence, pane locks, sharing | done |
| Live co-editing of a snippet | done |

## Run it

You need Node 22.13 or newer (tested on Node 25) and git. `npm install` also downloads the pinned tree-sitter grammars (about 50 MB) and checks their checksums.

```sh
npm install
npm run dev          # daemon on :7777 + Vite UI on :5173
```

Open the URL the daemon prints (`http://127.0.0.1:5173/?token=…`). The token is exchanged for an HttpOnly cookie and then removed from the address bar.

Production build:

```sh
npm run build
npm start            # serves the built UI from the daemon on :7777
```

Run the tests and the typecheck:

```sh
npm test
npm run typecheck
```

## Using it

1. **Open or clone** a repo on the start screen. It is indexed into a universe of snippets. The **branch** menu next to the project name fetches, pulls (fast-forward only: it never merges or rebases) and switches branches, including remote branches you haven't checked out yet. It refuses to switch while tracked files have uncommitted changes. Git runs normally in trusted projects; in a repository CIC cloned itself and you haven't trusted yet, it runs with hooks and fsmonitor off; in an untrusted local folder it doesn't run at all.
2. **Look around.** You are always at one terminal; the parts inside it are around it, never more than 12. Click one to go in, down to single snippets with their code. The line at the top leads back, the arrows next to it step to the neighbours, and **Ctrl+K** jumps anywhere. With the keyboard: arrows and Enter to move, Esc to go up, `[` and `]` for neighbours, `N` for the next agent that needs you, `Z` to fill the screen, `H` to hand off, and Ctrl+` to get out of a terminal (or a snippet's code) and back in. With one of the terminals around it chosen, `H` hands to that one. If single letters get in your way, switch them off in Settings. Point at a terminal to see which others its code is linked to. **List** shows the code as a plain, searchable list.

   A sleeping terminal shows the code it looks after, as it looks from far away: every line where it starts and as long as it is, brighter the more other code relies on it. **Code** (or `M`) fills the screen with that picture, folder by folder. Point at a piece to see what it is, click it to see what uses it and what it uses, double-click to go there. What agents changed lights up on the exact lines: an agent is changing it, changed but not proven, the checks passed on exactly this code, or they failed.
3. **Trust** the project, then tell a terminal what you want. Its agent starts by itself, in its own git worktree and with CIC's 26 MCP tools (claude and codex). Talk to the **Origin** for anything big or unclear: it does the work or splits it up. CIC installs the project's dependencies in each new worktree (`npm ci` and the like, detected from the lockfile; change it in Settings) so that checks can run there. Put to sleep, an agent keeps its folder and its conversation, and continues when you wake it. Every part uses the same agent, which you choose in Settings. The **Tasks** page shows how long agents have worked on each task: the clock runs while the task is being worked on and its agent is awake and moving. It stops while the agent waits out a usage or rate limit, or prints nothing for 3 minutes with nobody typing to it, and goes on when it moves again. Its terminal says so, and offers to put a quiet agent to sleep: one that finished without saying so would otherwise hold a place other agents wait for. When you cancel a task there, you can say why: if its agent is running, it is told at once, with your reason, so it stops.
4. **Hand over** work, or just what an agent knows: drag from the small ring on one terminal onto another, or choose **Hand off**, which does the same without dragging. The sending agent can write down what it found out first; CIC adds the task, the changed files and the snippets from its own records. Agents do this themselves too, and results come back to whoever asked. **Handoffs** lists everything that was passed on and what it said. To keep agents from keeping each other busy, work can be passed on at most 4 times, agents can start 30 handoffs an hour, and no more than 6 are awake at once (Settings) before work waits.

   Agents see merged code only, unless the work needs more: then the receiver's copy starts from the other agent's changes as they are at that moment (the server part builds on what the protocol part just added, say). CIC keeps the two apart in the review and ships them in that order. When the pieces only work together (neither passes its checks alone), **Ship together** on the later one's review runs the checks once on all of them combined, takes one approval that names them all, and merges them in order. Nothing in it ships unchecked: there is no override.

   CIC only types into an agent while its input box is showing. If the agent is asking something (trust this folder? run this command?), CIC holds the text back, tells you, and sends it after you answer.
5. **Review** on the Reports page: whether the checks passed on exactly this code, what to look at first, the changes and earlier versions. Run the checks again, or ask another agent to verify or review. They work in their own frozen copy of the code, and a verifier can't pass code unless CIC's own checks passed on exactly that code.
6. **Ship** from the review: commit, then the gate (checks verified on this exact code, plus an approval), then push and open a PR (gh, or a GitHub token in the OS keychain), or merge locally. If the base branch has moved on, a local merge first runs the checks on the two combined, and leaves the branch alone if they fail.

   An approval covers one exact version of the code: any later change needs approving again. When a change also touches the tests or how they run (a deleted or skipped test, a different test command or configuration), only a person can approve it, not a verifier agent.

   The same goes for changes that reach past the code itself: build-server workflows, git hooks, install scripts, instructions that steer AI agents (`CLAUDE.md`, `AGENTS.md`, project skills), anything that looks like a credential, and invisible characters that make text read differently from what it does. Before pushing or merging, CIC also compares the commit with the files that were checked, byte for byte, without relying on what the agent's git says is unchanged.

   For any other change, a verifier's pass counts as approval. To approve everything yourself, turn that off in Settings, under Second opinion: the gate then stays closed until a person approves. Reports lists the work waiting for your approval first.
7. **Skills** (Skills tab) are SKILL.md instructions, at built-in, global or project level. Claude panes load them natively; other agents read them through `cic_skills`.

## Security model

- The daemon binds to **127.0.0.1 only**. Agent panes give shell access, so never expose the daemon to a network. To reach it from another machine, tunnel over SSH (see below).
- A random 256-bit token is generated each time the daemon starts; whoever has it is the **owner**. It is shown in CIC's own terminal and never written to disk, because agents run as your user and could read it. Opening the printed link (or `Authorization: Bearer <token>`) signs the owner in.
- Every person gets their own session: a random secret in an HttpOnly cookie, of which CIC stores only a hash. Sessions survive daemon restarts, end after 30 days unused, on **Sign out** (in every tab of that browser), or when the owner removes the person. Invite codes are likewise single-use, expire, and are stored only as hashes.
- Owner-only: inviting and removing people, GitHub sign-in settings, network sharing, trusting projects and the GitHub PR token. Everything else, including typing into agent terminals, is open to members, so **a member effectively has a shell on the owner's machine**.
- Sign-in attempts are throttled per address (exponential back-off), and every sign-in, invite, removal, takeover, sharing change, trusted project, shipped change and gate override goes to the audit log on the Team page.
- In a trusted project, agents can start agents: handing work to a part wakes its agent, with the same rights as any other. The limits above apply, reviewers can't do it, and nothing is ever started in an untrusted project.
- **What this can't stop:** agents run under your own user account, so one that set out to cheat could still tamper with CIC's files or database. The rules above catch careless agents and honest mistakes. For agents you don't trust, run CIC and its agents in a separate user account or a container.
- Requests are refused when the `Host` header doesn't name loopback on CIC's own port (protection against DNS rebinding), or when the `Origin` header comes from another site.
- New projects start **untrusted**. Nothing inside them is executed until you trust the project. Withdrawing trust puts its running agents to sleep.
- The session cookie is HttpOnly, SameSite=Strict (Secure over HTTPS), and named per port, so a local daemon and a tunnelled one don't clash.
- Every response carries a strict Content-Security-Policy (only CIC's own scripts, no eval, no framing) and `Referrer-Policy: no-referrer`. The UI displays code from repositories you may not have written, and a script injected into it would reach the agent shells, so this is a second line of defence.
- On Linux/macOS, `CIC_HOME` is kept at mode 0700 and `daemon.json` at 0600, so other users of a shared machine can't read CIC's data or agent tokens. Agents get their access token through a private file, never on a command line.

## Remote use over SSH

Run CIC on the machine that has the code (for example a dev server), and use it from your own computer's browser through an SSH tunnel. Nothing is exposed to the network.

1. On the server: `npm start`. Started from an SSH session, CIC prints the exact tunnel command and link, and turns off credential pop-ups that nobody could answer, so git fails fast with a clear message instead of hanging.
2. On your computer: `ssh -N -L 7777:127.0.0.1:7777 you@server`, then open the printed `http://localhost:7777/?token=…` link.
3. Lost the link? Run `npm run url` on the server: CIC prints it again in the terminal (or log) it was started in.

To use a different local port (say `ssh -L 9000:127.0.0.1:7777`), start CIC with `CIC_ALLOW_PORTS=9000`; only loopback host names are accepted on it. The connection keeps itself alive through the tunnel and reconnects after drops. If your session ends (signed out, removed, or expired), the browser returns to the sign-in screen and says why. Settings has **Sign out** for shared machines.

## Working as a team

Open the **Team** tab (or **Team & sharing** on the start screen).

1. **Make CIC reachable** for your teammates, in one of three ways:
   - **Tailscale (recommended).** Install Tailscale on your machine and theirs, and sign in to the same tailnet. Then click **Share on Tailscale**. CIC runs `tailscale serve`, which publishes it at `https://<your-machine>.<tailnet>.ts.net` to your tailnet only. Connections are encrypted device to device, work through routers without opening ports, and get a real HTTPS certificate. CIC itself still listens only on 127.0.0.1.
   - **Local network.** Pick one of this machine's addresses and click **Share on this network**. CIC serves HTTPS there with a self-signed certificate. Teammates' browsers warn once; they should continue only if the fingerprint shown matches the one on your Team page. Anyone on that network can reach the sign-in page, so use this only on networks you trust.
   - **SSH.** Teammates with an account on the machine tunnel in, exactly as in "Remote use over SSH" above.
2. **Let people in**, in either of two ways:
   - **Invite.** Create an invite link (single use, valid 1 hour to 7 days), choose the address they'll use, and send it. They pick a display name and they're in.
   - **GitHub sign-in.** Create a GitHub OAuth App once with *Enable Device Flow* ticked (any homepage and callback URL; no client secret is needed). Paste its Client ID on the Team page and list the GitHub usernames you allow. Teammates click **Sign in with GitHub** and enter the code GitHub shows. CIC reads their username and account number once and keeps no GitHub token. The account number matters because GitHub lets someone else take a username its owner gave up. Taking a name off the list signs that person out right away.
3. **Work together:**
   - **Seeing each other.** Everyone online appears as an avatar in the top bar; click one to follow that person to what they're looking at, as terminals or as code. A dot in a teammate's colour marks where they are: on a terminal or an area of the code around you, or on the line at the top; point at it to see exactly where.
   - **Editing together.** Everyone who opens the same snippet edits one shared copy: keystrokes appear live, each person's cursor shows with their name, and Ctrl+Z undoes only your own changes. Anyone can save, and saving writes the shared text into the file. When nobody has unsaved edits, the snippet follows the file as agents or other editors change it. If the file changes while there are unsaved edits, saving is blocked until someone discards them, so a newer file is never overwritten by accident. Discard asks first when others are editing. Unsaved shared edits live in the daemon: if everyone leaves the snippet they are kept for 12 hours, and if CIC restarts the Inspector offers to restore yours.
   - **Agent panes.** Anyone can type into any agent pane, but only one person at a time. Typing takes a free pane; everyone else watches read-only, with "In use by …". The pane frees up when its holder clicks Release, goes anywhere else (another terminal, the Code view, another page, closing the tab), disconnects, or stops typing for 2 minutes. The owner can take over a pane, and the takeover is logged. Nobody can put an agent to sleep while someone else is typing to it. A terminal has one size for everyone: that of whoever typed there last, and a smaller window shows it smaller. Tasks can't be handed to a pane someone else is typing in; handoffs and review feedback wait until the pane is free, say so, and can be cancelled while they wait. If a teammate wakes an agent while you are writing to it, what you wrote stays, ready to send.
   - **Credit.** Tasks, panes and approvals record who did them. Ship commits name the approver, and a gate override names who overrode it and is kept in the audit log. Two people can't have the same display name.

## Configuration (environment variables)

| Variable | Default | Meaning |
|---|---|---|
| `CIC_HOME` | `~/.cic` | State directory (database, workspaces, skills) |
| `CIC_PORT` | `7777` | Daemon port |
| `CIC_WORKSPACES` | `~/.cic/workspaces` | Where cloned repositories go |
| `CIC_LOG_LEVEL` | `info` | Log level |
| `CIC_ALLOW_PORTS` | (none) | Extra local ports for SSH tunnels, comma-separated |
| `CIC_REMOTE` | auto | `1`/`0` to force remote mode on or off (auto: on inside an SSH session) |

## Layout

```
apps/server        daemon (Fastify + ws, node:sqlite)
apps/web           UI (React + Vite + Zustand)
packages/protocol  shared zod schemas for the wire protocol
packages/indexer   code -> snippets + links (tree-sitter grammars, fallback chunker, resolver)
packages/mcp       cic-mcp: the MCP server agent panes use (graph, tasks, claims, messages)
```

## Security

See [SECURITY.md](SECURITY.md) for what CIC protects against, what it doesn't, and how to report a problem privately.

## License

[GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`).
