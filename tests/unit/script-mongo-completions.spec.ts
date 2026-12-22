import { describe, it, expect, vi, beforeEach } from 'vitest';
import { CompletionContext, type Completion, type CompletionResult } from '@codemirror/autocomplete';
import { EditorState } from '@codemirror/state';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { mongoCompletionSource, mongoCompletions } from '../../src/components/scriptEditor/mongoCompletions';
import { SURFACE } from '../../src/components/scriptEditor/scriptSurface';
import {
  invalidateRecentValuesCache,
  invalidateSampleSchemaCache,
  setSampleSchemaCacheTtl,
} from '../../src/features/fieldSuggestions/sources';
import { api } from '../../src/api/atelier';
import { parsedJsState } from '../helpers/parsedState';
import { atCaret } from '../helpers/caret';

vi.mock('../../src/api/atelier', () => ({
  api: {
    meta: {
      sampleSchema: vi.fn(async () => ({
        docs: [
          { name: 'alice', age: 30, address: { city: 'NYC' }, 'zip-code': 'x' },
          { name: 'bob', age: 25, address: { city: 'SF' }, 'zip-code': 'y' },
        ],
      })),
      collectionDetails: vi.fn(async () => ({ options: {} })),
    },
    recent: { valuesForField: vi.fn(async () => ({ values: [] })) },
  },
  isIpcError: () => false,
}));

const OPTS = {
  getCollections: () => ['users', 'orders', 'my-logs', 'stats'],
  getFieldContext: () => ({ connectionId: 'c1', dbName: 'shop' }),
};

beforeEach(() => {
  vi.mocked(api.meta.sampleSchema).mockClear();
  invalidateSampleSchemaCache();
  invalidateRecentValuesCache();
  setSampleSchemaCacheTtl();
});

/** Complete at `|`. */
async function complete(
  marked: string,
  { explicit = false, ...opts }: Partial<Parameters<typeof mongoCompletionSource>[0]> & { explicit?: boolean } = {},
): Promise<CompletionResult | null> {
  const { source, pos } = atCaret(marked);
  const state = parsedJsState(source);
  return mongoCompletionSource({ ...OPTS, ...opts })(new CompletionContext(state, pos, explicit));
}

const labels = (result: CompletionResult | null): string[] => result?.options.map((o) => o.label) ?? [];
const option = (result: CompletionResult | null, label: string): Completion | undefined =>
  result?.options.find((o) => o.label === label);
const rank = (result: CompletionResult | null, label: string): number => option(result, label)?.boost ?? 0;
const names = (type: keyof typeof SURFACE): string[] => SURFACE[type].map((e) => e.name);

describe('after a dot', () => {
  it('`db.` offers the collections first, then the db methods', async () => {
    const result = await complete('db.|');
    expect(labels(result)).toEqual(['users', 'orders', 'my-logs', 'stats', ...names('db')]);
    expect(rank(result, 'users')).toBeGreaterThan(rank(result, 'getCollection'));
    expect(result!.from).toBe(3);
    // `toMatchObject` does not compare a pattern.
    expect(result!.validFor).toEqual(/^[\w$]*$/);
    expect(option(result, 'users')).toEqual({ label: 'users', type: 'class', boost: 1 });
  });

  it('a collection whose name cannot follow the dot is written with getCollection', async () => {
    const result = await complete('db.|');
    expect(option(result, 'users')!.apply).toBeUndefined();
    expect(option(result, 'my-logs')!.apply).toBe('getCollection("my-logs")');
    // `db.stats` is the method.
    expect(option(result, 'stats')!.apply).toBe('getCollection("stats")');
  });

  it.each([
    ['db.users.|', 'collection'],
    ['db.users.fi|', 'collection'],
    ['db.getCollection("my-logs").|', 'collection'],
    ['db.getSiblingDB("other").users.|', 'collection'],
    ['db.users.find().|', 'cursor'],
    ['db.users\n  .find({})\n  .sort({ age: 1 })\n  .|', 'cursor'],
    ['db.admin().|', 'admin'],
  ] as const)('%s offers the %s methods', async (marked, type) => {
    expect(labels(await complete(marked))).toEqual(names(type));
  });

  it('replaces what is typed after the dot', async () => {
    expect((await complete('db.users.fi|'))!.from).toBe('db.users.'.length);
  });

  it('shows the signature and what the method does', async () => {
    expect(option(await complete('db.users.|'), 'findOne')).toEqual({
      label: 'findOne',
      type: 'method',
      info: 'findOne(filter?, projection?, options?)\nThe first matching document, or null.',
    });
  });

  it('offers no collection of another database: their names are not known', async () => {
    expect(labels(await complete('db.getSiblingDB("other").|'))).toEqual(names('db'));
    expect(labels(await complete('db.getSiblingDB(name).|'))).toEqual(names('db'));
    expect(labels(await complete('db.getSiblingDB("shop").|'))).toContain('users');
    for (const getFieldContext of [undefined, () => null]) {
      expect(labels(await complete('db.getSiblingDB("shop").|', { getFieldContext }))).toEqual(names('db'));
    }
  });

  it.each(['foo.|', 'foo.ba|', 'db.users.findOne().|', 'dbx.|', 'db[name].|'])('offers nothing at %s', async (marked) => {
    expect(await complete(marked)).toBeNull();
    expect(await complete(marked, { explicit: true })).toBeNull();
  });
});

