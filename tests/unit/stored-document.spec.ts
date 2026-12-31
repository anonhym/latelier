import { BSON, BSONRegExp, DBRef, Double, Int32, Long, ObjectId, Timestamp, serialize } from 'bson';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { SystemError } from '../../electron/errors';
import {
  asStored,
  documentFrom,
  documentToShow,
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

describe('documentToShow', () => {
  // The driver writes no date past JavaScript's range, so one is patched in
  // over a date it can write.
  const withDates = (doc: Record<string, unknown>, ms: bigint): Uint8Array => {
    const bytes = Buffer.from(serialize(doc));
    const marker = Buffer.alloc(8);
    marker.writeBigInt64LE(123_456_789n);
    for (let at = bytes.indexOf(marker); at !== -1; at = bytes.indexOf(marker)) bytes.writeBigInt64LE(ms, at);
    return bytes;
  };
  const MARKED = new Date(123_456_789);
  const show = (doc: Record<string, unknown>, ms = 8_640_000_000_000_001n) => documentToShow(withDates(doc, ms));

  it.each([8_640_000_000_000_001n, -8_640_000_000_000_001n, 2n ** 63n - 1n, -(2n ** 63n)])(
    'carries the stored number of a date out of range: %s',
    (ms) => {
      const far = { $date: { $numberLong: ms.toString() } };
      expect(show({ _id: 1, d: MARKED, list: [MARKED, { d: MARKED }], sub: { d: MARKED } }, ms)).toEqual({
        _id: new Int32(1),
        d: far,
        list: [far, { d: far }],
        sub: { d: far },
      });
    },
  );

  it.each([8_640_000_000_000_000n, -8_640_000_000_000_000n])('keeps a date at the edge of the range a Date: %s', (ms) => {
    expect(show({ d: MARKED }, ms)).toEqual({ d: new Date(Number(ms)) });
  });

  it('keeps every other value beside such a date', () => {
    const id = new ObjectId();
    const others = { id, n: Long.fromNumber(2), none: null, day: new Date(5), re: new BSONRegExp('a', 'i') };
    expect(show({ ...others, d: MARKED })).toEqual({ ...others, d: { $date: { $numberLong: '8640000000000001' } } });
  });

  // MongoDB can store the same name twice, and bson keeps the last one.
  it.each<[string, unknown, unknown, unknown]>([
    ['a number, then the date', new Int32(1), MARKED, { $date: { $numberLong: '8640000000000001' } }],
    ['eight other bytes, then the date', new Double(1.5), MARKED, { $date: { $numberLong: '8640000000000001' } }],
    ['the date twice', MARKED, MARKED, { $date: { $numberLong: '8640000000000001' } }],
    ['text, then an object holding the date', 'text', { d: MARKED }, { d: { $date: { $numberLong: '8640000000000001' } } }],
    ['the date, then a number', MARKED, new Int32(1), new Int32(1)],
  ])('reads a name stored twice as its last value: %s', (_, first, last, expected) => {
    const bytes = Buffer.from(withDates({ far: MARKED, name1: first, name2: last }, 8_640_000_000_000_001n));
    bytes.write('name1', bytes.indexOf('name2'));
    expect(documentToShow(bytes)).toEqual({ far: { $date: { $numberLong: '8640000000000001' } }, name1: expected });
  });

  it('leaves a DBRef a DBRef, without looking inside it', () => {
    const { d, ref } = show({ d: MARKED, ref: new DBRef('c', new ObjectId(), 'db', { at: MARKED }) });
    expect(d).toEqual({ $date: { $numberLong: '8640000000000001' } });
    expect(ref).toBeInstanceOf(DBRef);
    expect((ref as DBRef).fields.at).toBeInstanceOf(Date);
  });
});
