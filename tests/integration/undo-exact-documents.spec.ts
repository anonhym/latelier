import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BSONRegExp, Binary, Double, Int32, Long, Timestamp } from 'bson';
import { MongoClient, type Document } from 'mongodb';
import { AuditRepo } from '../../electron/db/repositories/AuditRepo';
import { DocumentService } from '../../electron/mongo/DocumentService';
import { ImportService } from '../../electron/mongo/ImportService';
import { MongoPool } from '../../electron/mongo/MongoPool';
import type { SecretsVault } from '../../electron/secrets/SecretsVault';
import { AuditService } from '../../electron/services/AuditService';
import { UndoStore } from '../../electron/services/UndoStore';
import { IPC_CHANNELS } from '../../shared/ipc';
import { createTempCipher, createTempDb, type TempDb } from '../helpers/db';
import { getSharedMongoUri, makeConnection, makeReader, uriToHostPort } from '../helpers/mongo';

/**
 * Undo puts back the document that was there, byte for byte, whatever its
 * fields are called: a plain object spelled like an Extended JSON value stays
 * a plain object (#1099), a `$`-prefixed field can be written back (#1100),
 * and a document nobody touched is recognised as such (#1101).
 */
describe('Undo of documents that text and JS objects cannot hold', () => {
  let client: MongoClient;
  let tmp: TempDb;
  let pool: MongoPool;
  let docs: DocumentService;
  let audit: AuditService;
  let dbName: string;
  let dir: string;

  const ns = () => ({ connectionId: 'c1', dbName, collection: 'c' });
  const coll = () => client.db(dbName).collection('c');
  const bytes = async (): Promise<string[]> =>
    ((await coll().find({}, { raw: true, sort: { _id: 1 } }).toArray()) as unknown as Buffer[]).map((b) => b.toString('hex'));

  /** Records `result` as the router does, then undoes it. */
  const undo = async (channel: string, input: object, result: object) => {
    const entryId = audit.record(channel, { path: 'd.jsonl', ...input }, { ok: true, data: result }, Date.now(), 1);
    expect(entryId, 'the Operation is offered Undo').not.toBeNull();
    return audit.undo({ entryId: entryId! });
  };

  beforeAll(async () => {
    client = await MongoClient.connect(getSharedMongoUri());
  });

  afterAll(async () => {
    await client.close();
  });

  beforeEach(async () => {
    tmp = createTempDb();
    const now = new Date().toISOString();
    tmp.db
      .prepare(
        `INSERT INTO connections (id, name, connection_type, host, port, auth_mech, created_at, updated_at)
         VALUES ('c1', 'c1', 'standard', 'localhost', 27017, 'none', ?, ?)`,
      )
      .run(now, now);
    pool = new MongoPool({
      repo: makeReader([makeConnection('c1', uriToHostPort(getSharedMongoUri()))]),
      vault: {} as SecretsVault,
    });
    docs = new DocumentService(pool);
    audit = new AuditService(new AuditRepo(tmp.db, createTempCipher()), pool, new UndoStore());
    dbName = `exact_${randomUUID().slice(0, 8)}`;
    await client.db(dbName).createCollection('c');
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latelier-exact-'));
  });

  afterEach(async () => {
    await client.db(dbName).dropDatabase();
    docs.dispose();
    await pool.disconnectAll();
    await fs.rm(dir, { recursive: true, force: true });
    tmp.cleanup();
  });

  const SHAPES: [string, Document][] = [
    ['an ordinary document', { a: new Double(1), b: [new Int32(1), Long.fromNumber(2)], c: null }],
    ['an object spelled like a Long', { v: { $numberLong: '7' } }],
    ['an object spelled like an ObjectId', { v: { $oid: '0123456789abcdef01234567' } }],
    ['an object spelled like undefined', { v: { $undefined: true } }],
    ['an object spelled like code', { v: [{ $code: 'x' }] }],
    ['an object with $id before $ref', { v: { $id: new Int32(1), $ref: 'c' } }],
    ['top-level $ref and $id', { $ref: 'c', $id: new Int32(1) }],
    ['a field named _bsontype', { v: new Map([['_bsontype', 'Long']]) }],
    ['integer-like field names', { 2025: 'b', 2024: 'a' }],
    ['integer-like names in no JS order', { v: new Map<string, unknown>([['b', new Int32(1)], ['2', new Int32(2)], ['1', new Int32(3)]]) }],
    ['a $-prefixed top-level field', { $lead: 'x' }],
    ['a regex JS cannot compile', { v: new BSONRegExp('(', 'x') }],
    ['a UUID of the wrong length', { v: new Binary(Buffer.from('abc'), 4) }],
  ];

  describe.each(SHAPES)('%s', (_name, shape) => {
    beforeEach(async () => {
      await coll().insertMany([1, 2].map((n) => ({ _id: new Int32(n), ...shape }) as Document), { ignoreUndefined: false });
    });

    it('comes back exactly after deleteOne', async () => {
      const before = await bytes();
      const input = { ...ns(), filterJson: '{"_id":1}' };
      expect(await undo(IPC_CHANNELS.docDeleteOne, input, await docs.deleteOne(input))).toEqual({ restored: 1, skipped: 0 });
      expect(await bytes()).toEqual(before);
    });

    it('comes back exactly after deleteMany', async () => {
      const before = await bytes();
      const input = { ...ns(), filterJson: '{}' };
      const { confirmToken } = await docs.confirmDeleteMany(input);
      const result = await docs.deleteMany({ ...input, confirmToken });
      expect(await undo(IPC_CHANNELS.docDeleteMany, input, result)).toEqual({ restored: 2, skipped: 0 });
      expect(await bytes()).toEqual(before);
    });

    it('comes back exactly after updateOne', async () => {
      const before = await bytes();
      const input = { ...ns(), filterJson: '{"_id":1}', updateJson: '{"$set":{"z":1}}' };
      const result = await docs.updateOne(input);
      expect(result).toEqual({ matchedCount: 1, modifiedCount: 1 });
      expect(await undo(IPC_CHANNELS.docUpdateOne, input, result)).toEqual({ restored: 1, skipped: 0 });
      expect(await bytes()).toEqual(before);
    });

    it('comes back exactly after updateMany', async () => {
      const before = await bytes();
      const input = { ...ns(), filterJson: '{}', updateJson: '{"$set":{"z":1}}' };
      const { confirmToken } = await docs.confirmUpdateMany(input);
      const result = await docs.updateMany({ ...input, confirmToken });
      expect(await undo(IPC_CHANNELS.docUpdateMany, input, result)).toEqual({ restored: 2, skipped: 0 });
      expect(await bytes()).toEqual(before);
    });
  });

  // What the user types: the server stores it with `_id` first and fills in an
  // empty top-level Timestamp with its own clock.
  const TYPED: [string, string][] = [
    ['an empty timestamp', '{"at":{"$timestamp":{"t":0,"i":0}},"n":1,"_id":1}'],
    ['integer-like field names', '{"2025":1,"2024":2,"_id":1}'],
    ['top-level $ref and $id', '{"$ref":"c","$id":1,"_id":1}'],
  ];

  describe.each(TYPED)('a new document with %s', (_name, json) => {
    const insert = () => docs.insertMany({ ...ns(), docsJson: `[${json}]` });

    const importIt = async () => {
      const file = path.join(dir, 'd.jsonl');
      await fs.writeFile(file, `${json}\n`);
      return new ImportService(pool).importFile({ ...ns(), path: file });
    };

    it('goes again when its insert is undone', async () => {
      expect(await undo(IPC_CHANNELS.docInsertMany, ns(), await insert())).toEqual({ restored: 1, skipped: 0 });
      expect(await bytes()).toEqual([]);
    });

    it('goes again when its import is undone', async () => {
      expect(await undo(IPC_CHANNELS.dataImport, ns(), await importIt())).toEqual({ restored: 1, skipped: 0 });
      expect(await bytes()).toEqual([]);
    });

    it.each([
      ['insert', IPC_CHANNELS.docInsertMany, insert],
      ['import', IPC_CHANNELS.dataImport, importIt],
    ] as const)('stays when it was edited after the %s', async (_op, channel, run) => {
      const result = await run();
      await coll().updateOne({}, { $set: { edited: true } });
      expect(await undo(channel, ns(), result)).toEqual({ restored: 0, skipped: 1 });
      expect(await bytes()).toHaveLength(1);
    });
  });

  it('keeps a timestamp the user set apart from one the server filled in', async () => {
    const result = await docs.insertMany({ ...ns(), docsJson: '[{"_id":1,"at":{"$timestamp":{"t":5,"i":1}}}]' });
    await coll().updateOne({}, { $set: { at: new Timestamp({ t: 6, i: 1 }) } });
    expect(await undo(IPC_CHANNELS.docInsertMany, ns(), result)).toEqual({ restored: 0, skipped: 1 });
  });
});
