import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { DBRef, Long } from 'bson';
import { AggregationService } from '../../electron/mongo/AggregationService';
import { MongoPool } from '../../electron/mongo/MongoPool';
import { QueryService } from '../../electron/mongo/QueryService';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import type { RecentQueryService } from '../../electron/services/RecentQueryService';
import { serializeJsonl } from '../../src/pages/Workspace/exportFormat';
import { getSharedMongoUri, makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';

/**
 * MongoDB stores a date as a 64-bit count of milliseconds, and JavaScript's
 * dates end at ±8.64e15. The driver reads one past that as an Invalid Date,
 * which loses the stored number.
 */
describe("a stored date outside JavaScript's range", () => {
  const target = { connectionId: 'c1', dbName: 'far_dates', collection: 'items' };
  const FAR = '9223372036854775807';
  const BEFORE = '-8640000000000001';
  const far = (ms: string) => ({ $date: { $numberLong: ms } });
  const whole = {
    _id: { $numberInt: '1' },
    d: far(FAR),
    ok: far('0'),
    nested: { list: [far(BEFORE), { d: far(FAR) }] },
  };

  let pool: MongoPool;
  let query: QueryService;
  let aggregation: AggregationService;
  let dir: string;

  beforeAll(async () => {
    pool = new MongoPool({
      repo: makeReader([makeConnection('c1', uriToHostPort(getSharedMongoUri()))]),
      vault: { get: () => null } as unknown as SecretsVault,
    });
    const recent = { recordFind: async () => {}, recordAggregation: async () => {} } as unknown as RecentQueryService;
    query = new QueryService(pool, recent);
    aggregation = new AggregationService(pool, recent);
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latelier-far-dates-'));
    const coll = (await pool.readDb('c1', target.dbName)).collection<{ _id: number }>(target.collection);
    // The server does the arithmetic: the driver cannot send such a date.
    const date = (ms: string) => ({ $add: [new Date(0), Long.fromString(ms)] });
    await coll.deleteMany({});
    await coll.insertOne({ _id: 1 });
    await coll.updateOne({ _id: 1 }, [
      { $set: { d: date(FAR), ok: new Date(0), nested: { list: [date(BEFORE), { d: date(FAR) }] } } },
    ]);
  });

  afterAll(async () => {
    await pool?.disconnectAll();
    if (dir) await fs.rm(dir, { recursive: true, force: true });
  });

  it('is found with its stored number', async () => {
    const page = await query.find({ ...target, filter: '{}', limit: 10, skip: 0 });
    expect(JSON.parse(page.documentsJson)).toEqual([whole]);
    expect((await query.findOne({ ...target, filter: '{}' })).document).toEqual(whole);
  });

  it.each([false, true])('is exported with its stored number (relaxed: %s)', async (relaxed) => {
    const file = path.join(dir, `${String(relaxed)}.jsonl`);
    await query.exportToFile({ ...target, filter: '{}', format: 'jsonl', relaxed }, file);
    const text = await fs.readFile(file, 'utf8');
    const { d, nested } = whole;
    expect(JSON.parse(text)).toEqual(relaxed ? { _id: 1, d, ok: { $date: '1970-01-01T00:00:00Z' }, nested } : whole);
    // The export of the page on screen writes the same text.
    expect(serializeJsonl([whole], relaxed)).toBe(text);
  });

  it('comes out of a pipeline with its stored number, samples included', async () => {
    const stages = [{ id: 1, op: '$match', body: '{}', enabled: true }] as never;
    const run = await aggregation.run({ ...target, stages });
    expect(JSON.parse(run.rowsJson)).toEqual([whole]);
    expect(run.stageSamples[1]).toEqual([whole]);
    const preview = await aggregation.previewUpToStage({ ...target, stages });
    expect(preview.sample).toEqual([whole]);
  });

  it('leaves a DBRef as the driver reads it', async () => {
    const coll = (await pool.readDb('c1', target.dbName)).collection('refs');
    await coll.deleteMany({});
    await coll.insertOne({ _id: 1 as never, ref: new DBRef('items', 1 as never) });
    const { document } = await query.findOne({ ...target, collection: 'refs', filter: '{}' });
    expect(document).toMatchObject({ ref: { $ref: 'items', $id: { $numberInt: '1' } } });
  });
});
