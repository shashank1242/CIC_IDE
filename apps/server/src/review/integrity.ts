import type { CheckSpec, FileChange, Smell } from '@cic/protocol';

/**
 * Did a change alter how the checks run? An agent that can't make the tests pass could
 * instead replace the test command, loosen its configuration or edit the script behind
 * it. CIC can't tell a good reason from a bad one, so a person has to look.
 */

/** Files whose whole purpose is to configure checks. */
const CHECK_CONFIG = [
  /(^|\/)(vitest|vite|jest|playwright|cypress|karma|babel|ava|wdio)\.(config|workspace)\.[^/]+$/i,
  /(^|\/)karma\.conf\.[^/]+$/i,
  /(^|\/)\.(mocharc|nycrc|c8rc|babelrc|eslintrc|eslintignore|swcrc)[^/]*$/i,
  /(^|\/)eslint\.config\.[^/]+$/i,
  /(^|\/)(biome|deno)\.jsonc?$/i,
  /(^|\/)tsconfig[^/]*\.json$/i,
  /(^|\/)(pytest|tox|mypy)\.ini$/i,
  /(^|\/)(setup\.cfg|conftest\.py|noxfile\.py|ruff\.toml|\.flake8|\.coveragerc|\.pylintrc)$/i,
  /(^|\/)(Makefile|GNUmakefile|justfile|Taskfile\.ya?ml)$/i,
  /(^|\/)\.golangci\.[^/]+$/i,
  /(^|\/)(pom\.xml|build\.gradle(\.kts)?)$/i,
  /(^|\/)(phpunit\.xml(\.dist)?|\.rspec|Rakefile)$/i,
  /^cic\.config\.json$/,
];
const PACKAGE_JSON = /(^|\/)package\.json$/;
const PYPROJECT = /(^|\/)pyproject\.toml$/;
/** package.json keys that configure test tools directly. */
const TOOL_KEYS = ['jest', 'mocha', 'vitest', 'ava', 'nyc', 'c8', 'eslintConfig', 'babel'];

const SCRIPT_CALL = /\b(?:npm|pnpm|yarn|bun)\s+(?:(?:run|run-script)\s+)?((?:-{1,2}[^\s]+\s+)*)([\w:.-]+)/g;
const SCRIPT_FILE = /(?:^|[\s"'=])((?:\.\/)?[\w./-]+\.(?:[cm]?[jt]sx?|py|sh|bash|ps1|rb|php|bat|cmd|pl))\b/g;

type Scripts = Record<string, string>;

function parseJson(text: string | null): Record<string, unknown> {
  try {
    const v = text ? (JSON.parse(text) as unknown) : {};
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
const scriptsOf = (pkg: Record<string, unknown>): Scripts =>
  Object.fromEntries(Object.entries((pkg.scripts ?? {}) as Record<string, unknown>).filter((e): e is [string, string] => typeof e[1] === 'string'));

/** Package scripts the checks end up running, directly or through other scripts (with their pre/post hooks). */
export function reachableScripts(commands: string[], packages: Scripts[]): { names: Set<string>; texts: string[] } {
  const names = new Set<string>();
  const texts = [...commands];
  for (let i = 0; i < texts.length; i++) {
    for (const m of texts[i]!.matchAll(SCRIPT_CALL)) {
      const name = m[2]!;
      if (names.has(name)) continue;
      for (const n of [`pre${name}`, name, `post${name}`]) {
        names.add(n);
        for (const s of packages) if (s[n]) texts.push(s[n]);
      }
    }
  }
  return { names, texts };
}

/** The `[tool.*]` sections of a pyproject.toml (dependencies and metadata left out). */
function toolSections(text: string | null): string {
  let keep = false;
  return (text ?? '')
    .split(/\r?\n/)
    .filter((l) => {
      const h = /^\s*\[+\s*([^\]]+?)\s*\]+/.exec(l);
      if (h) keep = /^tool\./.test(h[1]!) && !/^tool\.(poetry|uv|hatch|setuptools)\b/.test(h[1]!);
      return keep && l.trim() !== '';
    })
    .join('\n');
}

export interface IntegrityInput {
  checks: CheckSpec[];
  changes: { file: string; status: FileChange['status'] }[];
  /** File text at the starting point / now (null when it doesn't exist there). */
  before(file: string): Promise<string | null>;
  after(file: string): Promise<string | null>;
}

export async function checkDefinitionChanges(d: IntegrityInput): Promise<Omit<Smell, 'snippetId'>[]> {
  const out = new Map<string, string>();
  const commands = d.checks.map((c) => c.command);

  const packages = await Promise.all(
    [...new Set(['package.json', ...d.changes.filter((c) => PACKAGE_JSON.test(c.file)).map((c) => c.file)])].map(async (file) => ({
      file,
      before: parseJson(await d.before(file)),
      after: parseJson(await d.after(file)),
    })),
  );
  const { names, texts } = reachableScripts(commands, packages.flatMap((p) => [scriptsOf(p.before), scriptsOf(p.after)]));
  for (const p of packages) {
    if (!d.changes.some((c) => c.file === p.file)) continue;
    const a = scriptsOf(p.before);
    const b = scriptsOf(p.after);
    const changed = [...names].filter((n) => a[n] !== b[n]);
    if (changed.length) {
      const n = changed.find((x) => b[x] !== undefined) ?? changed[0]!;
      out.set(p.file, `The "${n}" command the checks run was ${b[n] === undefined ? 'removed' : a[n] === undefined ? `added: ${b[n]}` : `changed: ${a[n]} → ${b[n]}`}`);
    } else if (TOOL_KEYS.some((k) => JSON.stringify(p.before[k]) !== JSON.stringify(p.after[k]))) {
      out.set(p.file, 'Test tool settings changed in package.json');
    }
  }

  const scriptFiles = new Set(texts.flatMap((t) => [...t.matchAll(SCRIPT_FILE)].map((m) => m[1]!.replace(/^\.\//, ''))));
  for (const c of d.changes) {
    if (out.has(c.file)) continue;
    if (scriptFiles.has(c.file)) out.set(c.file, 'This script is what the checks run, and it was changed');
    else if (CHECK_CONFIG.some((r) => r.test(c.file))) out.set(c.file, `Configures how the checks run, and was ${c.status}`);
    else if (PYPROJECT.test(c.file) && toolSections(await d.before(c.file)) !== toolSections(await d.after(c.file))) {
      out.set(c.file, 'Test or lint settings changed in pyproject.toml');
    }
  }
  return [...out].map(([file, message]) => ({ rule: 'checks_changed' as const, message: message.slice(0, 300), file, line: null }));
}

/** Smells that mean passing checks say less than they used to. */
export const WEAKENING: ReadonlySet<Smell['rule']> = new Set(['checks_changed', 'deleted_tests', 'skipped_tests', 'deleted_assertions', 'lowered_thresholds']);
