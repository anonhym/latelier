import { describe, it, expect } from 'vitest';
import { COLL_STATS_PIPELINE, foldCollStats } from '../../electron/agent/collectionStats';

const reply = (storageStats: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  ns: 'db.coll',
  host: 'db1.internal:27017',
  localTime: new Date(0),
  ...extra,
  storageStats,
});

describe('COLL_STATS_PIPELINE', () => {
  it('is the one fixed stage, frozen so nothing can add to it', () => {
    expect(COLL_STATS_PIPELINE).toEqual([{ $collStats: { storageStats: {} } }]);
    expect(Object.isFrozen(COLL_STATS_PIPELINE)).toBe(true);
    expect(Object.isFrozen(COLL_STATS_PIPELINE[0])).toBe(true);
    expect(Object.isFrozen((COLL_STATS_PIPELINE[0] as { $collStats: object }).$collStats)).toBe(true);
  });
});

describe('foldCollStats', () => {
  it('keeps the seven documented figures and rounds the average', () => {
    const out = foldCollStats([
      reply({ count: 3, size: 100, storageSize: 4096, nindexes: 2, totalIndexSize: 8192, indexSizes: { _id_: 4096, n_1: 4096 } }),
    ]);
    expect(out).toEqual({
      count: 3,
      size: 100,
      avgObjSize: 33,
      storageSize: 4096,
      nindexes: 2,
      totalIndexSize: 8192,
      indexSizes: { _id_: 4096, n_1: 4096 },
    });
  });

  it('lists the figures in the documented order, the index sizes last', () => {
    const out = foldCollStats([reply({ indexSizes: { _id_: 1 }, totalIndexSize: 1, nindexes: 1, storageSize: 1, size: 1, count: 1 })]);
    expect(Object.keys(out)).toEqual(['count', 'size', 'avgObjSize', 'storageSize', 'nindexes', 'totalIndexSize', 'indexSizes']);
  });

  it('reads nothing else of a reply', () => {
    const out = foldCollStats([
      reply(
        { count: 1, size: 1, wiredTiger: { creationTime: 'x' }, indexDetails: { _id_: {} }, capped: false, freeStorageSize: 5, scaleFactor: 1, indexBuilds: [] },
        { wiredTiger: 'secret' },
      ),
    ]);
    expect(Object.keys(out).sort((a, b) => a.localeCompare(b))).toEqual(['avgObjSize', 'count', 'indexSizes', 'size']);
    expect(JSON.stringify(out)).not.toMatch(/internal|secret|creationTime|db\.coll/);
  });

  it('adds counts and sizes over shards, takes the largest index count, and merges index sizes by name', () => {
    const out = foldCollStats([
      reply({ count: 10, size: 100, storageSize: 1000, nindexes: 2, totalIndexSize: 300, indexSizes: { _id_: 100, n_1: 200 } }),
      reply({ count: 30, size: 500, storageSize: 3000, nindexes: 3, totalIndexSize: 700, indexSizes: { _id_: 300, n_1: 150, extra: 250 } }),
    ]);
    expect(out).toEqual({
      count: 40,
      size: 600,
      avgObjSize: 15,
      storageSize: 4000,
      nindexes: 3,
      totalIndexSize: 1000,
      indexSizes: { _id_: 400, extra: 250, n_1: 350 },
    });
  });

  it('computes the average from the totals, not from the shards', () => {
    const out = foldCollStats([reply({ count: 1, size: 1000 }), reply({ count: 9, size: 0 })]);
    expect(out.avgObjSize).toBe(100);
  });

  it('rounds the average to a whole number', () => {
    expect(foldCollStats([reply({ count: 3, size: 10 })]).avgObjSize).toBe(3);
    expect(foldCollStats([reply({ count: 3, size: 11 })]).avgObjSize).toBe(4);
  });

  it('gives an empty collection an average of 0, not NaN', () => {
    const out = foldCollStats([reply({ count: 0, size: 0, storageSize: 4096, nindexes: 1, totalIndexSize: 4096, indexSizes: { _id_: 4096 } })]);
    expect(out).toMatchObject({ count: 0, size: 0, avgObjSize: 0 });
  });

  it('leaves out a figure no reply carried, rather than saying 0 (a time-series collection has no count)', () => {
    const out = foldCollStats([reply({ storageSize: 4096, nindexes: 1, totalIndexSize: 4096, indexSizes: { _id_: 4096 } })]);
    expect(out).toEqual({ storageSize: 4096, nindexes: 1, totalIndexSize: 4096, indexSizes: { _id_: 4096 } });
    expect(out).not.toHaveProperty('count');
    expect(out).not.toHaveProperty('avgObjSize');
  });

  it('leaves the average out when there is a count but no size, or a size but no count', () => {
    expect(Object.keys(foldCollStats([reply({ count: 4 })]))).toEqual(['count', 'indexSizes']);
    expect(Object.keys(foldCollStats([reply({ size: 400 })]))).toEqual(['size', 'indexSizes']);
  });

  it('carries no key at all for a figure that is absent, not even an undefined one', () => {
    expect(Object.keys(foldCollStats([reply({ storageSize: 1 })]))).toEqual(['storageSize', 'indexSizes']);
    expect(Object.keys(foldCollStats([reply({ nindexes: 1 })]))).toEqual(['nindexes', 'indexSizes']);
    expect(Object.keys(foldCollStats([reply({ totalIndexSize: 1 })]))).toEqual(['totalIndexSize', 'indexSizes']);
  });

  it('reads an index map that is null as no indexes', () => {
    expect(foldCollStats([reply({ count: 1, indexSizes: null })])).toMatchObject({ count: 1, indexSizes: {} });
  });

  it('is empty, with an empty index map, for no reply or a reply with no storage stats', () => {
    expect(foldCollStats([])).toEqual({ indexSizes: {} });
    expect(foldCollStats([{ ns: 'x' }, null, 'text', { storageStats: null }, { storageStats: 'x' }])).toEqual({ indexSizes: {} });
  });

  it('ignores a figure that is not a finite number', () => {
    const out = foldCollStats([reply({ count: '5', size: Number.NaN, storageSize: Infinity, nindexes: null, totalIndexSize: 2, indexSizes: { a: '1', b: Number.NaN, c: 7 } })]);
    expect(out).toEqual({ totalIndexSize: 2, indexSizes: { c: 7 } });
  });

  it('keeps a zero index count and a zero size, which are figures', () => {
    expect(foldCollStats([reply({ nindexes: 0, storageSize: 0 })])).toMatchObject({ nindexes: 0, storageSize: 0 });
  });

  it('keeps an index named __proto__ as a key, and does not touch the prototype', () => {
    const out = foldCollStats([reply({ indexSizes: JSON.parse('{"__proto__": 5, "a": 1}') as Record<string, unknown> })]);
    expect(Object.getPrototypeOf(out.indexSizes)).toBeNull();
    expect(Object.keys(out.indexSizes)).toEqual(['__proto__', 'a']);
    expect(JSON.stringify(out)).toBe('{"indexSizes":{"__proto__":5,"a":1}}');
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('cuts an index name to 256 characters and adds the sizes of names that then collide', () => {
    const base = 'i'.repeat(256);
    const out = foldCollStats([reply({ indexSizes: { [`${base}A`]: 3, [`${base}B`]: 4 } })]);
    expect(out.indexSizes).toEqual({ [base]: 7 });
  });

  it('lists the indexes sorted by name', () => {
    const out = foldCollStats([reply({ indexSizes: { z_1: 1, _id_: 2, a_1: 3 } })]);
    expect(Object.keys(out.indexSizes)).toEqual(['_id_', 'a_1', 'z_1']);
  });
});
