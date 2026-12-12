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
  note: string | null;
  launch(exe: string, ctx: LaunchContext): Launch;
}

/** TOML literal string (no escapes needed for Windows paths). */
function tomlLiteral(s: string): string {
  if (s.includes("'") || /[\r\n]/.test(s)) return JSON.stringify(s); // basic string fallback
  return `'${s}'`;
}

export const SYSTEM_PROMPT = `You are working inside CIC, a graph IDE. The \`cic\` MCP tools describe this project as a graph of code snippets:
- cic_overview: start here (project map, your task, your working directory)
- cic_search / cic_snippet / cic_neighbors / cic_impact / cic_path: find code and what depends on it before changing it
- cic_intent: say what you are about to change BEFORE editing (shown to the user live)
- cic_claim / cic_release: mark snippets you are editing so other agents avoid them
- cic_checks_run / cic_verification_status: run the project checks through CIC so your work counts as verified
- cic_task_complete: when your task is done, with a short summary (a verifier checks your work next)
- cic_task_create: file follow-up work you notice but should not do now
- cic_message / cic_messages / cic_agents: coordinate with other agents
- cic_skills / cic_skill: the project's skills (team instructions); read any that fit your task
Work only inside your working directory.`;

const PROFILES: ProfileDef[] = [
  {
    id: 'claude',
    label: 'Claude Code',
    binary: 'claude',
    cicTools: true,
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
        args: ['--mcp-config', configPath, '--append-system-prompt', ctx.systemPrompt, ...(ctx.pluginDir ? ['--plugin-dir', ctx.pluginDir] : [])],
      };
    },
  },
  {
    id: 'codex',
    label: 'Codex',
    binary: 'codex',
    cicTools: true,
    note: null,
    launch: (exe, ctx) => {
      const env = Object.entries(ctx.mcpEnv).map(([k, v]) => `${k}=${tomlLiteral(v)}`).join(', ');
      return {
        file: exe,
        args: [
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
    note: 'Runs without CIC tools for now (not yet verified with this CLI).',
    launch: (exe) => ({ file: exe, args: [] }),
  },
  {
    id: 'opencode',
    label: 'OpenCode',
    binary: 'opencode',
    cicTools: false,
    note: 'Runs without CIC tools for now (not yet verified with this CLI).',
    launch: (exe) => ({ file: exe, args: [] }),
  },
  {
    id: 'aider',
    label: 'Aider',
    binary: 'aider',
    cicTools: false,
    note: 'Runs without CIC tools for now (not yet verified with this CLI).',
    launch: (exe) => ({ file: exe, args: [] }),
  },
  {
    id: 'shell',
    label: process.platform === 'win32' ? 'PowerShell' : 'Shell',
    binary: null,
    cicTools: false,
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
    return { id: def.id, label: def.label, command: exe, cicTools: def.cicTools, note: def.note };
  });
}

/**
 * Windows can't CreateProcess a .cmd/.bat directly: run it through cmd.exe.
 * node-pty quotes the argument list itself.
 */
export function platformLaunch(l: Launch): Launch {
  if (process.platform === 'win32' && /\.(cmd|bat)$/i.test(l.file)) {
    return { file: process.env.ComSpec ?? 'cmd.exe', args: ['/d', '/s', '/c', l.file, ...l.args] };
  }
  return l;
}