describe('fields', () => {
  it.each([
    'db.users.find({ | })',
    'db.users.find({ na| })',
    'db.users.find({ $or: [{ | }] })',
    'db.users.find({ tags: { $elemMatch: { | } } })',
    'db.users.find({}, { | })',
    'db.users.find().sort({ | })',
    'db.users.find().projection({ | })',
    'db.users.find().hint({ | })',
    'db.users.createIndex({ | })',
    'db.users.updateOne({ age: 1 }, { $set: { | } })',
    'db.users.aggregate([{ $match: { | } }])',
    'db.getCollection("users").find({ | })',
  ])('at %s', async (marked) => {
    const result = await complete(marked);
    expect(labels(result)).toEqual(expect.arrayContaining(['name', 'age', 'address.city']));
    expect(option(result, 'name')).toMatchObject({ type: 'property', detail: 'string', boost: 2 / 50 });
    expect(option(result, 'address.city')!.apply).toBe('"address.city"');
    expect(api.meta.sampleSchema).toHaveBeenCalledExactlyOnceWith({
      connectionId: 'c1',
      dbName: 'shop',
      collection: 'users',
      size: 100,
    });
  });

  it('a filter offers the logical operators beside them', async () => {
    const result = await complete('db.users.find({ | })');
    expect(rank(result, '$or')).toBeGreaterThan(rank(result, '$set'));
  });

  it('come from the database getSiblingDB names, and from nowhere when it is not written out', async () => {
    await complete('db.getSiblingDB("other").users.find({ | })');
    expect(api.meta.sampleSchema).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ dbName: 'other' }));
    vi.mocked(api.meta.sampleSchema).mockClear();
    await complete('db.getSiblingDB(name).users.find({ | })');
    await complete('db.getCollection(name).find().sort({ | })');
    expect(api.meta.sampleSchema).not.toHaveBeenCalled();
  });

  it('a quoted key keeps its quotes', async () => {
    const result = await complete('db.users.find().sort({ "ad|" })');
    expect(option(result, 'address.city')!.apply).toBeUndefined();
    expect(result!.from).toBe('db.users.find().sort({ "'.length);
    expect(result!.validFor).toEqual(/^[^"'\n]*$/);
    expect((await complete('db.users.find().sort({ ad| })'))!.validFor).toEqual(/^[\w$.]*$/);
    expect((await complete('db.users.find({ ad| })'))!.validFor).toEqual(/^[\w$.]*$/);
  });

  it('an inserted document takes one level at a time', async () => {
    const top = await complete('db.users.insertOne({ | })');
    expect(labels(top)).toEqual(expect.arrayContaining(['name', 'age', 'address', 'zip-code']));
    expect(labels(top)).not.toContain('address.city');
    expect(labels(top).filter((label) => label === 'address')).toHaveLength(1);
    expect(option(top, 'address')!.detail).toBe('object');
    expect(option(top, 'name')!.detail).toBe('string');
    expect(option(top, 'zip-code')!.apply).toBe('"zip-code"');
    expect(labels(await complete('db.users.insertMany([{ address: { | } }])'))).toEqual(['city']);
  });

  it('an inserted document goes as deep as the sample does', async () => {
    vi.mocked(api.meta.sampleSchema).mockResolvedValueOnce({ docs: [{ a: { b: { c: 1, d: { e: 1 } } }, bc: 1 }] } as never);
    expect(labels(await complete('db.users.insertOne({ a: { b: { | } } })')).toSorted((a, b) => a.localeCompare(b))).toEqual(['c', 'd']);
  });

  it('without a connection there are none', async () => {
    const result = await complete('db.users.find().sort({ | })', { getFieldContext: () => null });
    expect(result).toBeNull();
    expect(await complete('db.users.find({ | })', { getFieldContext: undefined })).toBeNull();
  });
});

describe('values', () => {
  it('a filter offers values from the sample, and never reads the validator', async () => {
    const result = await complete('db.users.find({ name: "a|" })');
    expect(labels(result)).toEqual(['alice', 'bob']);
    expect(api.meta.collectionDetails).not.toHaveBeenCalled();
  });

  it('a value typed without quotes can be a global', async () => {
    expect(labels(await complete('db.users.find({ _id: Obj| })'))).toContain('ObjectId');
  });
});

