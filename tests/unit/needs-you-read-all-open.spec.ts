import { describe, it, expect } from 'vitest';
import { readAllOpen } from '../../electron/services/NeedsYouNotifier';

type Item = { id: string; createdAt: string };

describe('readAllOpen', () => {
  const items: Item[] = Array.from({ length: 450 }, (_, i) => ({ id: `id-${String(449 - i).padStart(3, '0')}`, createdAt: `2026-01-01T00:00:${String(Math.floor((449 - i) / 10)).padStart(2, '0')}Z` }));

  it('reads past the page size until an empty page', () => {
    const calls: unknown[] = [];
    const page = (q: { limit: number; before?: { createdAt: string; id: string } }): Item[] => {
      calls.push(q.before);
      const from = q.before ? items.findIndex((x) => x.id === q.before!.id) + 1 : 0;
      return items.slice(from, from + q.limit);
    };
    expect(readAllOpen(page)).toHaveLength(450);
    expect(calls).toHaveLength(4);
  });

  it('returns nothing for an empty first page', () => {
    expect(readAllOpen(() => [])).toEqual([]);
  });
});
