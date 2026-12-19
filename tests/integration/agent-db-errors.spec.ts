import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { MongoClient } from 'mongodb';
import type { MongoMemoryServer } from 'mongodb-memory-server';
import { createReadFixture, type ReadFixture } from '../helpers/agentFixture';
import { textOf } from '../helpers/agentSocket';
import { startMongoMemoryServer } from '../helpers/startMongoMemoryServer';

/**
 * What an Agent reads when the server itself refuses or runs out of time. A
 * failpoint and a server-wide memory limit change the whole server, so this
 * file runs its own, never the one the other files share.
 */
describe('Agent read tools: errors that come from the server', () => {
  let server: MongoMemoryServer;
  let admin: MongoClient;
  let f: ReadFixture;

  beforeAll(async () => {
    server = await startMongoMemoryServer({
      instance: {
        args: ['--setParameter', 'enableTestCommands=1', '--setParameter', 'internalQueryMaxBlockingSortMemoryUsageBytes=1024'],
      },
    });
    admin = new MongoClient(server.getUri());
    await admin.connect();
    f = await createReadFixture({ mongoUri: server.getUri() });
    await f.db.collection('orders').insertMany(Array.from({ length: 40 }, (_, i) => ({ _id: i + 1, n: 40 - i, blob: 'x'.repeat(200) })) as never);
  }, 120_000);

  afterAll(async () => {
    await f?.cleanup();
    await admin?.close();
    await server?.stop();
  });

  const failpoint = (data: Record<string, unknown>) =>
    admin.db('admin').command({ configureFailPoint: 'failCommand', mode: { times: 1 }, data });

  it('names a sort that would need the disk, with its code and what to do', async () => {
    const r = await f.call('find', { ...f.on('orders'), sort: { n: 1 }, limit: 200 });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(
      'DB_ERROR: The database rejected the operation. (server code 292 QueryExceededMemoryLimitNoDiskUseAllowed) Hint: Agent reads cannot spill to disk (allowDiskUse is off). Sort on an indexed field, or $match and $limit before $sort or $group.',
    );
    expect(f.rows().at(-1)).toMatchObject({ tool: 'find', outcome: 'DB_ERROR' });
  });

  it('names the same failure in an aggregate', async () => {
    const r = await f.call('aggregate', { ...f.on('orders'), pipeline: [{ $sort: { n: 1 } }] });
    expect(textOf(r)).toMatch(/^DB_ERROR: The database rejected the operation\. \(server code 292 QueryExceededMemoryLimitNoDiskUseAllowed\) Hint: Agent reads cannot spill to disk/);
  });

  it('names a misspelt operator the Agent sent, and nothing else from the server’s reply', async () => {
    const r = await f.call('find', { ...f.on('orders'), filter: { n: { $gte2: 3 } } });
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(
      "DB_ERROR: The database rejected the operation. (server code 2 BadValue) Unknown operator $gte2. Hint: The server rejected the query's syntax: check operator names and value types.",
    );
    expect(f.rows().at(-1)).toMatchObject({ tool: 'find', outcome: 'DB_ERROR' });
  });

  it('has the stage guard name a misspelt stage before the server is asked', async () => {
    const r = await f.call('aggregate', { ...f.on('orders'), pipeline: [{ $macth: { n: 1 } }] });
    expect(textOf(r)).toMatch(/^STAGE_NOT_ALLOWED: The pipeline stage \$macth is not allowed\./);
  });

  it('names a misspelt expression operator inside a pipeline stage', async () => {
    const stage = await f.call('aggregate', { ...f.on('orders'), pipeline: [{ $project: { m: { $multply: ['$n', 2] } } }] });
    expect(textOf(stage)).toMatch(/^DB_ERROR: The database rejected the operation\. \(server code 31325 \w+\) Unknown operator \$multply\.$/);
    const expr = await f.call('find', { ...f.on('orders'), filter: { $expr: { $multply: [1, 2] } } });
    expect(textOf(expr)).toMatch(/\(server code 168 InvalidPipelineOperator\) Unknown operator \$multply\. Hint: /);
  });

  it('names a misspelt accumulator, a top-level operator and a projection operator', async () => {
    const group = await f.call('aggregate', { ...f.on('orders'), pipeline: [{ $group: { _id: null, x: { $sumz: '$n' } } }] });
    expect(textOf(group)).toMatch(/\(server code 15952 \w+\) Unknown operator \$sumz\.$/);
    const top = await f.call('count', { ...f.on('orders'), filter: { $nor2: [] } });
    expect(textOf(top)).toMatch(/\(server code 2 BadValue\) Unknown operator \$nor2\. Hint: /);
    const proj = await f.call('find', { ...f.on('orders'), projection: { n: { $foo: 1 } } });
    expect(textOf(proj)).toMatch(/\(server code 31325 \w+\) Unknown operator \$foo\.$/);
  });

  it('names the operator the server rejects, and never a `$` string the Agent sent only as a value', async () => {
    // The server names $multply; `$macth` is only a string the Agent sent, and is never taken from the reply or the input.
    const r = await f.call('aggregate', { ...f.on('orders'), pipeline: [{ $project: { m: { $multply: ['$n', 2] }, p: '$macth' } }] });
    expect(textOf(r)).toContain('Unknown operator $multply.');
    expect(textOf(r)).not.toContain('$macth');
  });

  it('does not let the Agent see the server’s own message', async () => {
    const r = await f.call('find', { ...f.on('orders'), sort: { n: 1 }, limit: 200 });
    expect(textOf(r)).not.toMatch(/Sort exceeded|memory limit of|bytes/);
  });

  it('stores the server code, its name and the exact text the Agent got, and lists them for the app', async () => {
    const r = await f.call('find', { ...f.on('orders'), sort: { n: 1 }, limit: 200 });
    const [row] = f.h.svc.listCalls({ outcome: 'failed', tool: 'find', limit: 1 });
    expect(row).toMatchObject({
      outcome: 'DB_ERROR',
      serverCode: 292,
      codeName: 'QueryExceededMemoryLimitNoDiskUseAllowed',
      errorMessage: textOf(r),
    });
    expect(f.h.calls.at(-1)).toMatchObject({ outcome: 'DB_ERROR', serverCode: 292, codeName: 'QueryExceededMemoryLimitNoDiskUseAllowed' });
    expect(f.h.calls.at(-1)).not.toHaveProperty('errorMessage');
  });

  it('keeps a valid empty answer when the check for a missing collection fails', async () => {
    // The probe is a listCollections; the find itself must be untouched.
    await failpoint({ failCommands: ['listCollections'], errorCode: 50 });
    const r = await f.call('find', f.on('no_such_collection'));
    expect(r.isError).toBeUndefined();
    expect(textOf(r)).toMatch(/^Returned 0 items\. truncated: false\./);
    expect(textOf(r)).not.toContain('No collection named this exists');
    expect(f.rows().at(-1)).toMatchObject({ tool: 'find', outcome: 'ok' });
    // The failpoint fired once: the next empty answer has its note again.
    const again = await f.call('find', f.on('no_such_collection'));
    expect(textOf(again)).toContain('No collection named this exists');
  });

  it('says a timeout is a timeout, and what narrows it', async () => {
    await failpoint({ failCommands: ['find'], errorCode: 50 });
    const r = await f.call('find', f.on('orders'));
    expect(r.isError).toBe(true);
    expect(textOf(r)).toBe(
      'TIMEOUT: Stopped after 10 s (maxTimeMS). Narrow the filter, add a limit, or call explain_find or explain_aggregate to check for a COLLSCAN; list_indexes shows the indexes a query can use.',
    );
    expect(f.rows().at(-1)).toMatchObject({ tool: 'find', outcome: 'TIMEOUT' });
  });
});
