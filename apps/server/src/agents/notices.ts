import { Topics, type PaneNotice } from '@cic/protocol';
import type { Hub } from '../hub.js';

type Parts = Pick<PaneNotice, 'setup' | 'delivery'>;

/** What people should know about a pane that its terminal doesn't show (see PaneNotice). */
export class PaneNotices {
  private readonly notices = new Map<string, PaneNotice>();

  constructor(private readonly hub: Hub) {}

  get(paneId: string): PaneNotice | null {
    return this.notices.get(paneId) ?? null;
  }

  list(projectId: string): PaneNotice[] {
    return [...this.notices.values()].filter((n) => n.projectId === projectId);
  }

  update(pane: { id: string; projectId: string }, patch: Partial<Parts>): void {
    const prev = this.notices.get(pane.id) ?? { paneId: pane.id, projectId: pane.projectId, setup: null, delivery: null };
    const next = { ...prev, ...patch };
    if (JSON.stringify(prev) === JSON.stringify(next)) return;
    this.notices.set(pane.id, next);
    this.hub.broadcast(Topics.paneNotice, next);
  }

  forget(paneId: string): void {
    this.notices.delete(paneId);
  }
}
