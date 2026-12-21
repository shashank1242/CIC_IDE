import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';

describe('where CIC keeps its data', () => {
  const home = path.join(os.tmpdir(), 'cic-config-home');
  const defaults = loadConfig({});

  it('defaults to ~/.cic', () => {
    expect(defaults.cicHome).toBe(path.join(os.homedir(), '.cic'));
    expect(defaults.workspaceRoot).toBe(path.join(os.homedir(), '.cic', 'workspaces'));
  });

  it.each(['', '   ', '\t'])('treats a blank CIC_HOME (%j) as not set', (blank) => {
    expect(loadConfig({ CIC_HOME: blank })).toEqual(defaults);
  });

  it.each(['', '   ', '\t'])('treats a blank CIC_WORKSPACES (%j) as not set', (blank) => {
    expect(loadConfig({ CIC_WORKSPACES: blank })).toEqual(defaults);
    expect(loadConfig({ CIC_HOME: home, CIC_WORKSPACES: blank }).workspaceRoot).toBe(path.join(home, 'workspaces'));
  });

  it.each(['', '   ', '\t'])('treats a blank CIC_WEB_DIST (%j) as not set', (blank) => {
    expect(loadConfig({ CIC_WEB_DIST: blank }).webDist).toBeNull();
  });

  it('uses real paths as given', () => {
    const workspaces = path.join(os.tmpdir(), 'my repos');
    const c = loadConfig({ CIC_HOME: home, CIC_WORKSPACES: workspaces });
    expect(c.cicHome).toBe(home);
    expect(c.workspaceRoot).toBe(workspaces);
    expect(loadConfig({ CIC_HOME: 'rel' }).cicHome).toBe(path.resolve('rel'));
    expect(loadConfig({ CIC_WEB_DIST: 'rel' }).webDist).toBe(path.resolve('rel'));
  });
});
