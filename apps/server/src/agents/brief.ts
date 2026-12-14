import { ago, changeWords, cut, isOpen, partFile, partHolds, standWord, strandsOf, type About, type Handoff, type Part, type PartAbout, type Project, type Proof, type Report, type Strand } from '@cic/protocol';
import type { Words } from '../about.js';
import { broughtIn, type History, type PastCommit } from '../history.js';
import type { IndexStore } from '../indexing/store.js';
import type { PartsService } from '../parts.js';
import type { AgentStore } from './store.js';

export interface BriefDeps {
  agents: AgentStore;
  parts: PartsService;
  history: History;
  index: Pick<IndexStore, 'summaries' | 'get'>;
  handoffs: (projectId: string) => Handoff[];
  reports: (projectId: string) => Report[];
  proofs: (projectId: string) => Promise<Proof[]>;
}

const about = (part: string, w: Words | null | undefined, commits: PastCommit[]): About => ({
  part, words: w?.words ?? null, of: w?.of ?? null, from: w?.from ?? null, commits: commits.map(({ id, at, by, title }) => ({ id, at, by, title })),
});

/** What is known about a part of the project: shown to people on a sleeping terminal, and told to the agent that wakes there. */
export class Briefs {
  constructor(private readonly d: BriefDeps) {}

  /** What a part and the parts in it are for, and what people did there. */
  async about(project: Project, wanted: string): Promise<PartAbout> {
    const tree = await this.d.parts.tree(project);
    const level = tree.level(wanted);
    const { part } = level;
    const [words, all] = await Promise.all([this.d.parts.wordsOn(project, tree, level), this.d.history.of(project)]);
    const shipped = new Set(this.d.agents.listTasks(project.id).filter((t) => t.status === 'shipped').map((t) => t.paneId));
    const agents = broughtIn(all, this.d.agents.listPanes(project.id).filter((p) => shipped.has(p.id)));
    const commits = all.filter((c) => c.parents.length < 2);
    // Work that was merged is told as work where its agent lives, so not a second time as a commit.
    const told = (p: Part, c: PastCommit) => {
      const by = agents.get(c.id);
      return by !== undefined && partHolds(p, by.part);
    };
    const here = tree.touching([part], commits, 4, told)[0]!;
    const below = tree.touching(level.children, commits, 1, told);
    return {
      here: about(part.id, words[0], here), children: level.children.map((c, i) => about(c.id, words[i + 1], below[i]!)),
      ...(part.snippet ? this.snippetTies(project.id, part.snippet.id) : tree.ties(part.id)),
    };
  }

  /** A snippet's links are known one by one, not only file by file. */
  private snippetTies(projectId: string, id: string): Pick<PartAbout, 'uses' | 'usedBy'> {
    const d = this.d.index.get(projectId, id);
    const ties = (links: NonNullable<typeof d>['outgoing']) => {
      const found = new Map<string, number>();
      for (const l of links) if (l.kind !== 'contains' && l.snippet.id !== id) found.set(l.snippet.id, (found.get(l.snippet.id) ?? 0) + l.weight);
      const of = new Map(links.map((l) => [l.snippet.id, l.snippet]));
      return [...found].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([x]) => ({ id: `${of.get(x)!.file}#${x}`, label: of.get(x)!.name || base(of.get(x)!.file) }));
    };
    return { uses: ties(d?.outgoing ?? []), usedBy: ties(d?.incoming ?? []) };
  }

  private async strands(project: Project, part: Part): Promise<Strand[]> {
    const tasks = this.d.agents.listTasks(project.id);
    const files = new Map(this.d.index.summaries(project.id, [...new Set(tasks.filter((t) => !t.paneId).flatMap((t) => t.snippetIds))]).map((s) => [s.id, s.file]));
    const panes = this.d.agents.listPanes(project.id);
    // Looking at what changed takes git a moment: only when some agent here has a copy of its own.
    const proofs = panes.some((p) => p.role === 'worker' && p.isolated && partHolds(part, p.part)) ? await this.d.proofs(project.id) : [];
    const all = strandsOf({ tasks, panes, handoffs: this.d.handoffs(project.id), reports: this.d.reports(project.id), proofs, fileOf: (id) => files.get(id) });
    return all.filter((s) => s.parts.some((p) => partHolds(part, p)));
  }

  /**
   * The same a person sees on a sleeping terminal, in lines for an agent: what the part is for, what is
   * open there, what was done lately. `without`: the task it is being given anyway.
   */
  async tell(project: Project, wanted: string, without: string | null = null): Promise<string> {
    const now = Date.now();
    const tree = await this.d.parts.tree(project);
    const { part } = tree.level(wanted);
    const [a, strands] = await Promise.all([this.about(project, wanted), this.strands(project, part)]);
    const rest = strands.filter((s) => s.task?.id !== without || without === null);
    const open = rest.filter(isOpen);
    const line = (s: Strand) => {
      const where = s.parts[0] !== part.id ? ` in ${s.parts[0] ? partFile(s.parts[0]) : 'the Origin'}` : '';
      const findings = s.stand === 'changes' ? s.report!.findings.slice(0, 3).map((f) => ` [${f.severity}] ${f.file ? `${f.file}${f.line ? `:${f.line}` : ''}: ` : ''}${cut(f.message, 200)}`).join('') : '';
      return `- ${s.task ? `T-${s.task.number} "${s.title}"` : s.title || 'Changes without a task'}${where}: ${standWord(s)}, ${ago(s.at, now)}.${isOpen(s) && s.proof ? ` ${changeWords(s.proof)}.` : ''}${s.said ? ` "${cut(s.said, isOpen(s) ? 300 : 160)}"` : ''}${findings}`;
    };
    const names = (t: { id: string }[]) => t.map((x) => partFile(x.id)).join(', ');
    const lines = [
      a.here.words && `- What it is for: ${a.here.of ? `${a.here.of}: ` : ''}${a.here.words} (${a.here.from})`,
      ...open.slice(0, 6).map(line),
      open.length > 6 && `- ${open.length - 6} more open: see cic_tasks.`,
      ...rest.filter((s) => !isOpen(s)).slice(0, 2).map(line),
      ...a.here.commits.slice(0, 2).map((c) => `- ${c.by} committed "${c.title}", ${ago(c.at, now)}.`),
      a.uses.length > 0 && `- Its code uses: ${names(a.uses)}`,
      a.usedBy.length > 0 && `- Used by: ${names(a.usedBy)}`,
    ].filter(Boolean);
    return lines.length ? `Where ${part.kind === 'origin' ? 'the project' : partFile(part.id)} stands, from CIC's records:\n${lines.join('\n')}` : '';
  }
}

const base = (p: string) => p.slice(p.lastIndexOf('/') + 1);
