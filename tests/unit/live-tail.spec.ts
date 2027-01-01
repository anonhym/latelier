import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Binary, Decimal128, Double, Int32, Long, ObjectId } from 'bson';
import type { ChangeStreamDocument } from 'mongodb';
import type { LiveBatch, LiveChange } from '@shared/types';
import { livePipeline } from '../../electron/mongo/liveFilter';
import {
  BATCH_INTERVAL_MS,
  LiveBatcher,
  MAX_BATCH_CHANGES,
  MAX_BATCH_CHARS,
  MAX_CHANGE_CHARS,
  toLiveChange,
} from '../../electron/mongo/liveChange';
import { ValidationError } from '../../electron/errors';

describe('the live filter (W21 §1.1)', () => {
  /** The part of the stage that holds the user's own conditions. */
  const conditions = (text: string) => livePipeline(text)[0]!.$match.$or[1].$and[1];


  it('is no stage at all when blank, empty or only a comment', () => {
    expect(livePipeline('')).toEqual([]);
    expect(livePipeline('  \n')).toEqual([]);
    expect(livePipeline('{}')).toEqual([]);
    expect(livePipeline('{"$comment":"x"}')).toEqual([]);
  });

  it('puts each field on the changed document, at every depth', () => {
    const text = '{"status":"paid","a.b":{"$gt":"c"},"$comment":"x","$or":[{"x":1},{"$and":[{"y":2},{"$nor":[{"z":3}]}]}]}';
    expect(conditions(text)).toEqual({
      'fullDocument.status': 'paid',
      'fullDocument.a.b': { $gt: 'c' },
      $or: [{ 'fullDocument.x': 1 }, { $and: [{ 'fullDocument.y': 2 }, { $nor: [{ 'fullDocument.z': 3 }] }] }],
    });
  });

  it('lets what ends the stream through, and nothing else without a document', () => {
    expect(livePipeline('{"a":null}')).toEqual([
      {
        $match: {
          $or: [
            { operationType: { $in: ['drop', 'rename', 'dropDatabase', 'invalidate'] } },
            { $and: [{ fullDocument: { $type: 'object' } }, { 'fullDocument.a': null }] },
          ],
        },
      },
    ]);
  });

  it('keeps a typed value typed', () => {
    expect(conditions('{"_id":{"$oid":"6776f0a1c2d3e4f5a6b7c8d9"}}')['fullDocument._id']).toBeInstanceOf(ObjectId);
  });

  it.each(['$expr', '$where', '$text', '$jsonSchema'])('refuses %s by name, nested too', (op) => {
    for (const text of [`{"${op}":{}}`, `{"$or":[{"${op}":{}}]}`]) {
      expect(() => livePipeline(text)).toThrow(ValidationError);
      expect(() => livePipeline(text)).toThrow(`does not support ${op}.`);
    }
  });

  it('refuses text that is not a query document, and logic that is not a list', () => {
    expect(() => livePipeline('[1]')).toThrow(ValidationError);
    expect(() => livePipeline('{oops')).toThrow(ValidationError);
    expect(() => livePipeline('{"$or":{"a":1}}')).toThrow('$or takes a list of conditions.');
    for (const clause of ['1', 'null', '[]', '"a"', '{"$oid":"6776f0a1c2d3e4f5a6b7c8d9"}']) {
      expect(() => livePipeline(`{"$or":[{"a":1},${clause}]}`)).toThrow('$or takes a list of conditions.');
    }
  });
});

const now = new Date('2027-01-01T10:00:00.000Z');
const wallTime = new Date('2027-01-01T09:59:59.123Z');
const event = (e: object) => e as unknown as ChangeStreamDocument;

