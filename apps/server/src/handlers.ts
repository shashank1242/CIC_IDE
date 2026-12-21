import { Topics, type PartAbout, type Project } from '@cic/protocol';
import type { Hub } from './hub.js';
import type { IndexService } from './indexing/service.js';
import type { IndexStore } from './indexing/store.js';
import type { ProjectRegistry } from './projects/registry.js';
import type { CloneManager } from './repos/clone.js';
import { findInstructionFiles, listDir } from './fsbrowse.js';
import fs from 'node:fs';
import nodePath from 'node:path';
import type { Handlers } from './rpc.js';
import { RpcError } from './errors.js';
import { saveAndReindex } from './edit.js';
import type { GraphService } from './graph.js';
import type { PartsService } from './parts.js';
import { person } from './team/handlers.js';
import { listProfiles } from './agents/profiles.js';

export interface HandlerDeps {
  version: string;
  startedAt: number;
  cicHome: string;
  projects: ProjectRegistry;
  hub: Hub;
  index: IndexService;
  indexStore: IndexStore;
  clones: CloneManager;
  graph: GraphService;
  parts: PartsService;
  about: (project: Project, part: string) => Promise<PartAbout>;
  edited: (project: Project, file: string) => Promise<Record<string, string[]>>;
  /** Remember who did what. */
  audit: (userId: string, action: string, detail: string) => void;
  /** Stop every terminal of a project that is being forgotten, or not trusted any more. */
  stopAgents?: (projectId: string) => void;
  /** What removing a project would stop, for `userId` to see before they do it. */
  whatStops?: (projectId: string, userId: string | null) => { awake: string[]; openTasks: number; people: string[] };
  /** More agents may be awake now, or any at all. */
  onAgentsChanged?: (projectId: string) => void;
}

export function createHandlers(
  deps: HandlerDeps,
): Omit<Handlers, Extract<keyof Handlers, `agents.${string}` | `panes.${string}` | `tasks.${string}` | `messages.${string}` | `agent.${string}` | `checks.${string}` | `review.${string}` | `reports.${string}` | `verify.${string}` | `history.${string}` | `skills.${string}` | `ship.${string}` | `git.${string}` | `team.${string}` | `presence.${string}` | `sharing.${string}` | `coedit.${string}` | `repo.${string}` | `handoffs.${string}` | `notes.${string}` | `subtrees.${string}`> | 'parts.wake'> {
  const { projects, hub, index, indexStore, clones, graph, parts } = deps;
  const projectsChanged = () => hub.broadcast(Topics.projectsChanged, projects.list());
  const project = (id: string): Project => {
    const p = projects.get(id);
    if (!p) throw new RpcError('not_found', `Unknown project: ${id}`);
    return p;
  };

  return {
    'system.info': () => ({
      version: deps.version,
      node: process.version,
      platform: process.platform,
      pid: process.pid,
      startedAt: deps.startedAt,
      cicHome: deps.cicHome,
    }),
    'projects.list': () => projects.list(),
    'projects.add': ({ path }) => {
      const { project: p, created } = projects.add(path);
      if (created) projectsChanged();
      return p;
    },
    'projects.removal': ({ id }, scope) => {
      project(id);
      return deps.whatStops?.(id, scope.kind === 'user' ? scope.userId : null) ?? { awake: [], openTasks: 0, people: [] };
    },
    'projects.remove': ({ id }) => {
      deps.stopAgents?.(id);
      index.forget(id);
      graph.forget(id);
      parts.forget(id);
      const removed = projects.remove(id);
      if (removed) projectsChanged();
      return { removed };
    },
    'projects.open': ({ id }) => {
      project(id);
      const p = projects.markOpened(id);
      projectsChanged();
      index.open(p);
      return p;
    },
    'projects.setTrusted': ({ id, trusted }, scope) => {
      project(id);
      const p = projects.setTrusted(id, trusted);
      deps.audit(person(scope).userId, trusted ? 'project.trust' : 'project.distrust', `${p.name} (${p.root})`);
      projectsChanged();
      if (trusted) deps.onAgentsChanged?.(id);
      else deps.stopAgents?.(id);
      return p;
    },
    'projects.setAgents': ({ id, agent, maxAwake }) => {
      if (agent && !listProfiles().some((p) => p.id === agent && p.id !== 'shell')) throw new RpcError('invalid_params', `Unknown agent: ${agent}`);
      projects.setAgents(id, { agent, maxAwake });
      projectsChanged();
      deps.onAgentsChanged?.(id);
      return { ok: true };
    },
    'projects.trustInfo': ({ id }) => {
      const p = project(id);
      return { instructionFiles: findInstructionFiles(p.root), hasGit: fs.existsSync(nodePath.join(p.root, '.git')) };
    },
    'repos.preview': ({ url }) => {
      const r = clones.preview(url);
      return { cloneUrl: r.cloneUrl, host: r.host, name: r.name, branch: r.branch, target: r.target, exists: r.exists };
    },
    'repos.clone': (req) => clones.start(req),
    'repos.cancel': ({ jobId }) => ({ cancelled: clones.cancel(jobId) }),
    'fs.listDir': ({ path }) => listDir(path),
    'index.status': ({ projectId }) => index.status(project(projectId)),
    'index.rebuild': ({ projectId, full }) => {
      const p = project(projectId);
      void index.index(p, { force: full ?? false }).catch(() => undefined);
      return index.status(p);
    },
    'snippets.search': ({ projectId, ...opts }) => {
      project(projectId);
      return indexStore.search(projectId, opts);
    },
    'snippets.summaries': ({ projectId, ids }) => {
      project(projectId);
      return indexStore.summaries(projectId, ids);
    },
    'parts.level': async ({ projectId, part }) => (await parts.tree(project(projectId))).level(part),
    'parts.picture': ({ projectId, part }) => parts.picture(project(projectId), part),
    'parts.about': ({ projectId, part }) => deps.about(project(projectId), part),
    'parts.edited': ({ projectId, file }) => deps.edited(project(projectId), file),
    'parts.find': async ({ projectId, query, limit }) => (await parts.tree(project(projectId))).find(query, limit ?? 20),
    'parts.locate': ({ projectId, snippetId }) => {
      project(projectId);
      const s = indexStore.summaries(projectId, [snippetId])[0];
      return { part: s ? `${s.file}#${s.id}` : null };
    },
    'snippets.save': ({ projectId, id, code, expected }) => saveAndReindex(indexStore, index, project(projectId), id, code, expected),
    'snippets.get': ({ projectId, id }) => {
      project(projectId);
      const detail = indexStore.get(projectId, id);
      if (!detail) throw new RpcError('not_found', `Unknown snippet: ${id}`);
      return detail;
    },
  };
}
