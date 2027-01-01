import { describe, it, expect } from 'vitest';
import { rankByPicks } from '../../src/features/fieldSuggestions/operatorGroups';
import { fieldOperatorSource } from '../../src/features/fieldSuggestions/sources';
import type { OperatorSuggestion } from '../../src/features/fieldSuggestions/types';

const CATALOG = fieldOperatorSource({
  connectionId: 'c',
  dbName: 'd',
  collection: 'x',
}) as OperatorSuggestion[];
const names = (items: OperatorSuggestion[]) => items.map((s) => s.name);
const classOf = new Map(CATALOG.map((s) => [s.name, s.class]));

describe('rankByPicks', () => {
  it('leaves the catalog order alone when nothing was picked', () => {
    expect(names(rankByPicks(CATALOG, {}))).toEqual(names(CATALOG));
  });

  it('moves a picked operator to the head of its class without moving the classes', () => {
    const ranked = rankByPicks(CATALOG, { $in: 2, $lt: 5 });
    expect(names(ranked).slice(0, 2)).toEqual(['$lt', '$in']);
    expect(ranked.map((s) => s.class)).toEqual(CATALOG.map((s) => s.class));
  });

  it('does not lift an operator out of its class, however often it was picked', () => {
    const ranked = names(rankByPicks(CATALOG, { $size: 99 }));
    const first = ranked.findIndex((n) => classOf.get(n) === classOf.get('$size'));
    expect(ranked[first]).toBe('$size');
    expect(first).toBeGreaterThan(0);
  });
});