describe('a change as the feed shows it (W21 §1.2)', () => {
  it('keeps the exact types of an insert', () => {
    const fullDocument = {
      _id: new Int32(1),
      d: new Double(2),
      l: Long.fromString('9007199254740993'),
      m: Decimal128.fromString('1.10'),
      b: new Binary(Buffer.from('ab')),
      at: new Date('2020-01-01T00:00:00Z'),
    };
    const change = toLiveChange(event({ operationType: 'insert', wallTime, documentKey: { _id: new Int32(1) }, fullDocument }), 4, now);
    expect(change).toEqual({
      seq: 4,
      op: 'insert',
      at: '2027-01-01T09:59:59.123Z',
      idJson: '{"$numberInt":"1"}',
      documentJson:
        '{"_id":{"$numberInt":"1"},"d":{"$numberDouble":"2.0"},"l":{"$numberLong":"9007199254740993"},"m":{"$numberDecimal":"1.10"},"b":{"$binary":{"base64":"YWI=","subType":"00"}},"at":{"$date":{"$numberLong":"1577836800000"}}}',
    });
  });

  it('says what an update set, removed and cut short', () => {
    const change = toLiveChange(
      event({
        operationType: 'update',
        documentKey: { _id: 'a' },
        fullDocument: { _id: 'a', s: 'x' },
        updateDescription: {
          updatedFields: { s: 'x' },
          removedFields: ['old'],
          truncatedArrays: [{ field: 'list', newSize: new Int32(2) }],
        },
      }),
      1,
      now,
    );
    expect(change).toEqual({
      seq: 1,
      op: 'update',
      // A server before 6.0 sends no wall clock.
      at: '2027-01-01T10:00:00.000Z',
      idJson: '"a"',
      documentJson: '{"_id":"a","s":"x"}',
      setJson: '{"s":"x"}',
      removed: ['old'],
      truncated: [{ field: 'list', newSize: 2 }],
    });
  });

  it('reads an update whose lists are missing, and whose document is already gone', () => {
    const change = toLiveChange(
      event({ operationType: 'update', wallTime, documentKey: { _id: 'a' }, fullDocument: null, updateDescription: {} }),
      1,
      now,
    );
    expect(change).toEqual({ seq: 1, op: 'update', at: wallTime.toISOString(), idJson: '"a"', setJson: '{}', removed: [], truncated: [] });
  });

  it('carries only the _id of a delete, and nothing for an event about no document', () => {
    expect(toLiveChange(event({ operationType: 'delete', wallTime, documentKey: { _id: 'a' } }), 2, now)).toEqual({
      seq: 2,
      op: 'delete',
      at: wallTime.toISOString(),
      idJson: '"a"',
    });
    for (const operationType of ['drop', 'rename', 'invalidate']) {
      expect(toLiveChange(event({ operationType, wallTime }), 1, now)).toBeNull();
    }
  });

  it('leaves out the values of a change over the limit, counting both documents', () => {
    const half = 'x'.repeat(MAX_CHANGE_CHARS / 2);
    const at = (fullDocument: object, updatedFields: object) =>
      toLiveChange(event({ operationType: 'update', wallTime, documentKey: { _id: 'a' }, fullDocument, updateDescription: { updatedFields } }), 1, now)!;
    expect(at({ half }, {}).tooLarge).toBeUndefined();
    expect(at({ half }, { half })).toEqual({ seq: 1, op: 'update', at: wallTime.toISOString(), idJson: '"a"', tooLarge: true });
  });

  it('counts the names of the fields an update removed or shortened, up to the limit exactly', () => {
    const name = 'n'.repeat(MAX_CHANGE_CHARS / 2);
    const at = (updateDescription: object, _id = 'a') =>
      toLiveChange(event({ operationType: 'update', wallTime, documentKey: { _id }, updateDescription }), 1, now)!;
    expect(at({ removedFields: [name, name] })).toEqual({ seq: 1, op: 'update', at: wallTime.toISOString(), idJson: '"a"', tooLarge: true });
    expect(at({ removedFields: [name], truncatedArrays: [{ field: name, newSize: 1 }] }).tooLarge).toBe(true);
    // `{}` for the fields set and `"a"` for the _id make up the last five.
    const exact = [name, name.slice(5)];
    expect(at({ removedFields: exact }).removed).toEqual(exact);
    expect(at({ removedFields: exact }, 'ab').tooLarge).toBe(true);
  });
});

describe('batches (W21 §1.2)', () => {
  let batches: LiveBatch[];
  let batcher: LiveBatcher;
  const change = (seq: number, documentJson = '{}'): LiveChange => ({ seq, op: 'insert', at: '', idJson: '', documentJson });

  beforeEach(() => {
    vi.useFakeTimers();
    batches = [];
    batcher = new LiveBatcher('s1', (b) => batches.push(b));
  });
  afterEach(() => vi.useRealTimers());

  it('sends what came in one interval together, and nothing while quiet', () => {
    batcher.push(change(1));
    batcher.push(change(2));
    vi.advanceTimersByTime(BATCH_INTERVAL_MS - 1);
    expect(batches).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(batches).toEqual([{ streamId: 's1', changes: [change(1), change(2)], skipped: 0 }]);
    vi.advanceTimersByTime(BATCH_INTERVAL_MS * 5);
    expect(batches).toHaveLength(1);
    batcher.push(change(3));
    vi.advanceTimersByTime(BATCH_INTERVAL_MS);
    expect(batches[1]).toEqual({ streamId: 's1', changes: [change(3)], skipped: 0 });
  });

  it('drops the oldest past the count limit and says how many', () => {
    for (let i = 1; i <= MAX_BATCH_CHANGES + 3; i++) batcher.push(change(i));
    vi.advanceTimersByTime(BATCH_INTERVAL_MS);
    expect(batches[0]!.skipped).toBe(3);
    expect(batches[0]!.changes).toHaveLength(MAX_BATCH_CHANGES);
    expect(batches[0]!.changes[0]!.seq).toBe(4);
    batcher.push(change(900));
    vi.advanceTimersByTime(BATCH_INTERVAL_MS);
    expect(batches[1]!.skipped).toBe(0);
  });

  it('drops the oldest past the size limit, and starts the next batch from nothing', () => {
    const big = 'x'.repeat(MAX_BATCH_CHARS / 2);
    for (let round = 0; round < 2; round++) {
      batcher.push(change(1, big));
      batcher.push(change(2, big));
      vi.advanceTimersByTime(BATCH_INTERVAL_MS);
      expect(batches[round]!.skipped).toBe(0);
    }
    for (const seq of [1, 2, 3]) batcher.push(change(seq, big));
    vi.advanceTimersByTime(BATCH_INTERVAL_MS);
    expect(batches[2]!.skipped).toBe(1);
    expect(batches[2]!.changes.map((c) => c.seq)).toEqual([2, 3]);
  });

  it('sends the end at once with what was held, and nothing after', () => {
    batcher.push(change(1));
    batcher.close({ reason: 'dropped' });
    expect(batches).toEqual([{ streamId: 's1', changes: [change(1)], skipped: 0, end: { reason: 'dropped' } }]);
    batcher.push(change(2));
    batcher.close({ reason: 'error' });
    vi.advanceTimersByTime(BATCH_INTERVAL_MS * 2);
    expect(batches).toHaveLength(1);
  });

  it('sends nothing more once the user stopped it', () => {
    batcher.push(change(1));
    batcher.close();
    vi.advanceTimersByTime(BATCH_INTERVAL_MS * 2);
    expect(batches).toEqual([]);
  });
});
