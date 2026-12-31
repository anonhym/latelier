import { describe, it, expect, vi } from 'vitest';
import { ReadConcern, ReadPreference, type Db } from 'mongodb';
import { countMatches, usesMatchForbidden } from '../../electron/mongo/countMatches';
import { PROBE_TIMEOUT_MS } from '../../electron/mongo/timeouts';

function stubDb(inherited: { readPreference?: ReadPreference; readConcern?: ReadConcern } = {}) {
  const countDocuments = vi.fn().mockResolvedValue(3);
  const collection = vi.fn(() => ({ countDocuments, ...inherited }));
  const command = vi.fn().mockResolvedValue({ n: 7, ok: 1 });
  return { db: { collection, command } as unknown as Db, collection, countDocuments, command };
}

describe('usesMatchForbidden', () => {
  it.each([
    ['$where at the top', { $where: 'true' }],
    ['$near under a field', { loc: { $near: [0, 0] } }],
    ['$nearSphere under a field', { loc: { $nearSphere: [0, 0] } }],
    ['one after an ordinary field', { a: 1, $where: 'true' }],
    ['one inside nested arrays', { $or: [{ a: 1 }, { $and: [{ b: 2 }, { $where: 'true' }] }] }],
  ])('finds %s', (_label, filter) => {
    expect(usesMatchForbidden(filter)).toBe(true);
  });

  it.each([
    ['an empty filter', {}],
    ['null and scalar values', { a: null, b: 1, c: 'x', d: undefined }],
    ['the operator name as a value', { a: '$where', b: ['$near'] }],
    ['a field named like one without the $', { where: 1, near: 2 }],
    ['$geoWithin, which $match takes', { loc: { $geoWithin: { $centerSphere: [[0, 0], 1] } } }],
  ])('passes %s', (_label, filter) => {
    expect(usesMatchForbidden(filter)).toBe(false);
  });
});

describe('countMatches', () => {
  const options = { collation: { locale: 'en' }, hint: 'a_1', readPreference: 'secondary' as const };

  it('counts an ordinary filter with countDocuments, bounded and with every option', async () => {
    const s = stubDb();
    await expect(countMatches(s.db, 'things', { a: 1 }, options)).resolves.toBe(3);
    expect(s.collection).toHaveBeenCalledWith('things');
    expect(s.countDocuments).toHaveBeenCalledWith({ a: 1 }, { ...options, maxTimeMS: PROBE_TIMEOUT_MS });
    expect(s.command).not.toHaveBeenCalled();
  });

  it('counts a find-only filter with the count command, bounded and with every option', async () => {
    const s = stubDb();
    const filter = { $where: 'true' };
    await expect(countMatches(s.db, 'things', filter, options)).resolves.toBe(7);
    expect(s.command.mock.calls).toStrictEqual([
      [
        { count: 'things', query: filter, maxTimeMS: PROBE_TIMEOUT_MS, collation: { locale: 'en' }, hint: 'a_1' },
        { readPreference: 'secondary' },
      ],
    ]);
    expect(s.countDocuments).not.toHaveBeenCalled();
  });

  it("reads with the Connection's read preference and read concern when the query sets none", async () => {
    const readPreference = ReadPreference.secondaryPreferred;
    const readConcern = new ReadConcern('majority');
    const s = stubDb({ readPreference, readConcern });
    const filter = { $where: 'true' };
    await countMatches(s.db, 'things', filter);
    expect(s.collection).toHaveBeenCalledWith('things');
    expect(s.command.mock.calls).toStrictEqual([
      [{ count: 'things', query: filter, maxTimeMS: PROBE_TIMEOUT_MS, readConcern }, { readPreference }],
    ]);
  });

  it("lets the query's own read preference win over the Connection's", async () => {
    const s = stubDb({ readPreference: ReadPreference.secondary });
    await countMatches(s.db, 'things', { $where: 'true' }, { readPreference: 'nearest' });
    expect(s.command.mock.calls[0]?.[1]).toStrictEqual({ readPreference: 'nearest' });
  });

  it('leaves unset options out of the command rather than sending them undefined', async () => {
    const s = stubDb();
    const filter = { $where: 'true' };
    await countMatches(s.db, 'things', filter);
    expect(s.command.mock.calls).toStrictEqual([
      [{ count: 'things', query: filter, maxTimeMS: PROBE_TIMEOUT_MS }, undefined],
    ]);
  });
});
