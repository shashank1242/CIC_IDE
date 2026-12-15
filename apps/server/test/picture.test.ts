import fs from 'node:fs';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CodePicture, PartLevel, Proof } from '@cic/protocol';
import { until, world, type World } from './harness.js';

describe('the code seen from far away', () => {
  let w: World;
  const pid = () => ({ projectId: w.projectId });
  const picture = (part: string): Promise<CodePicture> => w.ok('parts.picture', { ...pid(), part });
  /** [indent, length, light] of every row. */
  const rows = (f: CodePicture['files'][number]) => {
    const b = Buffer.from(f.rows, 'base64');
    return Array.from({ length: b.length / 3 }, (_, i) => [...b.subarray(i * 3, i * 3 + 3)]);
  };
  beforeAll(async () => {
    w = await world({
      'core/shape.ts': 'export function used() {\n\treturn 1;\n}\n\nexport function alone() {\n  return 2;\n}\n',
      'app/a.ts': "import { used } from '../core/shape';\nexport function a() { return used(); }\n",
      'app/b.ts': "import { used } from '../core/shape';\nexport function b() { return used(); }\n",
      'app/long.ts': `export const x = 1;\n${'// line\n'.repeat(5000)}`,
      'README.md': '# Hello\n',
      'check.js': 'process.exit(0)\n',
    });
    await w.ok('checks.setConfig', { ...pid(), checks: [{ name: 'test', command: 'node check.js' }], setup: null, timeoutSec: 60, autoRun: false, autoVerifier: null });
  }, 60_000);
  afterAll(() => w.close());

  it('draws each line where it starts and as long as it is, brighter where others use it', async () => {
    const p = await picture('core');
    expect(p.files.map((f) => f.path)).toEqual(['core/shape.ts']);
    const r = rows(p.files[0]!);
    expect(p.files[0]!.lines).toBe(8);
    expect(r[0]!.slice(0, 2)).toEqual([0, 24]);
    expect(r[1]!.slice(0, 2)).toEqual([4, 9]); // a tab counts as four
    expect(r[3]!.slice(0, 2)).toEqual([0, 0]);
    expect(r[0]![2]).toBeGreaterThan(0);
    expect(r[4]![2]).toBe(0);
  });

  it('says which child of the level each file is in, for every level', async () => {
    for (const part of ['', 'app', 'core', 'core/shape.ts']) {
      const level: PartLevel = await w.ok('parts.level', { ...pid(), part });
      const p = await picture(part);
      expect(p.files.length).toBe(level.part.files);
      for (const f of p.files) {
        if (level.part.kind === 'file') expect(f.child).toBe(-1);
        else {
          const c = level.children[f.child]!;
          expect([c.id, ...c.holds].some((x) => f.path === x || f.path.startsWith(`${x}/`)), `${f.path} in ${c.id}`).toBe(true);
        }
      }
    }
  });

  it('stays small however long a file is, and leaves out what it cannot read', async () => {
    const long = (await picture('app')).files.find((f) => f.path === 'app/long.ts')!;
    expect(long.lines).toBe(5002);
    expect(rows(long).length).toBeLessThanOrEqual(900);
    fs.rmSync(path.join(w.repo, 'README.md'));
    const p = await picture('README.md').catch(() => null);
    expect(p?.files ?? []).toEqual([]);
  });

  it('follows an agent’s change until it is proven', async () => {
    const pane = await w.ok('panes.create', { ...pid(), agent: 'shell', title: 'Editor', part: 'core' });
    fs.writeFileSync(path.join(pane.cwd, 'core/shape.ts'), 'export function used() {\n\treturn 1;\n}\n\nexport function alone() {\n  return 3;\n}\n');
    fs.writeFileSync(path.join(pane.cwd, 'core/extra.ts'), 'export const y = 1;\n');
    const proofs = (): Promise<Proof[]> => w.ok('review.proofs', pid());
    const [p] = await proofs();
    expect(p).toMatchObject({ paneId: pane.id, state: 'never_checked' });
    expect(p!.files).toEqual(expect.arrayContaining([{ file: 'core/shape.ts', status: 'modified', lines: [[5, 5]] }, expect.objectContaining({ file: 'core/extra.ts', status: 'added' })]));
    await w.ok('checks.run', { ...pid(), paneId: pane.id });
    await until(async () => (await proofs())[0]?.state === 'verified');
    fs.appendFileSync(path.join(pane.cwd, 'core/shape.ts'), '// more\n');
    expect((await proofs())[0]!.state).toBe('checked_then_edited');
    // An agent whose folder someone deleted doesn't take the others with it.
    const other = await w.ok('panes.create', { ...pid(), agent: 'shell', title: 'Gone' });
    await w.ok('panes.close', { paneId: other.id });
    await until(() => !w.server.panes.isLive(other.id));
    await until(() => { try { fs.rmSync(other.cwd, { recursive: true, force: true }); return true; } catch { return false; } });
    expect((await proofs()).map((x) => x.paneId)).toEqual([pane.id]);
    // Its agents' folders are still there once trust is withdrawn, but git runs in none of them.
    await w.ok('projects.setTrusted', { id: w.projectId, trusted: false });
    expect(await proofs()).toEqual([]);
  }, 60_000);
});
