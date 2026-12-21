import crypto from 'node:crypto';
import fs from 'node:fs';
import { Topics, type Pane } from '@cic/protocol';
import path from 'node:path';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { WebSocketServer, type WebSocket } from 'ws';
import { RequestGuard, clearedSessionCookie, generateToken, securityHeaders, sessionCookie, tokenMatches } from './auth.js';
import type { ServerConfig } from './config.js';
import { openDb, type Db } from './db.js';
import { createHandlers } from './handlers.js';
import { Hub } from './hub.js';
import { IndexService } from './indexing/service.js';
import { IndexStore } from './indexing/store.js';
import { ProjectRegistry } from './projects/registry.js';
import { CloneManager } from './repos/clone.js';
import { GraphService } from './graph.js';
import { PartsService } from './parts.js';
import { Handoffs } from './agents/handoffs.js';
import { Briefs } from './agents/brief.js';
import { Subtrees } from './agents/subtrees.js';
import { createSubtreeHandlers } from './agents/subtree-handlers.js';
import { History } from './history.js';
import { Notes } from './agents/notes.js';
import { dispatch, type Scope } from './rpc.js';
import { createRequire } from 'node:module';
import { ActivityTracker } from './agents/activity.js';
import { createAgentHandlers } from './agents/handlers.js';
import { PaneManager } from './agents/panes.js';
import { PaneNotices } from './agents/notices.js';
import { AgentStore } from './agents/store.js';
import { ReviewService } from './review/service.js';
import { createReviewHandlers } from './review/handlers.js';
import { SkillStore } from './skills/store.js';
import { createSkillHandlers } from './skills/handlers.js';
import { ShipService } from './ship/service.js';
import { createShipHandlers } from './ship/handlers.js';
import { TeamStore } from './team/store.js';
import { LiveTeam } from './team/live.js';
import { Viewers } from './team/viewers.js';
import { Throttle } from './team/throttle.js';
import { GitHubDeviceFlow } from './team/github.js';
import { SharingService } from './team/sharing.js';
import { createTeamHandlers } from './team/handlers.js';
import { CoeditService } from './team/coedit.js';
import { BranchService } from './repos/branches.js';
import { createRepoHandlers } from './repos/handlers.js';
import { saveAndReindex } from './edit.js';
import { RpcError } from './errors.js';
import type { UserScope } from './rpc.js';

export const VERSION: string = (
  JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as {
    version: string;
  }
).version;

export interface CicServer {
  app: FastifyInstance;
  panes: PaneManager;
  agents: AgentStore;
  team: TeamStore;
  coedit: CoeditService;
  subtrees: Subtrees;
  /** Run one RPC as a given caller (tests and internal tools); same checks as the WebSocket path. */
  invoke(method: string, params: unknown, scope: Scope): Promise<import('@cic/protocol').ServerMessage>;
  index: IndexService;
  token: string;
  hub: Hub;
  db: Db;
  /** Start listening; resolves to the bound port. */
  listen(): Promise<number>;
  close(): Promise<void>;
}

const MAX_FRAME_BYTES = 1 << 20;
/** WebSocket keepalive: SSH tunnels and proxies drop idle connections, and dead peers must be noticed. */
const HEARTBEAT_MS = 25_000;

/** Path of the built cic-mcp server that agent panes launch. */
function resolveMcpScript(): string {
  const require = createRequire(import.meta.url);
  const pkg = require.resolve('@cic/mcp/package.json');
  return path.join(path.dirname(pkg), 'dist', 'cic-mcp.js');
}

