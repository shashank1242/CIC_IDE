import { describe, expect, it } from 'vitest';
import { Adjacency } from '../src/universe/adjacency';

const ids = ['a', 'b', 'c', 'd', 'e', 'lonely'];
const adj = new Adjacency(ids, [
  ['a', 'b', 'calls', 1],
  ['b', 'c', 'calls', 2],
  ['d', 'c', 'references', 1],
  ['c', 'e', 'calls', 1],
  ['a', 'a', 'calls', 1], // self loop ignored
  ['a', 'zzz', 'calls', 1], // unknown node ignored
]);

describe('Adjacency', () => {
  it('indexes links in both directions', () => {
    expect(adj.linkCount).toBe(4);
    expect(adj.neighbors('c').sort()).toEqual(['b', 'd', 'e']);
    expect(adj.neighbors('lonely')).toEqual([]);
    expect(adj.neighbors('missing')).toEqual([]);
    expect(adj.incident('b').map((l) => `${l.from}>${l.to}`).sort()).toEqual(['a>b', 'b>c']);
    expect(adj.incident('c', 2)).toHaveLength(2);
    expect(adj.between('c', 'd')).toEqual({ from: 'd', to: 'c', kind: 'references', weight: 1 });
    expect(adj.between('a', 'e')).toBeNull();
  });

  it('finds shortest undirected paths and neighbourhoods', () => {
    expect(adj.shortestPath('a', 'e')).toEqual(['a', 'b', 'c', 'e']);
    expect(adj.shortestPath('d', 'a')).toEqual(['d', 'c', 'b', 'a']);
    expect(adj.shortestPath('a', 'lonely')).toBeNull();
    expect(adj.shortestPath('a', 'a')).toEqual(['a']);
    expect([...adj.neighbourhood('c', 1)].sort()).toEqual(['b', 'c', 'd', 'e']);
    expect([...adj.neighbourhood('a', 2)].sort()).toEqual(['a', 'b', 'c']);
  });
});
