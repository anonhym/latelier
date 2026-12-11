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
  it('says a number is over its bound, and by how much the bound is', () => {
    expect(describeFor(findInputSchema, { ...target(), limit: 999 })).toBe('limit: must be at most 200');
    expect(describeFor(findInputSchema, { ...target(), skip: 10_001 })).toBe('skip: must be at most 10000');
  });

  it('says a number is under its bound', () => {
    expect(describeFor(findInputSchema, { ...target(), limit: 0 })).toBe('limit: must be at least 1');
  });

  it('says a string is too long or too short, in characters', () => {
    expect(describeFor(findInputSchema, { ...target(), database: 'd'.repeat(300) })).toBe('database: must be at most 256 characters');
    expect(describeFor(findInputSchema, { ...target(), collection: '' })).toBe('collection: must be at least 1 character');
    expect(describeFor(z.strictObject({ a: z.string().min(2) }), { a: '' }, ['a'])).toBe('a: must be at least 2 characters');
    expect(describeFor(z.strictObject({ a: z.string().max(1) }), { a: 'xx' }, ['a'])).toBe('a: must be at most 1 character');
  });

  it('says an array has too many or too few items', () => {
    const input = { ...target(), pipeline: Array.from({ length: 31 }, () => ({})) };
    expect(describeFor(aggregateInputSchema, input, ['pipeline'])).toBe('pipeline: must have at most 30 items');
    expect(describeFor(z.strictObject({ a: z.array(z.string()).min(1) }), { a: [] }, ['a'])).toBe('a: must have at least 1 item');
    expect(describeFor(z.strictObject({ a: z.array(z.string()).min(3) }), { a: [] }, ['a'])).toBe('a: must have at least 3 items');
  });

  it('words an exclusive bound as less than or more than', () => {
    expect(describeFor(z.strictObject({ n: z.number().lt(5) }), { n: 9 }, ['n'])).toBe('n: must be less than 5');
    expect(describeFor(z.strictObject({ n: z.number().gt(5) }), { n: 1 }, ['n'])).toBe('n: must be more than 5');
  });

  it('says a missing field is required, with its type', () => {
    expect(describeFor(findInputSchema, { connectionId: ID, collection: 'orders' })).toBe('database: required string');
  });

  it('says a field of the wrong type is not one, with the type it wants', () => {
    expect(describeFor(findInputSchema, { ...target(), skip: 'ten' })).toBe('skip: must be a number');
    expect(describeFor(z.strictObject({ a: z.array(z.string()) }), { a: 'x' }, ['a'])).toBe('a: must be an array');
    expect(describeFor(z.strictObject({ a: z.string() }), { a: null }, ['a'])).toBe('a: must be a string');
  });

  it('says a number with a fraction is not an integer', () => {
    expect(describeFor(findInputSchema, { ...target(), limit: 1.5 })).toBe('limit: must be an integer');
  });

  it('says the root of the input is the problem when it is not an object', () => {
    expect(describeFor(z.strictObject({}), 'nope', [])).toBe('input: must be an object');
  });

  it('points a connectionId that is not a UUID at list_connections', () => {
    expect(describeFor(findInputSchema, { ...target(), connectionId: 'prod' })).toBe(
      'connectionId: must be a Connection id from list_connections',
    );
  });

  it('names the zod code for a format that is not a Connection id', () => {
    expect(describeFor(z.strictObject({ proposalId: z.uuid() }), { proposalId: 'x' }, ['proposalId'])).toBe('proposalId: invalid_format');
    expect(describeFor(z.strictObject({ connectionId: z.email() }), { connectionId: 'x' }, ['connectionId'])).toBe(
      'connectionId: invalid_format',
    );
  });

  it.each([
    ['a string', 'x', 'a string'],
    ['a number', 5, 'a number'],
    ['a boolean', true, 'a boolean'],
    ['an array', [1], 'an array'],
    ['null', null, 'null'],
  ])('says a filter that is %s is not a JSON object', (_name, value, phrase) => {
    expect(describeFor(findInputSchema, { ...target(), filter: value })).toBe(`filter: must be a JSON object, not ${phrase}`);
  });

  it('says the same of a projection, a sort and one stage of a pipeline', () => {
    expect(describeFor(findInputSchema, { ...target(), projection: 5 })).toBe('projection: must be a JSON object, not a number');
    expect(describeFor(findInputSchema, { ...target(), sort: [1] })).toBe('sort: must be a JSON object, not an array');
    expect(describeFor(aggregateInputSchema, { ...target(), pipeline: [{}, 'x'] }, ['pipeline'])).toBe(
      'pipeline[1]: must be a JSON object, not a string',
    );
  });

  it('names the zod code for a custom issue that is not an object field', () => {
    const schema = z.strictObject({ other: z.custom<string>((v) => v === 'ok') });
    expect(describeFor(schema, { other: 'x' }, ['other'])).toBe('other: custom');
    const deep = z.strictObject({ filter: z.strictObject({ inner: z.custom<string>((v) => v === 'ok') }) });
    expect(describeFor(deep, { filter: { inner: 'x' } }, ['filter'])).toBe('filter.inner: custom');
    const wrongRoot = z.strictObject({ stages: z.array(z.custom<string>((v) => v === 'ok')) });
    expect(describeFor(wrongRoot, { stages: ['x'] }, ['stages'])).toBe('stages[0]: custom');
  });

  it('lists an unknown field with the fields the tool takes', () => {
    expect(describeFor(listCollectionsInputSchema, { connectionId: ID, database: 'd', hint: 1 }, ['connectionId', 'database'])).toBe(
      'unknown field hint; allowed: connectionId, database',
    );
    expect(describeFor(z.strictObject({}), { a: 1, b: 2 }, ['x', 'y'])).toBe('unknown field a, b; allowed: x, y');
  });

  it('names an unknown field alone when the tool has no field to allow', () => {
    expect(describeFor(z.strictObject({}), { a: 1 }, [])).toBe('unknown field a');
  });

  it('names the path of an unknown field that is not at the root', () => {
    const nested = z.strictObject({ inner: z.strictObject({}) });
    expect(describeFor(nested, { inner: { x: 1 } }, ['inner'])).toBe('inner: unknown field x; allowed: inner');
  });

  it('writes an array index in brackets and a name after a dot, as the guards do', () => {
    const nested = z.strictObject({ a: z.strictObject({ list: z.array(z.strictObject({ n: z.number() })) }) });
    expect(describeFor(nested, { a: { list: [{ n: 1 }, { n: 'x' }] } }, ['a'])).toBe('a.list[1].n: must be a number');
    expect(describeFor(z.strictObject({ rows: z.array(z.array(z.number())) }), { rows: [[1], [2, 'x']] }, ['rows'])).toBe('rows[1][1]: must be a number');
    expect(describeFor(z.array(z.number()), ['x'], [])).toBe('[0]: must be a number');
  });

  it('keeps a numeric-looking object key as a name, not an index', () => {
    expect(describeFor(z.strictObject({ ['0']: z.string() }), { ['0']: 5 }, [])).toBe('0: must be a string');
  });

  it('lists the first ten unknown fields and counts the rest', () => {
    const many = Object.fromEntries(Array.from({ length: 13 }, (_, i) => [`f${i}`, i]));
    expect(describeFor(z.strictObject({}), many, ['x'])).toBe('unknown field f0, f1, f2, f3, f4, f5, f6, f7, f8, f9 and 3 more; allowed: x');
    const ten = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`f${i}`, i]));
    expect(describeFor(z.strictObject({}), ten, [])).toBe('unknown field f0, f1, f2, f3, f4, f5, f6, f7, f8, f9');
    expect(describeFor(z.strictObject({}), { ...ten, f10: 1 }, [])).toBe('unknown field f0, f1, f2, f3, f4, f5, f6, f7, f8, f9 and 1 more');
  });

  it('names the zod code for any other issue', () => {
    expect(describeFor(z.strictObject({ mode: z.enum(['a', 'b']) }), { mode: 'c' }, ['mode'])).toBe('mode: invalid_value');
  });

  it('cuts a hostile key to 64 characters and hides one with an unsafe character', () => {
    const long = 'k'.repeat(100);
    const cut = describeFor(z.strictObject({}), { [long]: 1 }, []);
    expect(cut).toBe(`unknown field ${'k'.repeat(64)}`);
    const hostile = describeFor(z.strictObject({}), { 'a\nforged: line': 1, ok: 2 }, []);
    expect(hostile).toBe('unknown field (unprintable), ok');
    expect(describeFor(z.strictObject({}), { ['a\u202E']: 1 }, [])).toBe('unknown field (unprintable)');
  });

  it('applies the same care to the parts of a path', () => {
    const schema = z.strictObject({ ['bad\nkey']: z.string() });
    expect(describeFor(schema, { 'bad\nkey': 5 }, [])).toBe('(unprintable): must be a string');
  });

  it('lists at most five issues', () => {
    const shape = Object.fromEntries(Array.from({ length: 8 }, (_v, i) => [`f${i}`, z.string()]));
    const text = describeFor(z.strictObject(shape), {}, []);
    expect(MAX_ISSUES).toBe(5);
    expect(text.split('; ')).toHaveLength(5);
    expect(text).toBe(Array.from({ length: 5 }, (_v, i) => `f${i}: required string`).join('; '));
  });

  it('never repeats a value the Agent sent', () => {
    const canary = 'LEAK-CANARY-9f3a';
    const input = { ...target(), limit: canary, skip: canary, filter: canary, database: [canary], extra: canary };
    const text = describeFor(findInputSchema, input);
    expect(text).not.toContain(canary);
    expect(text).toContain('filter: must be a JSON object, not a string');
  });
});
