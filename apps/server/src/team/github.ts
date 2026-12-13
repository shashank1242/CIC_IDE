import crypto from 'node:crypto';

/**
 * "Sign in with GitHub" via the OAuth device flow. It needs only the public
 * client ID of an OAuth App with device flow enabled: no client secret and no
 * callback URL, so it works whatever address teammates reach CIC on.
 *
 * The browser asks CIC to start a flow and shows the user code; the person
 * enters it at github.com/login/device; the browser then asks CIC to poll.
 * CIC polls GitHub no faster than GitHub allows, reads the login once with the
 * token, and throws the token away.
 */

export interface DeviceFlowStart {
  flowId: string;
  userCode: string;
  verificationUri: string;
  expiresIn: number;
  interval: number;
}

export type PollResult =
  | { status: 'pending'; interval: number }
  | { status: 'done'; login: string; id: string; name: string | null }
  | { status: 'denied' | 'expired' | 'error'; message: string };

interface Flow {
  deviceCode: string;
  clientId: string;
  expiresAt: number;
  intervalMs: number;
  nextPollAt: number;
}

const MAX_FLOWS = 200;

export class GitHubDeviceFlow {
  private readonly flows = new Map<string, Flow>();

  constructor(
    private readonly web = 'https://github.com',
    private readonly api = 'https://api.github.com',
    private readonly now: () => number = Date.now,
  ) {}

  private async post(url: string, body: Record<string, string>): Promise<Record<string, unknown>> {
    const res = await fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'cic-ide' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok && !json.error) json.error = `http_${res.status}`;
    return json;
  }

  async start(clientId: string): Promise<DeviceFlowStart> {
    const r = await this.post(`${this.web}/login/device/code`, { client_id: clientId, scope: '' });
    if (typeof r.device_code !== 'string' || typeof r.user_code !== 'string') {
      const why = r.error === 'device_flow_disabled' ? 'Device flow is not enabled for this GitHub OAuth App (enable it in the app settings).' : `GitHub refused to start sign-in (${String(r.error ?? 'unknown error')}).`;
      throw new Error(why);
    }
    for (const [id, f] of this.flows) if (f.expiresAt < this.now()) this.flows.delete(id);
    if (this.flows.size >= MAX_FLOWS) throw new Error('Too many GitHub sign-ins in progress; try again in a few minutes.');
    const flowId = crypto.randomBytes(18).toString('base64url');
    const interval = typeof r.interval === 'number' ? r.interval : 5;
    const expiresIn = typeof r.expires_in === 'number' ? r.expires_in : 900;
    this.flows.set(flowId, {
      deviceCode: r.device_code,
      clientId,
      expiresAt: this.now() + expiresIn * 1000,
      intervalMs: interval * 1000,
      nextPollAt: this.now() + interval * 1000,
    });
    return {
      flowId,
      userCode: r.user_code,
      verificationUri: typeof r.verification_uri === 'string' ? r.verification_uri : 'https://github.com/login/device',
      expiresIn,
      interval,
    };
  }

  async poll(flowId: string): Promise<PollResult> {
    const f = this.flows.get(flowId);
    if (!f) return { status: 'expired', message: 'This sign-in expired. Start again.' };
    const t = this.now();
    if (t > f.expiresAt) {
      this.flows.delete(flowId);
      return { status: 'expired', message: 'The code expired. Start again.' };
    }
    // Asked too early: tell the browser to wait; GitHub is not contacted.
    if (t < f.nextPollAt) return { status: 'pending', interval: Math.ceil(f.intervalMs / 1000) };
    f.nextPollAt = t + f.intervalMs;
    const r = await this.post(`${this.web}/login/oauth/access_token`, {
      client_id: f.clientId,
      device_code: f.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    });
    if (typeof r.access_token === 'string') {
      this.flows.delete(flowId);
      return this.identify(r.access_token);
    }
    switch (r.error) {
      case 'authorization_pending':
        return { status: 'pending', interval: Math.ceil(f.intervalMs / 1000) };
      case 'slow_down':
        f.intervalMs = (typeof r.interval === 'number' ? r.interval : f.intervalMs / 1000 + 5) * 1000;
        f.nextPollAt = t + f.intervalMs;
        return { status: 'pending', interval: Math.ceil(f.intervalMs / 1000) };
      case 'access_denied':
        this.flows.delete(flowId);
        return { status: 'denied', message: 'Sign-in was cancelled on GitHub.' };
      case 'expired_token':
        this.flows.delete(flowId);
        return { status: 'expired', message: 'The code expired. Start again.' };
      default:
        this.flows.delete(flowId);
        return { status: 'error', message: `GitHub sign-in failed (${String(r.error ?? 'unknown error')}).` };
    }
  }

  /** Read who the token belongs to; the token is not kept. */
  private async identify(token: string): Promise<PollResult> {
    const res = await fetch(`${this.api}/user`, {
      headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'cic-ide' },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { status: 'error', message: `GitHub did not return your account (HTTP ${res.status}).` };
    const u = (await res.json()) as { login?: unknown; id?: unknown; name?: unknown };
    if (typeof u.login !== 'string' || typeof u.id !== 'number') return { status: 'error', message: 'GitHub did not say which account this is.' };
    return { status: 'done', login: u.login, id: String(u.id), name: typeof u.name === 'string' ? u.name : null };
  }
}
