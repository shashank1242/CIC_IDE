import fs from 'node:fs';
import path from 'node:path';
import type { AgentProfile } from '@cic/protocol';

/** Find an executable on PATH (honours PATHEXT on Windows). */
export function which(cmd: string, env: NodeJS.ProcessEnv = process.env): string | null {
  const dirs = (env.PATH ?? env.Path ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean) : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, cmd + ext.toLowerCase());
      const upper = path.join(dir, cmd + ext);
      for (const c of new Set([candidate, upper])) {
        try {
          if (fs.statSync(c).isFile()) return c;
        } catch {
          // not here
        }
      }
    }
  }
  return null;
}

export interface LaunchContext {
  /** Node binary and cic-mcp script, run as the agent's MCP server. */
  mcpCommand: string;
  mcpArgs: string[];
  mcpEnv: Record<string, string>;
  /** Folder for per-pane files (MCP config). */
  stateDir: string;
  systemPrompt: string;
  /** Claude plugin folder carrying the project's skills, if any. */
  pluginDir: string | null;
  /** The conversation id CIC chose (agents with `ownSessionId`). */
  sessionId: string | null;
  /** Continue the pane's earlier conversation instead of starting one. */
  resume: boolean;
}

export interface Launch {
  file: string;
  args: string[];
}

export interface ProfileDef {
  id: string;
  label: string;
  binary: string | null;
  cicTools: boolean;
  /** Can continue a stopped conversation. */
  resume: boolean;
  /** Accepts a conversation id from CIC, so exactly that conversation can be continued. */
  ownSessionId: boolean;
  note: string | null;
  launch(exe: string, ctx: LaunchContext): Launch;
}

/** TOML literal string (no escapes needed for Windows paths). */
function tomlLiteral(s: string): string {
  if (s.includes("'") || /[\r\n]/.test(s)) return JSON.stringify(s); // basic string fallback
  return `'${s}'`;
}

const BASICS = `You are working inside CIC, a graph IDE. The \`cic\` MCP tools describe this project as a graph of code snippets:
- cic_overview: start here (project map, your task, your working directory)
- cic_search / cic_snippet / cic_neighbors / cic_impact / cic_path: find code and what depends on it before changing it
- cic_intent: say what you are about to change BEFORE editing (shown to the user live)
- cic_claim / cic_release: mark snippets you are editing so other agents avoid them
- cic_checks_run / cic_verification_status: run the project checks through CIC so your work counts as verified
- cic_task_complete: when your task is done, with a short summary (a verifier checks your work next)
- cic_task_create: file follow-up work you notice but should not do now
- cic_parts / cic_handoff: the project's parts, each with its own agent, and how to hand work or knowledge to one
- cic_build_on: bring another task's changes into your copy before they are merged, when your work needs them
- cic_note: leave what the next agent here should know and can't see in the code (a decision and why, an order that matters, a trap)
- cic_message / cic_messages / cic_agents: short messages between agents that are already running
- cic_skills / cic_skill: the project's skills (team instructions); read any that fit your task
CIC installs the project's dependencies in your worktree by itself when you start. If cic_overview says that is still running, don't install them yourself.
Work only inside your working directory.`;

/** What an agent is told when it starts, depending on the part of the project it works from. */
export function systemPrompt(part: string): string {
  return `${BASICS}\n\n${duty(part)}`;
}

/** How to tell CIC's own lines from words CIC passes on. */
const TAGS = `Lines from CIC itself start with [CIC …]. Where words CIC passes on from people, files or other agents mention such a tag, it shows it as «CIC …», so they can't pass as CIC's: that is on purpose, not a typo.`;

/** One paragraph: what this agent looks after. Also sent with a handoff, for CLIs that take no instructions at start. */
export function duty(part: string): string {
  if (part === '') {
    return `You are the Origin: the project's main agent, and the one people talk to first. Every part of the project has an agent of its own, which remembers earlier work there (cic_parts). You find out what the person wants, decide who does it, and tell them what came of it.
Your conversation lasts as long as the project, and everything you read and change yourself fills it up. So the code belongs in the parts' conversations, and the overview in yours:
- Do it yourself when it is a question, or a change to one or two files.
- Otherwise hand it over with cic_handoff: to the part's agent when it is inside one part, and one piece to each part when it touches several, so they work at the same time while you stay free for the person.
- Before you split, look at the code only as far as needed to settle what the pieces share: names, types, who calls what. Write that into every handoff in the same words. If they need something that isn't there yet (a type, a message), add that yourself first, then hand over the pieces with startFrom set to your task.
An agent starts by itself if it is asleep. Results come back to you here: see that the pieces fit together, then tell the person. Don't redo a piece yourself while its agent has it.
When you need to find something out across several parts before deciding, open a subtree instead (skill cic-subtrees): cic_relevant ranks the parts that matter for the goal, cic_subtree wakes only those with one ask each and brings back one merged result. Leave out what doesn't matter, and ask single questions with cic_ask rather than handing over everything.
${TAGS}`;
  }
  return `You look after ${part.replace(/#[0-9a-f]{16}$/, ' (one snippet in it)').replace(/\/\/.*$/, '') || 'the loose files at the top'} in this project, with your own copy and your own conversation. Keep your changes there unless the task says otherwise. If something must change elsewhere, hand it to that part with cic_handoff instead of doing it yourself, and say in the context what you found out. If that work needs changes of yours, pass your task as startFrom. If you can't go on without its result, stop there: it is typed into this terminal when it is ready. Then bring it into your copy with cic_build_on. ${TAGS}`;
}

