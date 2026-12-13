import type { FileChange, Smell } from '@cic/protocol';

/**
 * Changes whose effect reaches past the code under review: files that run by themselves,
 * steer other agents, or carry credentials. Passing checks say nothing about them, so an
 * agent's word is not enough.
 */
const SENSITIVE: [RegExp, string][] = [
  [/^(\.github\/(workflows|actions)\/|\.circleci\/|\.buildkite\/|\.gitlab-ci\.ya?ml$|azure-pipelines\.ya?ml$|bitbucket-pipelines\.yml$|\.travis\.yml$|Jenkinsfile$)/, 'Runs on your build servers, with their access'],
  [/^(\.husky\/|\.githooks\/|lefthook\.ya?ml$|\.pre-commit-config\.yaml$)/, 'Runs on developers’ machines when they use git'],
  [/(^|\/)(CLAUDE(\.local)?\.md|AGENTS\.md|GEMINI\.md|\.cursorrules|\.windsurfrules|\.mcp\.json|copilot-instructions\.md)$/i, 'Steers every AI agent that works here'],
  [/(^|\/)\.(claude|codex|gemini|cursor|agents)\//, 'Steers every AI agent that works here'],
  [/^\.cic\/skills\//, 'Steers every AI agent that works here'],
  [/(^|\/)(\.vscode\/(tasks|launch|settings)\.json|\.devcontainer\/.*|\.devcontainer\.json|\.envrc)$/, 'Can run commands when someone opens the project'],
  [/(^|\/)(\.npmrc|\.yarnrc(\.yml)?|\.pnpmfile\.c?js|pip\.conf)$/, 'Decides where dependencies are downloaded from'],
];
const SECRET_FILE = /(^|\/)(\.env(\.(?!example$|sample$|template$|dist$)[\w.-]+)?|id_(rsa|dsa|ecdsa|ed25519)|[^/]+\.(pem|p12|pfx|jks|keystore))$/i;
const INSTALL_HOOKS = ['preinstall', 'install', 'postinstall', 'prepare'];

const SECRET_TEXT: [RegExp, string][] = [
  [/-----BEGIN (?:[A-Z]+ )*PRIVATE KEY-----/, 'a private key'],
  [/\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/, 'an AWS access key'],
  [/\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{50,})/, 'a GitHub token'],
  [/\bglpat-[A-Za-z0-9_-]{20,}/, 'a GitLab token'],
  [/\bsk-(?:ant-|proj-|svcacct-)?[A-Za-z0-9_-]{32,}/, 'an AI provider key'],
  [/\bxox[abeoprs]-[A-Za-z0-9-]{20,}/, 'a Slack token'],
  [/\bAIza[0-9A-Za-z_-]{35}/, 'a Google API key'],
  [/\b[sr]k_live_[0-9A-Za-z]{20,}/, 'a Stripe live key'],
  [/\bnpm_[A-Za-z0-9]{36}\b/, 'an npm token'],
];
/** Text direction overrides, zero-width characters and Unicode tags. Joiners stay allowed: emoji and some scripts need them. */
const HIDDEN = /[\u200b\u2060\u202a-\u202e\u2066-\u2069\u{e0000}-\u{e007f}]|.\ufeff/u;

type Found = Omit<Smell, 'snippetId'>;

/** What one added line gives away. Never quotes the credential itself. */
export function riskyLine(file: string, line: number, text: string): Found[] {
  const out: Found[] = [];
  const secret = SECRET_TEXT.find(([r]) => r.test(text));
  if (secret) out.push({ rule: 'possible_secret', message: `Looks like ${secret[1]}. Once pushed, it counts as leaked`, file, line });
  if (HIDDEN.test(text)) out.push({ rule: 'hidden_characters', message: 'Invisible characters here make the text read differently from what it does', file, line });
  return out;
}

export async function sensitiveChanges(changes: { file: string; status: FileChange['status'] }[], installScripts: () => Promise<{ before: Record<string, string>; after: Record<string, string> }>): Promise<Found[]> {
  const out: Found[] = [];
  for (const { file, status } of changes) {
    const hit = SENSITIVE.find(([r]) => r.test(file));
    if (hit) out.push({ rule: 'sensitive_file', message: `${hit[1]} (${status})`, file, line: null });
    if (status !== 'deleted' && SECRET_FILE.test(file)) out.push({ rule: 'possible_secret', message: 'This kind of file usually holds credentials', file, line: null });
  }
  if (changes.some((c) => c.file === 'package.json')) {
    const { before, after } = await installScripts();
    const hook = INSTALL_HOOKS.find((h) => after[h] !== undefined && after[h] !== before[h]);
    if (hook) out.push({ rule: 'sensitive_file', message: `"${hook}" runs by itself when anyone installs this project: ${after[hook]}`.slice(0, 300), file: 'package.json', line: null });
  }
  return out;
}

/** Smells only a person can wave through. */
export const NEEDS_PERSON: ReadonlySet<Smell['rule']> = new Set(['sensitive_file', 'possible_secret', 'hidden_characters']);
