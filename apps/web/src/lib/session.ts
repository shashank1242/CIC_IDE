/**
 * Sign-in: the daemon prints a URL with ?token=…; we trade that token for an
 * HttpOnly cookie and immediately remove it from the address bar and history.
 */
export async function exchangeToken(token: string): Promise<boolean> {
  const res = await fetch('/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ token }),
    credentials: 'same-origin',
  });
  return res.status === 204;
}

/** Forget this browser's session (the daemon keeps running). */
export async function signOut(): Promise<void> {
  await fetch('/api/session', { method: 'DELETE', credentials: 'same-origin' });
}

export async function hasSession(): Promise<boolean> {
  const res = await fetch('/api/session', { credentials: 'same-origin' });
  return res.status === 204;
}

/** An invite code from the link (?invite=…), taken out of the address bar on load. */
export let pendingInvite: string | null = null;

/** Returns true when the browser holds a valid session after bootstrapping. */
export async function bootstrapSession(): Promise<boolean> {
  const url = new URL(location.href);
  const token = url.searchParams.get('token');
  const invite = url.searchParams.get('invite');
  if (token || invite) {
    url.searchParams.delete('token');
    url.searchParams.delete('invite');
    history.replaceState(null, '', url.pathname + url.search + url.hash);
  }
  if (token && (await exchangeToken(token))) return true;
  if (invite) {
    pendingInvite = invite;
    return false; // show the join form (asks for a name) even if already signed in as someone else
  }
  return hasSession();
}

export type JoinResult = { ok: true } | { ok: false; message: string };

async function errorOf(res: Response, fallback: string): Promise<string> {
  if (res.status === 429) {
    const wait = Number(res.headers.get('retry-after') ?? '60');
    return `Too many attempts. Try again in ${wait} seconds.`;
  }
  const body = (await res.json().catch(() => ({}))) as { message?: string };
  return body.message ?? fallback;
}

export async function joinWithInvite(code: string, name: string): Promise<JoinResult> {
  const res = await fetch('/api/join/invite', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name }),
    credentials: 'same-origin',
  });
  if (res.status === 204) {
    pendingInvite = null;
    return { ok: true };
  }
  return { ok: false, message: await errorOf(res, 'That invite was not accepted.') };
}

export async function joinOptions(): Promise<{ github: boolean }> {
  const res = await fetch('/api/join/options', { credentials: 'same-origin' });
  return res.ok ? ((await res.json()) as { github: boolean }) : { github: false };
}

export interface GitHubStart {
  flowId: string;
  userCode: string;
  verificationUri: string;
  interval: number;
}

export async function startGitHub(): Promise<GitHubStart | { error: string }> {
  const res = await fetch('/api/join/github/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}', credentials: 'same-origin' });
  if (!res.ok) return { error: await errorOf(res, 'GitHub sign-in could not start.') };
  return (await res.json()) as GitHubStart;
}

export async function pollGitHub(flowId: string): Promise<{ status: string; message?: string; interval?: number }> {
  const res = await fetch('/api/join/github/poll', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ flowId }), credentials: 'same-origin' });
  if (res.status === 429) return { status: 'error', message: await errorOf(res, '') };
  return (await res.json().catch(() => ({ status: 'error', message: 'Bad answer from CIC.' }))) as { status: string; message?: string; interval?: number };
}
