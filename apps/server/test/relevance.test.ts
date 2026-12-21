import { describe, expect, it } from 'vitest';
import type { Note, Task } from '@cic/protocol';
import { rank, stem, type Candidate } from '../src/agents/subtrees.js';
import cic from './fixtures/cic-parts.json' with { type: 'json' };

/**
 * cic_relevant on the project the subtree seed uses (CIC itself, branch feature/code-picture of E:\cic-swarm\picture): the parts as
 * CIC reads them, with what each is for, its ties and the names inside it, kept in fixtures/cic-parts.json.
 */
const parts = cic as unknown as Candidate[];
const top = (goal: string, notes: Note[] = [], recent: { part: string; task: Task }[] = []) => rank(goal, '', parts, notes, recent);
const ids = (goal: string) => top(goal).map((r) => r.part.id);
/** A reason a person can check about the part itself comes first; ties only ever follow it. */
const FIRST = /^(Its name, |Its purpose mentions |It holds |A note there says |Recent work there: |\S+ in it: )/;

describe('which parts matter for a goal', () => {
  it('cuts words to their stems, whole words only', () => {
    expect(new Set(['index', 'indexes', 'indexing', 'indexer', 'indexed'].map(stem))).toEqual(new Set(['index']));
    expect(stem('readiness')).toBe(stem('ready'));
    expect(stem('queries')).toBe(stem('query'));
    expect(stem('reviewer')).toBe(stem('review'));
    expect(stem('important')).not.toBe(stem('import'));
    expect(stem('user')).toBe('user');
  });

  it('finds the indexer for indexing, and names nothing for a word it merely contains', () => {
    const r = top('speed up indexing');
    expect(r[0]).toMatchObject({ part: { id: 'packages/indexer' }, why: expect.stringMatching(/^Its name, indexer, matches "indexing"/) });
    expect(r[1]).toMatchObject({ part: { id: 'apps/server' }, why: expect.stringMatching(/^It holds src\/indexing\//) });
    // index.html is an entry file, not indexing; the protocol is only tied to the parts that matter.
    expect(ids('speed up indexing')).not.toContain('apps/web');
    expect(ids('speed up indexing')).not.toContain('packages/protocol');
    expect(r.map((x) => x.why).join(' ')).not.toMatch(/index\.html/);
  });

  it.each([
    ['Give agents a new MCP tool', 'packages/mcp', /^Its purpose mentions "mcp", "agents" and "tools"/],
    ['Change the wire protocol schemas', 'packages/protocol', /^Its purpose mentions "schemas", "wire" and "protocol"/],
    ['Redesign the UI', 'apps/web', /^Its purpose mentions "ui"/],
    ['Add tree-sitter queries for Kotlin', 'packages/indexer/queries', /^Its purpose mentions "tree", "sitter" and "queries"/],
    ['Review agent work before it ships', 'apps/server/skills/cic-reviewer', /review/],
    ['Store sessions in sqlite', 'apps/server', /^Its purpose mentions "sqlite"/],
  ])('%s: %s first', (goal, part, why) => {
    const r = top(goal);
    expect(r[0]!.part.id).toBe(part);
    expect(r[0]!.why).toMatch(why);
  });

  it('gives every part a reason about the part itself, and ties only as support', () => {
    for (const goal of ['speed up indexing', 'Give agents a new MCP tool', 'Review agent work before it ships', 'Store sessions in sqlite', 'Redesign the UI']) {
      for (const r of top(goal)) expect(r.why, `${goal}: ${r.part.id}`).toMatch(FIRST);
    }
    expect(top('speed up indexing')[0]!.why).toMatch(/; apps\/server uses it$/);
  });

  it('names no part for a goal the project has no words for', () => {
    expect(top('Translate the invoices into French')).toEqual([]);
  });

  it('reads notes and recent work in a part', () => {
    const note: Note = { id: 'n', projectId: 'p', part: 'packages/protocol', text: 'Keep the Handoff type stable: agents parse it.', by: 'user:u', editedBy: null, taskId: null, createdAt: 1, updatedAt: 1 };
    const r = top('Rename a field of the handoff', [note]);
    // The server holds handoffs.ts and the web app HandoffDialog.tsx; the protocol is there only because of the note.
    expect(r.map((x) => x.part.id)).toEqual(['apps/server', 'apps/web', 'packages/protocol']);
    expect(r[2]!.why).toMatch(/^A note there says "Keep the Handoff type stable/);
    expect(top('Rename a field of the handoff').map((x) => x.part.id)).not.toContain('packages/protocol');
    const task = { id: 't', number: 7, title: 'Make the minimap smoother' } as Task;
    expect(top('The minimap stutters', [], [{ part: 'apps/web/src', task }])[0]).toMatchObject({ part: { id: 'apps/web' }, why: expect.stringMatching(/^Recent work there: T-7 "Make the minimap smoother"/) });
  });

  it('gives the same answer every time, whatever order the parts come in', () => {
    const goal = 'Review agent work before it ships';
    expect(rank(goal, '', [...parts].reverse(), [], [])).toEqual(top(goal));
  });
});
