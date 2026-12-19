import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { findInputSchema, aggregateInputSchema, listCollectionsInputSchema } from '../../electron/agent/findOptions';
import { describeZodIssues, MAX_ISSUES } from '../../electron/agent/zodDescribe';

const ID = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
const target = () => ({ connectionId: ID, database: 'shop', collection: 'orders' });
const KEYS = ['connectionId', 'database', 'collection', 'filter', 'projection', 'sort', 'limit', 'skip'];

function describeFor(schema: z.ZodType, input: unknown, allowedKeys: string[] = KEYS): string {
  const result = schema.safeParse(input);
  if (result.success) throw new Error('expected the schema to refuse this input');
  return describeZodIssues(result.error, { input, allowedKeys });
}

describe('describeZodIssues', () => {
  it('says a number is over its bound, and what is accepted', () => {
    expect(describeFor(findInputSchema, { ...target(), limit: 999 })).toBe('limit: is too large. A number at most 200 is accepted.');
    expect(describeFor(findInputSchema, { ...target(), skip: 10_001 })).toBe('skip: is too large. A number at most 10000 is accepted.');
  });

  it('says a number is under its bound', () => {
    expect(describeFor(findInputSchema, { ...target(), limit: 0 })).toBe('limit: is too small. A number at least 1 is accepted.');
  });

  it('says a string is too long or too short, in characters', () => {
    expect(describeFor(findInputSchema, { ...target(), database: 'd'.repeat(300) })).toBe(
      'database: is too long. A string of at most 256 characters is accepted.',
    );
    expect(describeFor(findInputSchema, { ...target(), collection: '' })).toBe('collection: is too short. A string of at least 1 character is accepted.');
    expect(describeFor(z.strictObject({ a: z.string().min(2) }), { a: '' }, ['a'])).toBe('a: is too short. A string of at least 2 characters is accepted.');
    expect(describeFor(z.strictObject({ a: z.string().max(1) }), { a: 'xx' }, ['a'])).toBe('a: is too long. A string of at most 1 character is accepted.');
  });

  it('says an array has too many or too few items', () => {
    const input = { ...target(), pipeline: Array.from({ length: 31 }, () => ({})) };
    expect(describeFor(aggregateInputSchema, input, ['pipeline'])).toBe('pipeline: has too many items. An array of at most 30 items is accepted.');
    expect(describeFor(z.strictObject({ a: z.array(z.string()).min(1) }), { a: [] }, ['a'])).toBe(
      'a: has too few items. An array of at least 1 item is accepted.',
    );
    expect(describeFor(z.strictObject({ a: z.array(z.string()).min(3) }), { a: [] }, ['a'])).toBe(
      'a: has too few items. An array of at least 3 items is accepted.',
    );
  });

  it('words an exclusive bound as less than or more than', () => {
    expect(describeFor(z.strictObject({ n: z.number().lt(5) }), { n: 9 }, ['n'])).toBe('n: is too large. A number less than 5 is accepted.');
    expect(describeFor(z.strictObject({ n: z.number().gt(5) }), { n: 1 }, ['n'])).toBe('n: is too small. A number more than 5 is accepted.');
  });

  it('says a missing field is required, with its type', () => {
    expect(describeFor(findInputSchema, { connectionId: ID, collection: 'orders' })).toBe('database: is required. A string is accepted.');
    expect(describeFor(z.strictObject({ a: z.array(z.string()) }), {}, ['a'])).toBe('a: is required. An array is accepted.');
  });

  it('says a field of the wrong type is the type it is, with the type it wants', () => {
    expect(describeFor(findInputSchema, { ...target(), skip: 'ten' })).toBe('skip: is a string. A number is accepted.');
    expect(describeFor(z.strictObject({ a: z.array(z.string()) }), { a: 'x' }, ['a'])).toBe('a: is a string. An array is accepted.');
    expect(describeFor(z.strictObject({ a: z.string() }), { a: null }, ['a'])).toBe('a: is null. A string is accepted.');
    expect(describeFor(z.strictObject({ a: z.string() }), { a: [1] }, ['a'])).toBe('a: is an array. A string is accepted.');
  });

  it('says a number with a fraction is not an integer', () => {
    expect(describeFor(findInputSchema, { ...target(), limit: 1.5 })).toBe('limit: is not an integer. An integer is accepted.');
  });

  it('says the root of the input is the problem when it is not an object', () => {
    expect(describeFor(z.strictObject({}), 'nope', [])).toBe('input: is a string. An object is accepted.');
  });

  it('points a connectionId that is not a UUID at list_connections', () => {
    expect(describeFor(findInputSchema, { ...target(), connectionId: 'prod' })).toBe(
      'connectionId: is not a Connection id. A Connection id from list_connections is accepted.',
    );
  });

  it('names the format for a value that is not a Connection id', () => {
    expect(describeFor(z.strictObject({ proposalId: z.uuid() }), { proposalId: 'x' }, ['proposalId'])).toBe(
      'proposalId: is not a valid uuid. A value in the uuid format is accepted.',
    );
    expect(describeFor(z.strictObject({ connectionId: z.email() }), { connectionId: 'x' }, ['connectionId'])).toBe(
      'connectionId: is not a valid email. A value in the email format is accepted.',
    );
  });

  it.each([
    ['a string', 'x', 'a string'],
    ['a number', 5, 'a number'],
    ['a boolean', true, 'a boolean'],
    ['an array', [1], 'an array'],
    ['null', null, 'null'],
  ])('says a filter that is %s is not a JSON object', (_name, value, phrase) => {
    expect(describeFor(findInputSchema, { ...target(), filter: value })).toBe(`filter: is ${phrase}. A JSON object is accepted.`);
  });

  it('says the same of a projection, a sort and one stage of a pipeline', () => {
    expect(describeFor(findInputSchema, { ...target(), projection: 5 })).toBe('projection: is a number. A JSON object is accepted.');
    expect(describeFor(findInputSchema, { ...target(), sort: [1] })).toBe('sort: is an array. A JSON object is accepted.');
    expect(describeFor(aggregateInputSchema, { ...target(), pipeline: [{}, 'x'] }, ['pipeline'])).toBe(
      'pipeline[1]: is a string. A JSON object is accepted.',
    );
  });

  it('sends a custom issue that is not an object field to the tool listing', () => {
    const accepted = "The tool's inputSchema in tools/list says what is accepted.";
    const schema = z.strictObject({ other: z.custom<string>((v) => v === 'ok') });
    expect(describeFor(schema, { other: 'x' }, ['other'])).toBe(`other: is not valid. ${accepted}`);
    const deep = z.strictObject({ filter: z.strictObject({ inner: z.custom<string>((v) => v === 'ok') }) });
    expect(describeFor(deep, { filter: { inner: 'x' } }, ['filter'])).toBe(`filter.inner: is not valid. ${accepted}`);
    const wrongRoot = z.strictObject({ stages: z.array(z.custom<string>((v) => v === 'ok')) });
    expect(describeFor(wrongRoot, { stages: ['x'] }, ['stages'])).toBe(`stages[0]: is not valid. ${accepted}`);
  });

  it('lists an unknown field with the fields the tool accepts', () => {
    expect(describeFor(listCollectionsInputSchema, { connectionId: ID, database: 'd', hint: 1 }, ['connectionId', 'database'])).toBe(
      'input: has the unknown field hint. The fields accepted are: connectionId, database.',
    );
    expect(describeFor(z.strictObject({}), { a: 1, b: 2 }, ['x', 'y'])).toBe('input: has the unknown fields a, b. The fields accepted are: x, y.');
  });

  it('names an unknown field alone when the tool has no field to accept', () => {
    expect(describeFor(z.strictObject({}), { a: 1 }, [])).toBe('input: has the unknown field a. No fields are accepted.');
  });

  it('names the path of an unknown field that is not at the root', () => {
    const nested = z.strictObject({ inner: z.strictObject({}) });
    expect(describeFor(nested, { inner: { x: 1 } }, ['inner'])).toBe('inner: has the unknown field x. The fields accepted are: inner.');
  });

  it('writes an array index in brackets and a name after a dot, as the guards do', () => {
    const nested = z.strictObject({ a: z.strictObject({ list: z.array(z.strictObject({ n: z.number() })) }) });
    expect(describeFor(nested, { a: { list: [{ n: 1 }, { n: 'x' }] } }, ['a'])).toBe('a.list[1].n: is a string. A number is accepted.');
    expect(describeFor(z.strictObject({ rows: z.array(z.array(z.number())) }), { rows: [[1], [2, 'x']] }, ['rows'])).toBe(
      'rows[1][1]: is a string. A number is accepted.',
    );
    expect(describeFor(z.array(z.number()), ['x'], [])).toBe('[0]: is a string. A number is accepted.');
  });

  it('keeps a numeric-looking object key as a name, not an index', () => {
    expect(describeFor(z.strictObject({ ['0']: z.string() }), { ['0']: 5 }, [])).toBe('0: is a number. A string is accepted.');
  });

  it('lists the first ten unknown fields and counts the rest', () => {
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, i]));
    expect(describeFor(z.strictObject({}), many, ['x'])).toBe(
      'input: has the unknown fields f0, f1, f2, f3, f4, f5, f6, f7, f8, f9 and 3 more. The fields accepted are: x.',
    );
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${i}`, i]));
    expect(describeFor(z.strictObject({}), ten, [])).toBe('input: has the unknown fields f0, f1, f2, f3, f4, f5, f6, f7, f8, f9. No fields are accepted.');
    expect(describeFor(z.strictObject({}), { ...ten, f10: 1 }, [])).toBe(
      'input: has the unknown fields f0, f1, f2, f3, f4, f5, f6, f7, f8, f9 and 1 more. No fields are accepted.',
    );
  });

  it('lists the values an enum accepts, which are the schema’s and not the Agent’s', () => {
    expect(describeFor(z.strictObject({ mode: z.enum(['a', 'b']) }), { mode: 'c' }, ['mode'])).toBe(
      'mode: is not an accepted value. One of a, b is accepted.',
    );
  });

  it('cuts a hostile key to 64 characters and hides one with an unsafe character', () => {
    const long = 'k'.repeat(100);
    const cut = describeFor(z.strictObject({}), { [long]: 1 }, []);
    expect(cut).toBe(`input: has the unknown field ${'k'.repeat(64)}. No fields are accepted.`);
    const hostile = describeFor(z.strictObject({}), { 'a\nforged: line': 1, ok: 2 }, []);
    expect(hostile).toBe('input: has the unknown fields (unprintable), ok. No fields are accepted.');
    expect(describeFor(z.strictObject({}), { ['a\u202E']: 1 }, [])).toBe('input: has the unknown field (unprintable). No fields are accepted.');
  });

  it('applies the same care to the parts of a path', () => {
    const schema = z.strictObject({ ['bad\nkey']: z.string() });
    expect(describeFor(schema, { 'bad\nkey': 5 }, [])).toBe('(unprintable): is a number. A string is accepted.');
  });

  it('lists at most five issues, one after another', () => {
    const shape = Object.fromEntries(Array.from({ length: 8 }, (_v, i) => [`f${i}`, z.string()]));
    const text = describeFor(z.strictObject(shape), {}, []);
    expect(MAX_ISSUES).toBe(5);
    expect(text).toBe(Array.from({ length: 5 }, (_v, i) => `f${i}: is required. A string is accepted.`).join(' '));
  });

  it('never repeats a value the Agent sent', () => {
    const canary = 'LEAK-CANARY-9f3a';
    const input = { ...target(), limit: canary, skip: canary, filter: canary, database: [canary], extra: canary };
    const text = describeFor(findInputSchema, input);
    expect(text).not.toContain(canary);
    expect(text).toContain('filter: is a string. A JSON object is accepted.');
  });
});