describe('operators follow their position', () => {
  it.each([
    ['db.users.updateOne({}, { $| })', '$set', '$match'],
    ['db.users.updateOne({}, { | })', '$inc', '$gt'],
    ['db.users.aggregate([{ $| }])', '$match', '$inc'],
    ['db.users.aggregate([{ | }])', '$group', '$gt'],
    ['db.users.find({ age: { $| } })', '$gt', '$group'],
    ['db.users.aggregate([{ $group: { n: { $| } } }])', '$avg', '$elemMatch'],
    ['db.users.updateOne({}, { $pull: { scores: { $| } } })', '$gte', '$set'],
  ])('%s ranks %s above %s', async (marked, higher, lower) => {
    const result = await complete(marked);
    expect(labels(result)).toContain(higher);
    expect(rank(result, higher)).toBeGreaterThan(rank(result, lower));
  });

  it('beside $each come its modifiers', async () => {
    const result = await complete('db.users.updateOne({}, { $push: { tags: { | } } })');
    expect(result!.options).toEqual(
      ['$each', '$position', '$slice', '$sort'].map((label) => ({ label, type: 'keyword', info: expect.stringMatching(/\.$/) })),
    );
  });

  it('a built-up object gets the whole catalog, unranked', async () => {
    const result = await complete('const q = { $ma| }');
    expect(result).toMatchObject({ from: 'const q = { '.length });
    expect(rank(result, '$match')).toBe(rank(result, '$set'));
    expect(labels(await complete('const q = { "$ma|": 1 }'))).toContain('$match');
  });

  it('text is not an operator', async () => {
    expect(await complete('const s = "$ma|"')).toBeNull();
    expect(await complete('const s = `$ma|`')).toBeNull();
    for (const source of ['"$ma|"', '`$ma|`', '["$ma|"]', 'f("$ma|")', 'const q = { a: "$ma|" }']) {
      expect(await complete(source), source).toBeNull();
    }
  });
});

describe('inside aggregate it agrees with the stage editor', () => {
  it('offers the fields that reach the stage', async () => {
    const result = await complete('db.users.aggregate([{ $group: { _id: "$name", total: { $sum: 1 } } }, { $sort: { | } }])');
    expect(labels(result)).toEqual(expect.arrayContaining(['_id', 'total']));
    expect(labels(result)).not.toContain('age');
  });

  it('completes a field reference, with offsets in the script', async () => {
    const before = 'db.users.aggregate([{ $group: { _id: "';
    const result = await complete(`${before}$na|me" } }])`);
    expect(labels(result)).toContain('$name');
    expect(result).toMatchObject({ from: before.length, to: `${before}$name`.length });
  });
});

describe('a value that names a field, before its quotes', () => {
  it('is offered on request, with the quotes', async () => {
    const result = await complete('db.users.aggregate([{ $group: { _id: | } }])', { explicit: true });
    expect(option(result, '$name')!.apply).toBe('"$name"');
    expect(result!.validFor).toEqual(/^[\w$.]*$/);
  });
});

describe('options', () => {
  it.each([
    ['db.users.updateOne({}, {}, { | })', 'upsert'],
    ['db.users.find({}, {}, { ma| })', 'maxTimeMS'],
    ['db.users.aggregate([], { | })', 'allowDiskUse'],
    ['db.users.createIndex({ a: 1 }, { | })', 'unique'],
  ])('%s offers %s', async (marked, name) => {
    const result = await complete(marked);
    expect(option(result, name)).toEqual({ label: name, type: 'property' });
    expect(labels(result)).not.toContain('age');
  });
});

describe('globals', () => {
  it('on a bare word, and on request anywhere', async () => {
    const result = await complete('Obj|');
    expect(labels(result)).toEqual(expect.arrayContaining(['db', 'ObjectId', 'sleep', 'use']));
    expect(result).toMatchObject({ from: 0, validFor: /^[\w$]*$/ });
    expect(labels(await complete('|', { explicit: true }))).toContain('db');
    expect(labels(await complete('1 + |', { explicit: true }))).toContain('db');
  });

  it.each(['|', '  |', '1 + 12|', '"Obj|"', '`Obj|`', '// Obj|', '/* Obj| */', '/Obj|/'])('not at %s', async (marked) => {
    expect(await complete(marked)).toBeNull();
  });
});

describe('mongoCompletions extension', () => {
  it('registers the source on the JavaScript language', async () => {
    // The bare language, without the local-names source `javascript()` adds.
    const state = EditorState.create({ doc: 'db.', extensions: [javascriptLanguage, mongoCompletions(OPTS)] });
    const sources = state.languageDataAt<ReturnType<typeof mongoCompletionSource>>('autocomplete', 3);
    expect(sources).toHaveLength(1);
    expect(labels(await sources[0]!(new CompletionContext(state, 3, false)))).toContain('users');
  });
});
