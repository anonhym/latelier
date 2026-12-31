import { BSON, BSONRegExp, Double, Int32, Long, ObjectId, Timestamp, serialize } from 'bson';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SystemError } from '../../electron/errors';
import {
  asStored,
  documentFrom,
  idKey,
  idKeyOf,
  idOf,
  sameBytes,
  serverClockFields,
  withEmptyTimestamps,
} from '../../electron/mongo/storedDocument';

const map = (...entries: [string, unknown][]) => new Map(entries);
const EMPTY = new Timestamp({ t: 0, i: 0 });

describe('documentFrom', () => {
  it('gives a plain object when one holds the document exactly', () => {
    const doc = documentFrom(serialize({ _id: 1, a: { b: [Long.fromNumber(2)] } }));
    expect(doc).not.toBeInstanceOf(Map);
    expect(doc).toEqual({ _id: new Int32(1), a: { b: [Long.fromNumber(2)] } });
    expect(idOf(doc)).toEqual(new Int32(1));
  });

  it.each<[string, Map<string, unknown>]>([
    ['integer-like names before _id', map(['_id', 1], ['2', 'b'], ['1', 'a'])],
    ['integer-like names in a subdocument', map(['_id', 1], ['v', map(['b', 1], ['1', 2])])],
    ['integer-like names inside an array', map(['_id', 1], ['v', [0, map(['b', 1], ['1', 2])]])],
    ['a DBRef with its fields reversed', map(['_id', 1], ['v', map(['$id', new ObjectId()], ['$ref', 'c'])])],
    ['a top-level $ref and $id', map(['$ref', 'c'], ['$id', 1], ['_id', 1])],
    ['a field named _bsontype', map(['_id', 1], ['v', map(['_bsontype', 'Long'])])],
  ])('keeps %s', (_name, doc) => {
    const bytes = serialize(doc);
    const back = documentFrom(bytes);
    expect(back).toBeInstanceOf(Map);
    expect(sameBytes(serialize(back), bytes)).toBe(true);
    expect(idOf(back)).toEqual(new Int32(1));
  });

  it('refuses a value nothing the driver writes can produce', () => {
    // { v: undefined } in BSON's old undefined type.
    expect(() => documentFrom(Buffer.from('0800000006760000', 'hex'))).toThrow(
      new SystemError('INTERNAL', 'This document holds a value that cannot be written back exactly.'),
    );
  });

  it('reads a view into a larger buffer', () => {
    const bytes = serialize(map(['b', 'é'], ['1', 2]));
    const wide = Buffer.concat([Buffer.alloc(7, 1), bytes, Buffer.alloc(3, 1)]);
    expect(sameBytes(serialize(documentFrom(wide.subarray(7, 7 + bytes.length))), bytes)).toBe(true);
  });

  it('serializes back to the same bytes for any document', () => {
    const name = fc.oneof(
      fc.constantFrom('$ref', '$id', '$numberLong', '$oid', '_bsontype', '__proto__', '_id', '0', '1', '10', 'é'),
      fc.string({ maxLength: 4 }).filter((s) => !s.includes('\0')),
    );
    const { doc } = fc.letrec((tie) => ({
      value: fc.oneof(
        { depthSize: 'small' },
        fc.string({ maxLength: 5 }),
        fc.boolean(),
        fc.constant(null),
        fc.double().map((n) => new Double(n)),
        fc.integer().map((n) => new Int32(n)),
        fc.bigInt({ min: -(2n ** 63n), max: 2n ** 63n - 1n }).map((n) => Long.fromBigInt(n)),
        fc.constant(new BSONRegExp('(', 'i')),
        fc.array(tie('value'), { maxLength: 3 }),
        tie('doc'),
      ),
      doc: fc.array(fc.tuple(name, tie('value')), { maxLength: 5 }).map((e) => new Map(e as [string, unknown][])),
    }));
    fc.assert(
      fc.property(doc, (d) => {
        const bytes = serialize(d as Map<string, unknown>);
        expect(sameBytes(serialize(documentFrom(bytes)), bytes)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });
});

describe('idKey', () => {
  it('tells apart ids of different types, and finds _id wherever it is', () => {
    const keys = [1, new Double(1), Long.fromNumber(1), '1', { a: 1 }, { a: 2 }].map(idKeyOf);
    expect(new Set(keys).size).toBe(6);
    expect(idKey(serialize({ a: 1, _id: 'x', b: 2 }))).toBe(idKeyOf('x'));
  });

  it('is empty for a document without one', () => {
    expect(idKey(serialize({ a: 1 }))).toBe('');
  });
});

describe('asStored', () => {
  it('puts _id first, before integer-like names, and keeps the rest in order', () => {
    const names = [...BSON.onDemand.parseToElements(asStored({ b: 1, 2: 1, a: 1, _id: 7 }))].length;
    expect(names).toBe(4);
    expect(sameBytes(asStored({ b: 1, 2: 1, a: 1, _id: 7 }), serialize(map(['_id', 7], ['2', 1], ['b', 1], ['a', 1])))).toBe(true);
  });
});

describe('the timestamps the server fills in', () => {
  const doc = serialize({ _id: EMPTY, a: EMPTY, b: new Timestamp({ t: 1, i: 0 }), c: { d: EMPTY }, e: Long.ZERO });

  it('are the empty top-level ones, never _id', () => {
    expect(serverClockFields(doc)).toEqual(['a']);
  });

  it('are emptied by name, on a copy, and only where a Timestamp is', () => {
    const filled = serialize({ a: new Timestamp({ t: 9, i: 9 }), b: new Timestamp({ t: 9, i: 9 }), c: Long.fromNumber(9) });
    const before = Uint8Array.from(filled);
    const emptied = withEmptyTimestamps(filled, ['a', 'c']);
    expect(sameBytes(emptied, serialize({ a: EMPTY, b: new Timestamp({ t: 9, i: 9 }), c: Long.fromNumber(9) }))).toBe(true);
    expect(sameBytes(filled, before)).toBe(true);
    expect(withEmptyTimestamps(filled, [])).toBe(filled);
  });
});
