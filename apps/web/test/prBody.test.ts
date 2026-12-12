import { describe, expect, it } from 'vitest';
import { prBody } from '../src/review/prBody';

describe('prBody', () => {
  it('summarises the task, verification, smells and the latest report', () => {
    const body = prBody(
      { id: 't', number: 3, projectId: 'p', title: 'Guard empty lists', body: 'total() crashes on []', snippetIds: [], paneId: 'x', status: 'approved', intent: 'Return 0 for []', summary: 'Added a guard', prUrl: null, createdBy: 'user', createdAt: 0, updatedAt: 0 },
      {
        paneId: 'x', branch: 'cic/a', baseRef: 'abc', state: 'verified', evidence: 'test: 3 passed', changes: [], lastRun: null, snapshots: [],
        smells: [{ rule: 'skipped_tests', message: 'Test skipped', file: 't.py', line: 4, snippetId: null }],
        reports: [{ id: 'r', projectId: 'p', taskId: 't', paneId: 'x', author: 'v', kind: 'verifier', verdict: 'pass', summary: 'Looks right', findings: [{ severity: 'minor', message: 'Name it better', snippetId: null, file: 'calc.py', line: 6 }], createdAt: 0 }],
      },
    );
    expect(body).toContain('## Guard empty lists');
    expect(body).toContain('**Intent:** Return 0 for []');
    expect(body).toContain('- Checks: **verified** (test: 3 passed)');
    expect(body).toContain('skipped tests: Test skipped (t.py:4)');
    expect(body).toContain('### Verifier: pass');
    expect(body).toContain('- [minor] Name it better (calc.py:6)');
  });
});
