interface Viewer {
  conn: string;
  userId: string;
  cols: number;
  rows: number;
}

/**
 * Who has which terminal on screen, and how much room they have for it.
 *
 * A program draws for one size, so a terminal has one size for everybody: that of whoever typed there last and is
 * still looking, or else of whoever was there first. Someone who only looks in never changes it for the others;
 * their browser fits the picture into their own window instead.
 */
export class Viewers {
  /** Per terminal, whoever decides its size first. */
  private readonly panes = new Map<string, Viewer[]>();

  constructor(private readonly resize: (paneId: string, cols: number, rows: number) => void) {}

  /** A tab shows this terminal and has this much room. True if that is now the terminal's size. */
  room(paneId: string, v: Viewer): boolean {
    const here = this.panes.get(paneId) ?? [];
    this.panes.set(paneId, here);
    const i = here.findIndex((x) => x.conn === v.conn);
    if (i === -1) here.push(v);
    else here[i] = v;
    if (here[0] !== v) return false;
    this.resize(paneId, v.cols, v.rows);
    return true;
  }

  /** Someone types: from now on it is their window that counts. */
  typed(paneId: string, conn: string): void {
    const here = this.panes.get(paneId);
    const i = here?.findIndex((x) => x.conn === conn) ?? -1;
    if (!here || i <= 0) return;
    const [v] = here.splice(i, 1);
    here.unshift(v!);
    this.resize(paneId, v!.cols, v!.rows);
  }

  /** A tab no longer shows this terminal (or any, when its connection closed). Returns what it showed, and whose it was. */
  left(conn: string, paneId?: string): { paneId: string; userId: string }[] {
    const gone: { paneId: string; userId: string }[] = [];
    for (const [id, here] of this.panes) {
      if (paneId !== undefined && id !== paneId) continue;
      const i = here.findIndex((x) => x.conn === conn);
      if (i === -1) continue;
      gone.push({ paneId: id, userId: here[i]!.userId });
      here.splice(i, 1);
      if (here.length === 0) this.panes.delete(id);
      else if (i === 0) this.resize(id, here[0]!.cols, here[0]!.rows);
    }
    return gone;
  }

  /** Does this person still have the terminal open in some tab? */
  watches(userId: string, paneId: string): boolean {
    return this.panes.get(paneId)?.some((x) => x.userId === userId) ?? false;
  }
}
