import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MongoClient, type CommandStartedEvent } from 'mongodb';
import { countMatches } from '../../electron/mongo/countMatches';
import { getSharedMongoUri } from '../helpers/mongo';

describe('countMatches on the wire', () => {
  const dbName = `count_${randomUUID().slice(0, 8)}`;
  const sent: CommandStartedEvent[] = [];
  let client: MongoClient;

  beforeAll(async () => {
    client = new MongoClient(getSharedMongoUri(), {
      monitorCommands: true,
      directConnection: true,
      readConcernLevel: 'local',
    });
    client.on('commandStarted', (e) => sent.push(e));
    await client.db(dbName).collection('c').insertMany([{ s: 'A' }, { s: 'a' }, { s: 'b' }]);
  });

  afterAll(async () => {
    await client.db(dbName).dropDatabase();
    await client.close();
  });

  it.each([
    ['aggregate', { s: 'a' }],
    ['count', { s: 'a', $where: 'true' }],
  ])("a count sent as %s keeps the Connection's read concern and the query's collation", async (command, filter) => {
    sent.length = 0;
    const count = await countMatches(client.db(dbName), 'c', filter, { collation: { locale: 'en', strength: 2 } });
    expect(count).toBe(2);
    expect(sent.map((e) => e.commandName)).toEqual([command]);
    expect(sent[0]!.command).toMatchObject({ readConcern: { level: 'local' }, maxTimeMS: 5_000 });
  });
});
