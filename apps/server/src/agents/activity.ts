import { Topics, type PaneActivity, type Project } from '@cic/protocol';
import type { Hub } from '../hub.js';
import type { IndexStore } from '../indexing/store.js';
import { changedRanges } from './git.js';
import type { PaneManager } from './panes.js';
import type { AgentStore } from './store.js';

const POLL_MS = 4000;
/** An agent that printed nothing since the last look has hardly changed files: look this much less often (someone may edit its folder by hand). */
const QUIET_POLLS = 5;

/**
 * Snippets a set of changed line ranges falls into. Uses the main checkout's
 * index, so positions are approximate once an agent has shifted lines; when a
 * child snippet (method) is hit, its container (class) is not reported too.
 */
export function snippetsForRanges(
  snippets: { id: string; parentId: string | null; startLine: number; endLine: number }[],
  ranges: [number, number][],
): string[] {
  const hit = new Set<string>();
  for (const [a, b] of ranges) {
    for (const s of snippets) if (s.startLine <= b && a <= s.endLine) hit.add(s.id);
  }
  for (const s of snippets) if (hit.has(s.id) && s.parentId) hit.delete(s.parentId);
  return [...hit];
}

/** Polls running panes' worktrees and publishes which snippets each one is touching. */
export class ActivityTracker {
  private readonly last = new Map<string, PaneActivity>();
  private timer: NodeJS.Timeout | null = null;
  /** The poll in progress (shutdown waits for it: it reads the database). */
  private inFlight: Promise<void> | null = null;
  private stopped = false;
  private readonly looked = new Map<string, { at: number; skipped: number }>();

  constructor(
    private readonly panes: PaneManager,
    private readonly agents: AgentStore,
    private readonly index: IndexStore,
    private readonly hub: Hub,
    private readonly projectOf: (id: string) => Project | null,
    /** Extra per-pane work each poll (shadow-history snapshots). */
    private readonly onPoll?: (pane: import('@cic/protocol').Pane) => Promise<unknown>,
  ) {}

  start(): void {
    this.stopped = false;
    this.timer ??= setInterval(() => {
      this.inFlight ??= this.tick().finally(() => (this.inFlight = null));
    }, POLL_MS);
  }

  /** Stop polling; resolves once a poll in progress has finished. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.inFlight?.catch(() => undefined);
  }

  activity(projectId: string): PaneActivity[] {
    return [...this.last.values()].filter((a) => a.projectId === projectId);
  }

  /** Compute now for one pane (also used right after claims change). */
  async refresh(paneId: string): Promise<PaneActivity | null> {
    const pane = this.agents.pane(paneId);
    if (!pane) return null;
    const project = this.projectOf(pane.projectId);
    if (!project) return null;
    let touched: string[] = [];
    let changedFiles: string[] = [];
    // A verifier's frozen copy of someone else's work is not something it is editing.
    if (pane.baseRef && pane.status === 'running' && pane.role === 'worker') {
      const changes = await changedRanges(pane.cwd, pane.baseRef);
      changedFiles = changes.map((c) => c.file);
      for (const c of changes) {
        if (c.ranges.length === 0) continue; // new file: not in the index yet
        touched.push(...snippetsForRanges(this.index.inFile(project.id, c.file), c.ranges));
      }
      touched = [...new Set(touched)];
    } else if (this.last.has(paneId)) {
      touched = this.last.get(paneId)!.touched;
      changedFiles = this.last.get(paneId)!.changedFiles;
    }
    const next: PaneActivity = { paneId, projectId: project.id, touched, claimed: this.agents.claimsOf(paneId), changedFiles };
    const prev = this.last.get(paneId);
    this.last.set(paneId, next);
    if (!prev || JSON.stringify(prev) !== JSON.stringify(next)) this.hub.broadcast(Topics.paneActivity, next);
    return next;
  }

  forget(paneId: string): void {
    this.last.delete(paneId);
    this.looked.delete(paneId);
  }

  private async tick() {
    for (const pane of this.panes.livePanes()) {
      if (this.stopped) return;
      const seen = this.looked.get(pane.id);
      // Output right after the last look may belong to a change it missed, so look once more after it goes quiet.
      if (seen && this.panes.lastOutputAt(pane.id) < seen.at - POLL_MS && seen.skipped < QUIET_POLLS - 1) {
        seen.skipped++;
        continue;
      }
      this.looked.set(pane.id, { at: Date.now(), skipped: 0 });
      await this.refresh(pane.id).catch(() => undefined);
      if (this.stopped) return;
      const current = this.agents.pane(pane.id);
      if (current && this.onPoll) await this.onPoll(current).catch(() => undefined);
    }
  }
}
