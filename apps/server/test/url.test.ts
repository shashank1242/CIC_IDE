import { describe, expect, it } from 'vitest';
import { parseRepoUrl, workspaceSegments } from '../src/repos/url.js';

describe('parseRepoUrl', () => {
  it('expands the GitHub shorthand', () => {
    expect(parseRepoUrl('torvalds/linux')).toEqual({
      cloneUrl: 'https://github.com/torvalds/linux.git', host: 'github.com',
      segments: ['torvalds', 'linux'], name: 'linux', branch: null,
    });
  });

  it('normalises https URLs, including web URLs with a branch', () => {
    expect(parseRepoUrl('https://github.com/acme/app.git').cloneUrl).toBe('https://github.com/acme/app.git');
    expect(parseRepoUrl('https://github.com/acme/app/').cloneUrl).toBe('https://github.com/acme/app.git');
    expect(parseRepoUrl('github.com/acme/app').cloneUrl).toBe('https://github.com/acme/app.git');
    const web = parseRepoUrl('https://github.com/acme/app/tree/dev/src/x?tab=1#L3');
    expect(web).toMatchObject({ cloneUrl: 'https://github.com/acme/app.git', branch: 'dev', name: 'app' });
    expect(parseRepoUrl('https://gitlab.com/group/sub/proj/-/tree/main')).toMatchObject({
      cloneUrl: 'https://gitlab.com/group/sub/proj.git', segments: ['group', 'sub', 'proj'], branch: 'main',
    });
    expect(parseRepoUrl('https://git.example.com:8443/team/svc').host).toBe('git.example.com_8443');
  });

  it('supports ssh and scp-style URLs', () => {
    expect(parseRepoUrl('git@github.com:acme/app.git')).toMatchObject({
      cloneUrl: 'git@github.com:acme/app.git', host: 'github.com', segments: ['acme', 'app'],
    });
    expect(parseRepoUrl('ssh://git@git.example.com:2222/team/svc.git')).toMatchObject({
      cloneUrl: 'ssh://git@git.example.com:2222/team/svc', host: 'git.example.com_2222',
    });
  });

  it('rejects dangerous or unsupported inputs', () => {
    const bad = [
      '', '   ', '-uhttps://x/y', '--upload-pack=touch /tmp/pwned', 'ext::sh -c touch% /tmp/pwned',
      'fd::17', 'file:///etc', 'C:\\code\\repo', 'C:/code/repo', '/home/me/repo', '../repo',
      'https://user:token@github.com/a/b', 'https://me@github.com/a/b', 'ftp://example.com/a/b',
      'https://github.com/', 'https://github.com/a/..', 'https://github.com/a/b c',
    ];
    for (const b of bad) expect(() => parseRepoUrl(b), b).toThrow();
  });
});

describe('workspaceSegments', () => {
  it('produces safe folder names', () => {
    expect(workspaceSegments(parseRepoUrl('acme/app'))).toEqual(['github.com', 'acme', 'app']);
    expect(workspaceSegments({ cloneUrl: '', host: 'h', segments: ['con', 'x.'], name: 'x.', branch: null })).toEqual([
      'h', 'con_', 'x',
    ]);
  });
});
