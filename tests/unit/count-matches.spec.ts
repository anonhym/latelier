import { describe, it, expect, vi } from 'vitest';
import type { Db } from 'mongodb';
import { countMatches, usesMatchForbidden } from '../../electron/mongo/countMatches';
import { PROBE_TIMEOUT_MS } from '../../electron/mongo/timeouts';

function stubDb(socketTimeoutMS = 30_000) {
  const countDocuments = vi.fn().mockResolvedValue(3);
  const count = vi.fn().mockResolvedValue(7);
  const collection = vi.fn(() => ({ countDocuments, count }));
  return { db: { collection, client: { options: { socketTimeoutMS } } } as unknown as Db, collection, countDocuments, count };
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

  const bounds = { maxTimeMS: PROBE_TIMEOUT_MS, socketTimeoutMS: 30_000 };

  it('counts an ordinary filter with countDocuments, bounded and with every option', async () => {
    const s = stubDb();
    await expect(countMatches(s.db, 'things', { a: 1 }, options)).resolves.toBe(3);
    expect(s.collection).toHaveBeenCalledWith('things');
    expect(s.countDocuments.mock.calls).toStrictEqual([[{ a: 1 }, { ...options, ...bounds }]]);
    expect(s.count).not.toHaveBeenCalled();
  });

  it('counts a find-only filter with the count command, bounded and with every option', async () => {
    const s = stubDb();
    const filter = { $where: 'true' };
    await expect(countMatches(s.db, 'things', filter, options)).resolves.toBe(7);
    expect(s.collection).toHaveBeenCalledWith('things');
    expect(s.count.mock.calls).toStrictEqual([[filter, { ...options, ...bounds }]]);
    expect(s.countDocuments).not.toHaveBeenCalled();
  });

  it('outlasts a Connection whose socket timeout is shorter than the limit', async () => {
    const s = stubDb(1_000);
    await countMatches(s.db, 'things', {});
    expect(s.countDocuments.mock.calls[0]?.[1].socketTimeoutMS).toBeGreaterThan(PROBE_TIMEOUT_MS);
  });
});
