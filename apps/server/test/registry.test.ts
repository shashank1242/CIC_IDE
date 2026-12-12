import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { migrate, openDb, type Db } from '../src/db.js';
import { RpcError } from '../src/errors.js';
import { ProjectRegistry } from '../src/projects/registry.js';

let home: string;
let work: string;
let db: Db;
let clock: number;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-home-'));
  work = fs.mkdtempSync(path.join(os.tmpdir(), 'cic-work-'));
  db = openDb(home);
  clock = 1000;
});

afterEach(() => {
  db.close();
  fs.rmSync(home, { recursive: true, force: true });
  fs.rmSync(work, { recursive: true, force: true });
});

describe('ProjectRegistry', () => {
  it('adds, lists, opens and removes projects', () => {
    const reg = new ProjectRegistry(db, () => clock++);
    const a = fs.mkdirSync(path.join(work, 'alpha'), { recursive: true })!;
    const b = fs.mkdirSync(path.join(work, 'beta'), { recursive: true })!;

    const { project: pa, created } = reg.add(a);
    expect(created).toBe(true);
    expect(pa.name).toBe('alpha');
    expect(pa.trusted).toBe(false);
    expect(pa.source).toEqual({ kind: 'local' });
    const { project: pb } = reg.add(b);

    reg.markOpened(pa.id);
    expect(reg.list().map((p) => p.name)).toEqual(['alpha', 'beta']); // most recently opened first

    expect(reg.remove(pb.id)).toBe(true);
    expect(reg.remove(pb.id)).toBe(false);
    expect(reg.list()).toHaveLength(1);
    expect(fs.existsSync(b)).toBe(true); // forgetting never touches disk
  });

  it('is idempotent for the same folder, even via a different spelling', () => {
    const reg = new ProjectRegistry(db);
    const dir = fs.mkdirSync(path.join(work, 'same'), { recursive: true })!;
    const first = reg.add(dir).project;
    const again = reg.add(path.join(dir, '..', 'same'));
    expect(again.created).toBe(false);
    expect(again.project.id).toBe(first.id);
  });

  it('rejects relative, missing and non-directory paths', () => {
    const reg = new ProjectRegistry(db);
    const file = path.join(work, 'file.txt');
    fs.writeFileSync(file, 'x');
    expect(() => reg.add('relative/path')).toThrow(RpcError);
    expect(() => reg.add(path.join(work, 'nope'))).toThrow(/does not exist/);
    expect(() => reg.add(file)).toThrow(/Not a folder/);
  });

  it('errors when opening an unknown project', () => {
    const reg = new ProjectRegistry(db);
    expect(() => reg.markOpened('missing')).toThrow(/Unknown project/);
  });

  it('persists across reopen and migrations are idempotent', () => {
    const dir = fs.mkdirSync(path.join(work, 'keep'), { recursive: true })!;
    new ProjectRegistry(db).add(dir);
    migrate(db);
    db.close();
    db = openDb(home);
    expect(new ProjectRegistry(db).list().map((p) => p.name)).toEqual(['keep']);
  });
});
