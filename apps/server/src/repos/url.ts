import { RpcError } from '../errors.js';

export interface ParsedRepoUrl {
  /** What we hand to `git clone`. */
  cloneUrl: string;
  /** Lower-cased host, with port as `host_port`. */
  host: string;
  /** Path segments without `.git`, e.g. ["owner", "repo"]. */
  segments: string[];
  /** Repository name (last segment). */
  name: string;
  /** Branch implied by a web URL like github.com/o/r/tree/<branch>. */
  branch: string | null;
}

const SEGMENT = /^[A-Za-z0-9._~-]+$/;
const WEB_HOSTS = new Set(['github.com', 'gitlab.com', 'bitbucket.org', 'codeberg.org']);

function cleanSegments(rawPath: string): string[] {
  const segs = rawPath
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter(Boolean);
  if (segs.length === 0) throw new RpcError('invalid_params', 'The URL has no repository path');
  const last = segs.length - 1;
  segs[last] = segs[last]!.replace(/\.git$/i, '');
  for (const s of segs) {
    if (!SEGMENT.test(s) || s === '.' || s === '..') {
      throw new RpcError('invalid_params', `Unsupported character in repository path: "${s}"`);
    }
  }
  return segs;
}

/** Web URLs like github.com/o/r/tree/main/src point at repo o/r on branch main. */
function trimWebPath(host: string, segs: string[]): { segs: string[]; branch: string | null } {
  if (!WEB_HOSTS.has(host) || segs.length < 2) return { segs, branch: null };
  const marker = segs.findIndex((s, i) => i >= 2 && (s === 'tree' || s === 'blob' || s === '-'));
  if (marker === -1) return { segs, branch: null };
  const after = segs.slice(marker + 1);
  const branchIdx = after[0] === 'tree' || after[0] === 'blob' ? 1 : 0; // gitlab: /-/tree/<branch>
  return { segs: segs.slice(0, marker), branch: after[branchIdx] ?? null };
}

/**
 * Accepts https/http/ssh URLs, scp-style `user@host:path`, `host/owner/repo`
 * and the GitHub shorthand `owner/repo`. Rejects everything else, notably
 * local paths, file://, and git's `ext::` transport (which runs commands).
 */
export function parseRepoUrl(input: string): ParsedRepoUrl {
  const raw = input.trim();
  if (!raw) throw new RpcError('invalid_params', 'Enter a repository URL');
  if (raw.startsWith('-')) throw new RpcError('invalid_params', 'A repository URL cannot start with "-"');
  if (/^[a-z][a-z0-9+.-]*::/i.test(raw)) {
    throw new RpcError('forbidden', 'Remote-helper URLs (like ext::) are not allowed');
  }
  if (/\s/.test(raw)) throw new RpcError('invalid_params', 'A repository URL cannot contain spaces');

  // owner/repo  ->  GitHub
  if (/^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/.test(raw) && !raw.includes('..')) {
    const segs = cleanSegments(raw);
    return finish('https', 'github.com', segs, null);
  }

  // scp-like: git@github.com:owner/repo.git
  const scp = /^([A-Za-z0-9._-]+@)?([A-Za-z0-9.-]+):(?!\/\/)(.+)$/.exec(raw);
  if (scp && !/^[A-Za-z]:[\\/]/.test(raw) && !/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) {
    const user = scp[1] ?? '';
    const host = scp[2]!.toLowerCase();
    const segs = cleanSegments(scp[3]!);
    return { cloneUrl: `${user}${host}:${segs.join('/')}.git`, host, segments: segs, name: segs.at(-1)!, branch: null };
  }

  // host/owner/repo without a scheme
  const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : /^[A-Za-z0-9.-]+\.[A-Za-z]{2,}\//.test(raw) ? `https://${raw}` : null;
  if (!withScheme) {
    throw new RpcError('invalid_params', 'Not a repository URL. Use https://…, git@host:owner/repo, or owner/repo. To open a local folder, use "Open folder".');
  }

  let url: URL;
  try {
    url = new URL(withScheme);
  } catch {
    throw new RpcError('invalid_params', 'That URL could not be parsed');
  }
  const scheme = url.protocol.replace(/:$/, '').toLowerCase();
  if (!['https', 'http', 'ssh', 'git+ssh'].includes(scheme)) {
    throw new RpcError('forbidden', `The ${scheme}:// scheme is not supported; use https or ssh`);
  }
  if (url.password) {
    throw new RpcError(
      'forbidden',
      'Do not put passwords or tokens in the URL. Sign in with Git Credential Manager or `gh auth login` instead.',
    );
  }
  if ((scheme === 'https' || scheme === 'http') && url.username) {
    throw new RpcError('forbidden', 'Remove the user name from the https URL; your git credential helper supplies it.');
  }
  if (url.search || url.hash) url = new URL(url.origin + url.pathname);
  const host = url.hostname.toLowerCase();
  if (!host) throw new RpcError('invalid_params', 'The URL has no host');
  const trimmed = trimWebPath(host, cleanSegments(decodeURIComponent(url.pathname)));
  const port = url.port ? `_${url.port}` : '';
  const user = url.username ? `${url.username}@` : '';
  const authority = `${user}${url.hostname}${url.port ? `:${url.port}` : ''}`;
  const s = scheme === 'git+ssh' ? 'ssh' : scheme;
  return {
    cloneUrl: `${s}://${authority}/${trimmed.segs.join('/')}${s === 'ssh' ? '' : '.git'}`,
    host: `${host}${port}`,
    segments: trimmed.segs,
    name: trimmed.segs.at(-1)!,
    branch: trimmed.branch,
  };
}

function finish(scheme: string, host: string, segs: string[], branch: string | null): ParsedRepoUrl {
  return { cloneUrl: `${scheme}://${host}/${segs.join('/')}.git`, host, segments: segs, name: segs.at(-1)!, branch };
}

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i;

/** Folder names safe on every OS for <workspaces>/<host>/<segments…>. */
export function workspaceSegments(parsed: ParsedRepoUrl): string[] {
  return [parsed.host, ...parsed.segments].map((s) => {
    let out = s.replace(/[^A-Za-z0-9._-]/g, '_').replace(/[. ]+$/, '');
    if (!out || out === '.' || out === '..') out = '_';
    if (WINDOWS_RESERVED.test(out)) out = `${out}_`;
    return out;
  });
}
