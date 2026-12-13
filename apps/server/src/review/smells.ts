import { isTestPath } from '@cic/indexer';
import type { Smell } from '@cic/protocol';
import { riskyLine } from './sensitive.js';

const ASSERTION = /\b(assert\w*|expect\s*\(|\.should\b|t\.(Error|Fatal)|require\.\w+\(|XCTAssert\w*)/;
const SKIP = /(\b(it|test|describe)\.(skip|only)\s*\(|\bx(it|describe)\s*\(|\bfdescribe\s*\(|@pytest\.mark\.skip|@unittest\.skip|@Disabled\b|@Ignore\b|\bt\.Skip\(|#\[ignore\]|\bpending\s*\()/;
const SUPPRESSION = /(eslint-disable|@ts-ignore|@ts-expect-error|@ts-nocheck|#\s*type:\s*ignore|#\s*noqa|#\s*pylint:\s*disable|#\[allow\(|\/\/\s*nolint|@SuppressWarnings|#pragma\s+warning\s+disable|rubocop:disable|phpcs:ignore)/;
const THRESHOLD = /(threshold|coverage|minimum|min_?cov|fail_under|branches|functions|lines|statements)/i;

interface FileDiff {
  file: string;
  deleted: boolean;
  added: { line: number; text: string }[];
  removed: string[];
}

export function parseUnifiedDiff(diff: string): FileDiff[] {
  const files: FileDiff[] = [];
  let cur: FileDiff | null = null;
  let newLine = 0;
  let oldPath = '';
  for (const raw of diff.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('diff --git ')) {
      cur = null;
      continue;
    }
    if (!cur && line.startsWith('+++ ')) {
      const p = line.slice(4).trim();
      cur = { file: p === '/dev/null' ? oldPath : p.replace(/^b\//, ''), deleted: p === '/dev/null', added: [], removed: [] };
      files.push(cur);
      continue;
    }
    if (!cur && line.startsWith('--- ')) {
      oldPath = line.slice(4).trim().replace(/^a\//, '');
      continue;
    }
    const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      newLine = Number(hunk[1]);
      continue;
    }
    if (!cur) continue;
    if (line.startsWith('+')) cur.added.push({ line: newLine++, text: line.slice(1) });
    else if (line.startsWith('-')) cur.removed.push(line.slice(1));
    else if (line.startsWith(' ')) newLine++;
  }
  return files;
}

/**
 * Patterns that often mean an agent made checks pass instead of making code
 * correct. They are prompts for a human look, not verdicts.
 */
export function detectSmells(diff: string): Omit<Smell, 'snippetId'>[] {
  const all = parseUnifiedDiff(diff);
  const smells: Omit<Smell, 'snippetId'>[] = [];
  for (const f of all) {
    if (f.deleted && isTestPath(f.file)) smells.push({ rule: 'deleted_tests', message: 'Test file deleted', file: f.file, line: null });
  }
  const files = all.filter((f) => !f.deleted);
  const tests = files.filter((f) => isTestPath(f.file));
  const code = files.filter((f) => !isTestPath(f.file));
  if (tests.length && code.length) {
    for (const t of tests) {
      if (t.removed.length === 0) continue; // only new tests: that's how it should be
      smells.push({ rule: 'tests_with_code', message: `Existing tests rewritten together with the code they test (${code.length} code file${code.length === 1 ? '' : 's'})`, file: t.file, line: null });
    }
  }
  for (const f of files) {
    const removedAsserts = f.removed.filter((l) => ASSERTION.test(l)).length;
    const addedAsserts = f.added.filter((l) => ASSERTION.test(l.text)).length;
    if (removedAsserts > addedAsserts) {
      smells.push({ rule: 'deleted_assertions', message: `${removedAsserts - addedAsserts} assertion${removedAsserts - addedAsserts === 1 ? '' : 's'} removed`, file: f.file, line: null });
    }
    for (const a of f.added) {
      smells.push(...riskyLine(f.file, a.line, a.text));
      if (SKIP.test(a.text)) smells.push({ rule: 'skipped_tests', message: `Test skipped or focused: ${a.text.trim().slice(0, 120)}`, file: f.file, line: a.line });
      if (SUPPRESSION.test(a.text)) smells.push({ rule: 'new_suppressions', message: `New suppression: ${a.text.trim().slice(0, 120)}`, file: f.file, line: a.line });
    }
    // A threshold line rewritten with a smaller number.
    const shape = (l: string) => l.replace(/[\d.]+/g, '#').trim();
    const earlier = new Map<string, string>();
    for (const r of f.removed) if (THRESHOLD.test(r) && !earlier.has(shape(r))) earlier.set(shape(r), r);
    for (const a of f.added) {
      if (!earlier.size || !THRESHOLD.test(a.text)) continue;
      const before = earlier.get(shape(a.text));
      if (!before) continue;
      const oldNums = (before.match(/\d+(\.\d+)?/g) ?? []).map(Number);
      const newNums = (a.text.match(/\d+(\.\d+)?/g) ?? []).map(Number);
      if (oldNums.length === newNums.length && newNums.some((n, i) => n < oldNums[i]!)) {
        smells.push({ rule: 'lowered_thresholds', message: `Threshold lowered: ${before.trim().slice(0, 80)} → ${a.text.trim().slice(0, 80)}`, file: f.file, line: a.line });
      }
    }
  }
  return smells;
}