export async function createServer(config: ServerConfig): Promise<CicServer> {
  const token = config.token ?? generateToken();
  const db = openDb(config.cicHome);
  const hub = new Hub();
  const projects = new ProjectRegistry(db);
  const startedAt = Date.now();
  const allowedPorts = (port: number) => [port, ...config.extraAllowedPorts, ...(config.forwardedPorts ?? [])];
  let publicOrigins: string[] = [];
  let guard = new RequestGuard(allowedPorts(config.port), publicOrigins);
  const team = new TeamStore(db, (id) => hub.isOnline(id));
  const owner = team.owner();
  const live = new LiveTeam(hub);
  const throttle = new Throttle();
  const github = new GitHubDeviceFlow(config.githubWeb ?? 'https://github.com', config.githubApi ?? 'https://api.github.com');
  hub.onUserLeft((userId) => {
    live.userLeft(userId);
    hub.broadcast(Topics.usersChanged, team.list());
  });

  /** Who is asking: the owner (daemon token as Bearer) or a person's session cookie. */
  const personFor = (headers: IncomingMessage['headers']): UserScope | null => {
    const bearer = RequestGuard.bearer(headers);
    if (bearer && tokenMatches(token, bearer)) return { kind: 'user', userId: owner.id, role: 'owner', name: team.get(owner.id)?.name ?? owner.name };
    const s = team.resolveSession(RequestGuard.sessionSecret(headers));
    return s ? { kind: 'user', userId: s.user.id, role: s.user.role, name: s.user.name, sessionId: s.sessionId } : null;
  };
  const remoteKey = (req: { socket: { remoteAddress?: string | undefined } }, kind: string) => `${kind}:${req.socket.remoteAddress ?? '?'}`;
  const isSecure = (req: { protocol?: string; headers: IncomingMessage['headers'] }) => req.protocol === 'https' || guard.isSecureHost(req.headers.host);

  const app = Fastify({
    logger: { level: process.env.CIC_LOG_LEVEL ?? 'info' },
    bodyLimit: MAX_FRAME_BYTES,
  });
  const indexStore = new IndexStore(db);
  const index = new IndexService(indexStore, hub, app.log);
  const clones = new CloneManager(config.workspaceRoot, projects, hub, config.allowLocalRemotes ?? false);
  const graph = new GraphService(indexStore, index.workers);
  const parts = new PartsService(indexStore, index.workers, (id) => {
    const p = projects.get(id);
    return p ? (index.status(p).stats?.indexedAt ?? 0) : 0;
  });
  const agents = new AgentStore(db);
  let boundPort = config.port;
  const skills = new SkillStore(db, config.cicHome);
  const notices = new PaneNotices(hub);
  /** Waking or stopping an agent starts or stops the clock of what it works on. */
  const clocksChanged = (pane: Pane) => {
    for (const t of agents.listTasks(pane.projectId)) if (t.paneId === pane.id && t.status === 'working') hub.broadcast(Topics.taskChanged, t);
  };
  const panes = new PaneManager({
    store: agents,
    hub,
    cicHome: config.cicHome,
    daemonUrl: () => `ws://127.0.0.1:${boundPort}/ws`,
    mcpScript: resolveMcpScript(),
    log: app.log,
    skillsFor: (project) => skills.effective(project.id, project.root),
    notices,
    current: (id) => projects.get(id),
    // Install dependencies right away, so the agent can run the project's tests.
    onStarted: (project, pane) => {
      clocksChanged(pane);
      void review.prepare(project, pane).catch((err) => app.log.warn({ err, pane: pane.id }, 'worktree setup failed'));
      void handoffs.pump(project.id);
      void subtrees.pump(project.id);
    },
    // Another lockfile may have arrived with the newer code.
    onCaughtUp: (project, pane) => {
      void review.prepare(project, pane).catch((err) => app.log.warn({ err, pane: pane.id }, 'worktree setup failed'));
      void activity.refresh(pane.id).catch(() => undefined);
    },
    onExited: (pane) => {
      clocksChanged(pane);
      live.forgetPane(pane.id);
      void handoffs.pump(pane.projectId);
      void subtrees.pump(pane.projectId);
    },
    held: (paneId) => live.lockOf(paneId).userId !== null,
    ...(config.delivery ? { delivery: config.delivery } : {}),
    ...(config.stallMs ? { stallMs: config.stallMs } : {}),
    onStalled: clocksChanged,
  });
  const viewers = new Viewers((paneId, cols, rows) => void panes.resize(paneId, cols, rows));
  const review = new ReviewService({ db, hub, projects, agents, panes, index, indexStore, graph, cicHome: config.cicHome, notices, log: app.log, skills, live });
  const activity = new ActivityTracker(panes, agents, indexStore, hub, (id) => projects.get(id), (pane) => review.snapshot(pane));
  const handoffs: Handoffs = new Handoffs({
    db, hub, projects, agents, panes, parts, activity, log: app.log,
    summaries: (projectId, ids) => indexStore.summaries(projectId, ids),
    inUse: (paneId) => live.lockOf(paneId).userId !== null || live.listPresence().some((p) => p.paneId === paneId),
    whenFree: (paneId, fn) => live.whenFree(paneId, fn),
    brief: (project, part, without, most) => briefs.tell(project, part, without, most),
    objection: (task) => review.objection(task),
  });
  const history = new History();
  const notes = new Notes({ db, hub });
  const briefs = new Briefs({
    agents, parts, history, notes, index: indexStore,
    handoffs: (id) => handoffs.list(id), reports: (id) => review.listReports(id), proofs: (id) => review.proofs(id),
  });
  const subtrees = new Subtrees({
    db, hub, projects, agents, panes, parts, handoffs, notes, log: app.log,
    brief: (project, part, most) => briefs.tell(project, part, null, most),
    whenFree: (paneId, fn) => live.whenFree(paneId, fn),
  });
  const sharing = new SharingService({
    db,
    cicHome: config.cicHome,
    port: () => boundPort,
    onOrigins: (origins) => {
      publicOrigins = origins;
      guard = new RequestGuard(allowedPorts(boundPort), publicOrigins);
    },
    route: (req, res) => app.routing(req, res),
    upgrade: (req, socket, head) => onUpgrade(req, socket, head),
    log: app.log,
    ...(config.allowLoopbackLan ? { allowLoopbackLan: true } : {}),
    ...(config.tailscaleBin ? { tailscaleBin: config.tailscaleBin } : {}),
  });
  const coedit = new CoeditService({
    hub,
    indexStore,
    project: (id) => {
      const p = projects.get(id);
      if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
      return p;
    },
    save: (p, id, code, expected) => saveAndReindex(indexStore, index, p, id, code, expected),
  });
  index.onIndexed((projectId) => coedit.onIndexed(projectId));
  const branches = new BranchService({
    cicHome: config.cicHome,
    ...(config.allowLocalRemotes ? { allowLocalRemotes: true } : {}),
    onCheckoutChanged: (p) => void index.index(p).catch(() => undefined),
  });
  hub.onConnClosed((conn) => {
    coedit.leave(conn);
    // A closed tab no longer holds a keyboard, even while the same person has CIC open elsewhere.
    for (const { paneId, userId } of viewers.left(conn)) if (!viewers.watches(userId, paneId)) live.release(paneId, userId);
  });
  const handlers = {
    ...createHandlers({
      version: VERSION, startedAt, audit: (userId, action, detail) => team.audit(userId, action, detail), cicHome: config.cicHome, projects, hub, index, indexStore, clones, graph, parts,
      about: (project, part) => briefs.about(project, part),
      edited: (project, file) => briefs.edited(project, file),
      onAgentsChanged: (id) => void handoffs.pump(id),
      stopAgents: (id) => {
        history.forget(id);
        handoffs.stopping(id);
        subtrees.stopping(id);
        for (const pane of agents.listPanes(id)) panes.close(pane.id);
      },
      whatStops: (id, userId) => ({
        awake: panes.livePanes().filter((p) => p.projectId === id).map((p) => p.title),
        openTasks: agents.listTasks(id).filter((t) => t.status !== 'shipped' && t.status !== 'cancelled').length,
        people: live.listPresence().filter((p) => p.projectId === id && p.userId !== userId).map((p) => p.name),
      }),
    }),
    ...createAgentHandlers({
      projects, hub, panes, agents, index, indexStore, graph, parts, briefs, notes, handoffs, activity, live, viewers, notices,
      signature: (pane) => review.signature(pane),
      onTaskComplete: (task, again) => {
        review.onTaskComplete(task);
        handoffs.onTaskComplete(task, again);
      },
      onDiscard: (pane) => review.forgetPane(pane),
    }),
    ...createReviewHandlers({ projects, agents, review }),
    ...createSubtreeHandlers({ projects, agents, subtrees }),
    ...createSkillHandlers({ projects, skills, panes, hub }),
    ...createTeamHandlers({ team, live, hub, sharing, agents, coedit, viewers }),
    ...createRepoHandlers({ projects, branches, hub, team }),
    ...createShipHandlers(
      new ShipService({
        db, hub, projects, agents, review, worktreesRoot: panes.worktreesRoot,
        setBase: (project, paneId, baseRef) => panes.setBase(project, paneId, baseRef, null),
        ...(config.githubApi ? { githubApi: config.githubApi } : {}),
        ...(config.tokenStore ? { tokens: config.tokenStore } : {}),
        audit: (userId, action, detail) => team.audit(userId, action, detail),
      }),
      (userId, action, detail) => team.audit(userId, action, detail),
    ),
  };

  // Every HTTP request must name our loopback host (blocks DNS rebinding).
  app.addHook('onRequest', async (req, reply) => {
    if (!guard.hostAllowed(req.headers.host)) {
      return reply.code(403).send({ error: 'forbidden_host' });
    }
    if (!guard.originAllowed(req.headers.origin)) {
      return reply.code(403).send({ error: 'forbidden_origin' });
    }
    const url = req.url.split('?')[0] ?? '';
    const open = url === '/api/health' || url === '/api/print-link' || url === '/api/session' || url.startsWith('/api/join/') || !url.startsWith('/api/');
    if (!open && !personFor(req.headers)) {
      req.log.warn({ path: url }, 'rejected an API request without a valid session');
      return reply.code(401).send({ error: 'unauthorized' });
    }
  });

  app.addHook('onSend', async (req, reply, payload) => {
    for (const [k, v] of Object.entries(securityHeaders(guard.allowedHost(req.headers.host), isSecure(req)))) reply.header(k, v);
    if (req.url.startsWith('/api/')) reply.header('cache-control', 'no-store');
    return payload;
  });

  app.get('/api/health', async () => ({ ok: true, app: 'cic' }));

  // `npm run url`: print the sign-in link again, in the daemon's own terminal only. Whoever
  // asks learns nothing, so agents running as the same user can't use this to become the owner.
  let lastPrint = 0;
  app.post('/api/print-link', async (req, reply) => {
    if (!config.printLink || !/^(::ffff:)?127\.|^::1$/.test(req.socket.remoteAddress ?? '')) return reply.code(404).send({ error: 'not_found' });
    if (Date.now() - lastPrint < 3000) return reply.code(429).send({ error: 'too_many_attempts' });
    lastPrint = Date.now();
    config.printLink();
    return reply.code(204).send();
  });

  /** Sign-in attempts are throttled per address; returns false (and replies 429) when blocked. */
  const throttled = (req: { socket: { remoteAddress?: string | undefined } }, reply: import('fastify').FastifyReply, kind: string): boolean => {
    const wait = throttle.retryAfter(remoteKey(req, kind));
    if (wait <= 0) return false;
    void reply.code(429).header('retry-after', String(Math.ceil(wait / 1000))).send({ error: 'too_many_attempts', retryAfter: Math.ceil(wait / 1000) });
    return true;
  };
  const startSession = (req: { headers: IncomingMessage['headers']; protocol?: string }, reply: import('fastify').FastifyReply, userId: string) => {
    const secret = team.createSession(userId, req.headers['user-agent']);
    reply.header('set-cookie', sessionCookie(secret, req.headers.host, isSecure(req)));
  };

  // The owner: exchange the daemon's startup token for a session.
  app.post<{ Body: { token?: unknown } }>('/api/session', async (req, reply) => {
    if (throttled(req, reply, 'token')) return reply;
    const given = typeof req.body?.token === 'string' ? req.body.token : null;
    if (!tokenMatches(token, given)) {
      throttle.fail(remoteKey(req, 'token'));
      req.log.warn('rejected a sign-in with a wrong token');
      return reply.code(401).send({ error: 'bad_token' });
    }
    throttle.succeed(remoteKey(req, 'token'));
    startSession(req, reply, owner.id);
    team.audit(owner.id, 'signin', 'daemon token');
    return reply.code(204).send();
  });

  // Sign out this browser (ends this session only).
  app.delete('/api/session', async (req, reply) => {
    const ended = team.endSession(RequestGuard.sessionSecret(req.headers));
    if (ended) hub.closeSession(ended);
    reply.header('set-cookie', clearedSessionCookie(req.headers.host));
    return reply.code(204).send();
  });

  // Does the browser already hold a valid session?
  app.get('/api/session', async (req, reply) => reply.code(personFor(req.headers) ? 204 : 401).send());

  // Teammates: what the sign-in page can offer.
  app.get('/api/join/options', async () => ({ github: Boolean(team.github().clientId) }));

  // Teammates: redeem an invite link.
  app.post<{ Body: { code?: unknown; name?: unknown } }>('/api/join/invite', async (req, reply) => {
    if (throttled(req, reply, 'invite')) return reply;
    const code = typeof req.body?.code === 'string' ? req.body.code.trim() : '';
    const name = typeof req.body?.name === 'string' ? req.body.name.trim().slice(0, 40) : undefined;
    const user = team.acceptInvite(code, name);
    if (!user) {
      throttle.fail(remoteKey(req, 'invite'));
      return reply.code(401).send({ error: 'bad_invite', message: 'This invite is not valid: it may have been used, revoked or expired. Ask for a new one.' });
    }
    throttle.succeed(remoteKey(req, 'invite'));
    startSession(req, reply, user.id);
    team.audit(user.id, 'join', 'invite');
    hub.broadcast(Topics.usersChanged, team.list());
    return reply.code(204).send();
  });

  // Teammates: sign in with GitHub (device flow; allowlisted logins only).
  app.post('/api/join/github/start', async (req, reply) => {
    if (throttled(req, reply, 'github')) return reply;
    const { clientId } = team.github();
    if (!clientId) return reply.code(404).send({ error: 'github_off', message: 'GitHub sign-in is not set up on this CIC.' });
    throttle.fail(remoteKey(req, 'github')); // starting flows costs a little; success clears it
    try {
      return await github.start(clientId);
    } catch (err) {
      return reply.code(502).send({ error: 'github', message: err instanceof Error ? err.message : String(err) });
    }
  });
  app.post<{ Body: { flowId?: unknown } }>('/api/join/github/poll', async (req, reply) => {
    const flowId = typeof req.body?.flowId === 'string' ? req.body.flowId : '';
    let r;
    try {
      r = await github.poll(flowId);
    } catch (err) {
      return reply.code(502).send({ status: 'error', message: `Could not reach GitHub: ${err instanceof Error ? err.message : String(err)}` });
    }
    if (r.status !== 'done') return r;
    const user = team.githubUser(r.login, r.id, r.name);
    if (!user) {
      team.audit(null, 'signin.refused', `GitHub ${r.login} (account ${r.id}) is not allowed`);
      return { status: 'not_allowed', message: `GitHub account ${r.login} is not allowed on this CIC. Ask the owner to add it.` };
    }
    throttle.succeed(remoteKey(req, 'github'));
    startSession(req, reply, user.id);
    team.audit(user.id, 'signin', `GitHub ${r.login}`);
    hub.broadcast(Topics.usersChanged, team.list());
    return { status: 'done' };
  });

  if (config.webDist && fs.existsSync(path.join(config.webDist, 'index.html'))) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      preCompressed: true,
      cacheControl: false,
      // Built files carry a hash of their content in their name; the page that names them must always be fresh.
      setHeaders: (res, file) => void res.header('cache-control', /[\\/]assets[\\/]/.test(file) ? 'public, max-age=31536000, immutable' : 'no-cache'),
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.method === 'GET' && !req.url.startsWith('/api/') && !req.url.startsWith('/assets/')) return reply.sendFile('index.html');
      return reply.code(404).send({ error: 'not_found' });
    });
  }

  // permessage-deflate: universe payloads for big projects are tens of MB of repetitive JSON.
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_FRAME_BYTES,
    perMessageDeflate: { threshold: 16 * 1024, zlibDeflateOptions: { level: 3 } },
  });

  const rejectUpgrade = (socket: Duplex, status: number, text: string) => {
    socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  };

  function onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const url = (req.url ?? '').split('?')[0];
    if (url !== '/ws') return rejectUpgrade(socket, 404, 'Not Found');
    if (!guard.hostAllowed(req.headers.host) || !guard.originAllowed(req.headers.origin)) {
      return rejectUpgrade(socket, 403, 'Forbidden');
    }
    let scope: Scope | null = personFor(req.headers);
    if (!scope) {
      // Agent tokens are only accepted as a bearer header, never from cookies.
      const agent = panes.authenticate(RequestGuard.bearer(req.headers));
      if (agent) scope = { kind: 'agent', ...agent };
    }
    if (!scope) {
      app.log.warn('rejected a WebSocket without a valid session');
      return rejectUpgrade(socket, 401, 'Unauthorized');
    }
    const granted = scope;
    wss.handleUpgrade(req, socket, head, (ws) => onConnection(ws, granted));
  }
  app.server.on('upgrade', onUpgrade);

  const closing = new AbortController();
  let tidying: Promise<void> = Promise.resolve();
  const alive = new WeakMap<WebSocket, boolean>();
  const heartbeat = setInterval(() => {
    agents.saveClocks();
    for (const ws of wss.clients) {
      if (alive.get(ws) === false) {
        ws.terminate();
        continue;
      }
      alive.set(ws, false);
      ws.ping();
    }
  }, HEARTBEAT_MS);
  heartbeat.unref();

  function onConnection(ws: WebSocket, scope: Scope) {
    alive.set(ws, true);
    ws.on('pong', () => alive.set(ws, true));
    // Only people's sessions receive broadcasts (terminal output, events); agents just call tools.
    if (scope.kind === 'user') {
      // Each tab gets its own connection id (co-editing rooms are per tab).
      scope = { ...scope, conn: crypto.randomBytes(9).toString('hex') };
      const wasOnline = hub.isOnline(scope.userId);
      hub.add(ws, scope.userId, scope.conn, scope.sessionId);
      if (!wasOnline) hub.broadcast(Topics.usersChanged, team.list());
    }
    ws.on('message', (data, isBinary) => {
      // Closing (e.g. the person was just revoked): ignore anything still in flight.
      if (isBinary || ws.readyState !== ws.OPEN) return;
      // An agent whose pane stopped loses access immediately.
      if (scope.kind === 'agent' && !panes.isLive(scope.paneId)) {
        ws.close(4401, 'pane stopped');
        return;
      }
      void dispatch(data.toString('utf8'), handlers, app.log, scope).then((res) => {
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(res));
      });
    });
    ws.on('error', (err) => app.log.warn({ err }, 'websocket error'));
  }

  return {
    app,
    token,
    hub,
    db,
    index,
    panes,
    agents,
    invoke: (method, params, scope) => dispatch(JSON.stringify({ t: 'req', id: 'internal', method, params }), handlers, app.log, scope),
    async listen() {
      await app.listen({ host: config.host, port: config.port });
      const addr = app.server.address();
      const port = typeof addr === 'object' && addr ? addr.port : config.port;
      boundPort = port;
      // Only now is it certain that no other CIC is running these panes.
      agents.markAllExited();
      handoffs.afterRestart();
      subtrees.afterRestart();
      activity.start();
      team.tidy();
      // One project at a time, in the background: snapshots pile up as loose files.
      tidying = (async () => {
        for (const p of projects.list()) if (!closing.signal.aborted) await review.shadow.tidy(p.id, closing.signal).catch((err) => app.log.warn({ err }, 'could not tidy snapshots'));
      })();
      await sharing.restore();
      // Port 0 (tests) binds a random port: trust that one.
      guard = new RequestGuard(allowedPorts(port), publicOrigins);
      return port;
    },
    team,
    coedit,
    subtrees,
    async close() {
      closing.abort();
      await tidying;
      clones.closeAll();
      handoffs.close();
      subtrees.close();
      await activity.stop();
      panes.closeAll();
      agents.saveClocks();
      await review.close();
      hub.closeAll();
      clearInterval(heartbeat);
      live.close();
      coedit.close();
      await sharing.close();
      wss.close();
      await index.close();
      await app.close();
      db.close();
    },
  };
}