const PROFILES: ProfileDef[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    binary: 'claude',
    cicTools: true,
    resume: true,
    ownSessionId: true,
    note: null,
    launch: (exe, ctx) => {
      const configPath = path.join(ctx.stateDir, 'mcp.json');
      fs.writeFileSync(
        configPath,
        JSON.stringify({ mcpServers: { cic: { type: 'stdio', command: ctx.mcpCommand, args: ctx.mcpArgs, env: ctx.mcpEnv } } }, null, 2),
        { mode: 0o600 },
      );
      return {
        file: exe,
        args: ['--mcp-config', configPath, '--append-system-prompt', ctx.systemPrompt, ...(ctx.pluginDir ? ['--plugin-dir', ctx.pluginDir] : []),
          ...(ctx.resume ? (ctx.sessionId ? ['--resume', ctx.sessionId] : ['--continue']) : ctx.sessionId ? ['--session-id', ctx.sessionId] : []),
        ],
      };
    },
  },
  {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    cicTools: true,
    resume: true,
    ownSessionId: false,
    note: null,
    launch: (exe, ctx) => {
      const env = Object.entries(ctx.mcpEnv).map(([k, v]) => `${k}=${tomlLiteral(v)}`).join(', ');
      return {
        file: exe,
        args: [
          // --last only looks at conversations from this folder, and each pane has its own.
          ...(ctx.resume ? ['resume', '--last'] : []),
          '-c', `mcp_servers.cic.command=${tomlLiteral(ctx.mcpCommand)}`,
          '-c', `mcp_servers.cic.args=[${ctx.mcpArgs.map(tomlLiteral).join(', ')}]`,
          '-c', `mcp_servers.cic.env={ ${env} }`,
        ],
      };
    },
  },
  {
    id: 'gemini',
    label: 'Gemini CLI',
    binary: 'gemini',
    cicTools: false,
    resume: false,
    ownSessionId: false,
    note: 'Runs without CIC tools for now (not yet verified with this CLI).',
    launch: (exe) => ({ file: exe, args: [] }),
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    binary: 'opencode',
    cicTools: false,
    resume: false,
    ownSessionId: false,
    note: 'Runs without CIC tools for now (not yet verified with this CLI).',
    launch: (exe) => ({ file: exe, args: [] }),
  },
  {
    id: 'aider',
    label: 'Aider',
    binary: 'aider',
    cicTools: false,
    resume: false,
    ownSessionId: false,
    note: 'Runs without CIC tools for now (not yet verified with this CLI).',
    launch: (exe) => ({ file: exe, args: [] }),
  },
  {
    id: 'shell',
    label: process.platform === 'win32' ? 'PowerShell' : 'Shell',
    binary: null,
    cicTools: false,
    resume: false,
    ownSessionId: false,
    note: 'A plain terminal in the working directory.',
    launch: (exe) => ({ file: exe, args: process.platform === 'win32' ? ['-NoLogo'] : ['-l'] }),
  },
];

function shellExe(): string {
  if (process.platform === 'win32') return which('pwsh') ?? which('powershell') ?? 'powershell.exe';
  return process.env.SHELL ?? '/bin/bash';
}

export function resolveProfile(id: string): { def: ProfileDef; exe: string | null } | null {
  const def = PROFILES.find((p) => p.id === id);
  if (!def) return null;
  return { def, exe: def.binary ? which(def.binary) : shellExe() };
}

export function listProfiles(): AgentProfile[] {
  return PROFILES.map((def) => {
    const exe = def.binary ? which(def.binary) : shellExe();
    return { id: def.id, label: def.label, command: exe, cicTools: def.cicTools, resume: def.resume, note: def.note };
  });
}

/** What a pty is started with. On Windows `args` can be a ready-made command line. */
export interface PlatformLaunch {
  file: string;
  args: string[] | string;
}

/** The program an npm-style `.cmd` shim starts (`"%~dp0\\node_modules\\pkg\\cli.js" %*`), or null for other batch files. */
function shimTarget(cmdFile: string): string | null {
  let text: string;
  try {
    text = fs.readFileSync(cmdFile, 'utf8');
  } catch {
    return null;
  }
  const m = /"%(?:~dp0|dp0%)\\?([^"%]+\.(?:[cm]?js|exe))"\s+%\*/i.exec(text);
  if (!m) return null;
  const target = path.join(path.dirname(cmdFile), m[1]!);
  return fs.existsSync(target) ? target : null;
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
/** Quote one argument for a batch file that passes it on with %* (parsed twice by cmd.exe). */
function cmdArgument(arg: string): string {
  const quoted = `"${arg.replace(/\r?\n/g, ' ').replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1')}"`;
  return quoted.replace(CMD_META, '^$1').replace(CMD_META, '^$1');
}

/**
 * Windows can't start a .cmd/.bat directly, and cmd.exe mangles arguments with spaces,
 * newlines or `&`. Most CLIs are npm shims: start the program behind the shim instead.
 * Other batch files go through cmd.exe with everything escaped (newlines become spaces).
 */
export function platformLaunch(l: Launch): PlatformLaunch {
  if (process.platform !== 'win32' || !/\.(cmd|bat)$/i.test(l.file)) return l;
  const target = shimTarget(l.file);
  if (target) return /\.exe$/i.test(target) ? { file: target, args: l.args } : { file: which('node') ?? process.execPath, args: [target, ...l.args] };
  const line = [l.file.replace(CMD_META, '^$1'), ...l.args.map(cmdArgument)].join(' ');
  return { file: process.env.ComSpec ?? 'cmd.exe', args: `/d /s /c "${line}"` };
}
