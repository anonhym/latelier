import { describe, expect, it } from 'vitest';
import { switcherSections } from '../../src/features/connections/switcherSections';
import type { ConnectionSummary } from '../../shared/types';

const conn = (id: string, over: Partial<ConnectionSummary> = {}): ConnectionSummary => ({
  id,
  name: id,
  color: '#1A6835',
  host: 'localhost',
  port: 27017,
  connectionType: 'standard',
  readOnly: false,
  status: 'unknown',
  ...over,
});

const used = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`;
const none = new Set<string>();
const shape = (sections: ReturnType<typeof switcherSections>) =>
  sections.map((s) => [s.id, s.label, s.connections.map((c) => c.id)]);

describe('switcherSections', () => {
  it('lists Pinned and Recent, then every Connection again in All', () => {
    const all = [conn('delta'), conn('alpha', { lastUsedAt: used(2) }), conn('charlie'), conn('bravo', { lastUsedAt: used(3) })];
    expect(shape(switcherSections(all, new Set(['delta', 'charlie']), ''))).toEqual([
      ['pinned', 'Pinned', ['charlie', 'delta']],
      ['recent', 'Recent', ['bravo', 'alpha']],
      ['all', 'All, A to Z', ['alpha', 'bravo', 'charlie', 'delta']],
    ]);
  });

  it('leaves an empty section out', () => {
    expect(shape(switcherSections([conn('a')], none, ''))).toEqual([['all', 'All, A to Z', ['a']]]);
    expect(switcherSections([], none, '')).toEqual([]);
  });

  it('caps Recent at five after leaving out the pinned ones, newest first', () => {
    const all = [1, 2, 3, 4, 5, 6, 7].map((d) => conn(`c${d}`, { lastUsedAt: used(d) }));
    const recent = switcherSections(all, new Set(['c7']), '').find((s) => s.id === 'recent');
    expect(recent?.connections.map((c) => c.id)).toEqual(['c6', 'c5', 'c4', 'c3', 'c2']);
  });

  it('sorts by name, then host, then id, whatever order they arrive in', () => {
    const all = [
      conn('4', { name: 'Same', host: 'b' }),
      conn('3', { name: 'Same', host: 'a' }),
      conn('2', { name: 'Master1', host: 'z' }),
      conn('1', { name: 'master1', host: 'a' }),
      conn('6', { name: 'Same', host: 'a' }),
    ];
    const order = (list: ConnectionSummary[]) => switcherSections(list, none, '')[0].connections.map((c) => c.id);
    const cased = 'master1'.localeCompare('Master1') < 0 ? ['1', '2'] : ['2', '1'];
    expect(order(all)).toEqual([...cased, '3', '6', '4']);
    expect(order([...all].reverse())).toEqual([...cased, '3', '6', '4']);
  });

  it('returns one flat, unlabelled run of matches while searching, each Connection once', () => {
    const all = [
      conn('prod-b', { lastUsedAt: used(1) }),
      conn('other', { host: 'prod.example.com' }),
      conn('prod-a'),
      conn('staging'),
    ];
    expect(shape(switcherSections(all, new Set(['prod-a', 'prod-b']), ' PROD '))).toEqual([
      ['matches', null, ['other', 'prod-a', 'prod-b']],
    ]);
    expect(switcherSections(all, none, 'nothing')).toEqual([]);
  });

  it('treats a search of only spaces as empty, and leaves the caller’s array alone', () => {
    const all = [conn('b'), conn('a')];
    expect(switcherSections(all, none, '  ').map((s) => s.id)).toEqual(['all']);
    expect(all.map((c) => c.id)).toEqual(['b', 'a']);
  });
});
