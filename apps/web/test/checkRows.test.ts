import { describe, expect, it } from 'vitest';
import { incompleteCheck } from '../src/review/checkRows';

describe('incompleteCheck', () => {
  const test = { name: 'test', command: 'npm test' };

  it('says which check lacks a command or a name', () => {
    expect(incompleteCheck([test, { name: 'lint', command: '  ' }])).toBe('Not saved: check 2 (lint) has no command.');
    expect(incompleteCheck([test, { name: ' ', command: 'npm run lint' }])).toBe('Not saved: check 2 (npm run lint) has no name.');
  });

  it('accepts complete checks and ignores empty rows', () => {
    expect(incompleteCheck([])).toBeNull();
    expect(incompleteCheck([{ name: '', command: '' }, test, { name: ' ', command: '\t' }])).toBeNull();
  });
});
