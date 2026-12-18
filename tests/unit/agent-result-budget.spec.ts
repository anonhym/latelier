import { describe, it, expect } from 'vitest';
import { Decimal128, Long, ObjectId } from 'bson';
import {
  DEFAULT_RESPONSE_BYTES,
  MAX_OPT_IN_BYTES,
  budgetBytes,
  describeResult,
  describeValues,
  formatBudget,
  takeWithinBudget,
} from '../../electron/agent/resultBudget';

const KIB_64 = 65_536;

const doc = (n: number, pad = 0) => ({ _id: n, v: 'x'.repeat(pad) });
const size = (value: unknown) => Buffer.byteLength(JSON.stringify(value));

async function* stream<T>(items: T[], onClose?: () => void): AsyncGenerator<T> {
  try {
    for (const item of items) yield item;
  } finally {
    onClose?.();
  }
}

describe('takeWithinBudget', () => {
  it('returns an empty array for no documents', async () => {
    const r = await takeWithinBudget([], { limit: 10 });
    expect(r).toEqual({ json: '[]', count: 0, bytes: 2, truncated: false, appliedLimits: [], omitted: 0, stoppedAtSize: false });
  });

  it('returns every document, untruncated, when fewer than the limit arrive', async () => {
    const r = await takeWithinBudget([doc(1), doc(2)], { limit: 3 });
    expect(JSON.parse(r.json)).toEqual([doc(1), doc(2)]);
    expect(r).toMatchObject({ count: 2, truncated: false, appliedLimits: [] });
    expect(r.bytes).toBe(Buffer.byteLength(r.json));
  });

  it('is not truncated when exactly `limit` documents arrive', async () => {
    const r = await takeWithinBudget([doc(1), doc(2)], { limit: 2 });
    expect(r).toMatchObject({ count: 2, truncated: false, appliedLimits: [] });
  });

  it('stops at the limit with ["limit"] when one more document exists', async () => {
    const r = await takeWithinBudget([doc(1), doc(2), doc(3)], { limit: 2 });
    expect(JSON.parse(r.json)).toEqual([doc(1), doc(2)]);
    expect(r).toMatchObject({ count: 2, truncated: true, appliedLimits: ['limit'] });
  });

  it('closes an async source that it stops reading', async () => {
    let closed = false;
    await takeWithinBudget(stream([doc(1), doc(2), doc(3)], () => (closed = true)), { limit: 1 });
    expect(closed).toBe(true);
  });

  it('reads an async source to its end when nothing stops it', async () => {
    let closed = false;
    const r = await takeWithinBudget(stream([doc(1), doc(2)], () => (closed = true)), { limit: 5 });
    expect(r.count).toBe(2);
    expect(closed).toBe(true);
  });

  describe('byte budget', () => {
    const one = size(doc(1, 20));

    it('fits documents whose array is exactly the budget, and stops at the one that is a byte over', async () => {
      const exact = 2 + one + 1 + one;
      const fits = await takeWithinBudget([doc(1, 20), doc(2, 20)], { limit: 10, maxBytes: exact });
      expect(fits).toMatchObject({ count: 2, truncated: false, bytes: exact });
      const tight = await takeWithinBudget([doc(1, 20), doc(2, 20)], { limit: 10, maxBytes: exact - 1 });
      expect(tight).toMatchObject({ count: 1, truncated: true, appliedLimits: ['bytes'] });
      expect(JSON.parse(tight.json)).toEqual([doc(1, 20)]);
    });

    it('accounts for the brackets and the separators', async () => {
      const r = await takeWithinBudget([doc(1, 20), doc(2, 20), doc(3, 20)], { limit: 10, maxBytes: 2 + one * 2 + 1 });
      expect(r.count).toBe(2);
      expect(r.bytes).toBe(2 + one * 2 + 1);
      expect(r.json).toBe(`[${JSON.stringify(doc(1, 20))},${JSON.stringify(doc(2, 20))}]`);
    });

    it('measures UTF-8 bytes, not characters', async () => {
      const wide = { _id: 1, v: 'é'.repeat(30) };
      const bytes = size(wide);
      expect(bytes).toBeGreaterThan(JSON.stringify(wide).length);
      const r = await takeWithinBudget([wide, wide], { limit: 10, maxBytes: 2 + bytes + 1 + bytes - 1 });
      expect(r.count).toBe(1);
      const fits = await takeWithinBudget([wide, wide], { limit: 10, maxBytes: 2 + bytes + 1 + bytes });
      expect(fits.count).toBe(2);
    });

    it('stops at the first document that does not fit, and does not skip ahead to a smaller one', async () => {
      // The second fits the budget alone, but not beside the first; the third would fit and must not be taken.
      const r = await takeWithinBudget([doc(1, 20), doc(2, 260), doc(3, 0)], { limit: 10, maxBytes: 300 });
      expect(size(doc(2, 260)) + 2).toBeLessThanOrEqual(300);
      expect(r.count).toBe(1);
      expect(r.appliedLimits).toEqual(['bytes']);
    });

    it('defaults to 64 KiB', async () => {
      const big = (n: number) => ({ _id: n, v: 'x'.repeat(20_000) });
      const r = await takeWithinBudget([big(1), big(2), big(3), big(4)], { limit: 10 });
      expect(r.count).toBe(3);
      expect(r.appliedLimits).toEqual(['bytes']);
      expect(r.bytes).toBeLessThanOrEqual(DEFAULT_RESPONSE_BYTES);
    });

    it('closes an async source when the budget stops it', async () => {
      let closed = false;
      await takeWithinBudget(stream([doc(1, 20), doc(2, 20)], () => (closed = true)), { limit: 10, maxBytes: 2 + one });
      expect(closed).toBe(true);
    });
  });

  describe('a single oversize document', () => {
    it('becomes a stub with its _id and size, counted as returned and as a byte cut', async () => {
      const huge = { _id: new ObjectId('507f1f77bcf86cd799439011'), blob: 'x'.repeat(5_000) };
      const bytes = Buffer.byteLength(JSON.stringify({ _id: { $oid: '507f1f77bcf86cd799439011' }, blob: huge.blob }));
      const r = await takeWithinBudget([huge], { limit: 10, maxBytes: 1_000 });
      expect(JSON.parse(r.json)).toEqual([{ _id: { $oid: '507f1f77bcf86cd799439011' }, _latelierOmitted: { bytes } }]);
      expect(r).toMatchObject({ count: 1, truncated: true, appliedLimits: ['bytes'] });
    });

    it('does not hide the documents after it', async () => {
      const r = await takeWithinBudget([doc(1), { _id: 2, v: 'x'.repeat(5_000) }, doc(3)], { limit: 10, maxBytes: 1_000 });
      const parsed = JSON.parse(r.json) as Array<Record<string, unknown>>;
      expect(parsed.map((d) => d._id)).toEqual([1, 2, 3]);
      expect(parsed[1]).toHaveProperty('_latelierOmitted');
      expect(parsed[0]).not.toHaveProperty('_latelierOmitted');
      expect(r.appliedLimits).toEqual(['bytes']);
    });

    it('treats a document that is exactly the budget as fitting, and one byte more as oversize', async () => {
      const d = { _id: 1, v: 'x'.repeat(50) };
      const exact = size(d) + 2;
      expect(JSON.parse((await takeWithinBudget([d], { limit: 1, maxBytes: exact })).json)).toEqual([d]);
      const over = await takeWithinBudget([d], { limit: 1, maxBytes: exact - 1 });
      expect(JSON.parse(over.json)[0]).toHaveProperty('_latelierOmitted');
    });

    it('leaves out _id when the document has none, or when it is too large to repeat', async () => {
      const noId = await takeWithinBudget([{ v: 'x'.repeat(5_000) }], { limit: 1, maxBytes: 1_000 });
      expect(JSON.parse(noId.json)).toEqual([{ _latelierOmitted: { bytes: size({ v: 'x'.repeat(5_000) }) } }]);
      const bigId = { _id: 'i'.repeat(2_000), v: 'x'.repeat(5_000) };
      const r = await takeWithinBudget([bigId], { limit: 1, maxBytes: 5_000 });
      expect(Buffer.byteLength(r.json)).toBeLessThan(200);
      expect(JSON.parse(r.json)).toEqual([{ _latelierOmitted: { bytes: size(bigId) } }]);
    });

    it('leaves out an _id EJSON cannot serialise, and copes with a document that is null', async () => {
      const fnId = await takeWithinBudget([{ _id: () => 1, v: 'x'.repeat(5_000) }], { limit: 1, maxBytes: 1_000 });
      expect(JSON.parse(fnId.json)).toEqual([{ _latelierOmitted: { bytes: size({ v: 'x'.repeat(5_000) }) } }]);
      // A null document is oversize only in a budget too small for any stub: it is stopped at, not crashed on.
      const nothing = await takeWithinBudget([null], { limit: 1, maxBytes: 5 });
      expect(nothing).toMatchObject({ json: '[]', count: 0, appliedLimits: ['bytes'] });
    });

    it('keeps an _id of exactly 1024 bytes, and drops one a byte longer', async () => {
      const idOf = (n: number) => 'i'.repeat(n - 2);
      const exact = { _id: idOf(1_024), v: 'x'.repeat(5_000) };
      const kept = await takeWithinBudget([exact], { limit: 1, maxBytes: 6_000 });
      expect(Buffer.byteLength(JSON.stringify(idOf(1_024)))).toBe(1_024);
      expect(JSON.parse(kept.json)[0]._id).toBe(idOf(1_024));
      const longer = { _id: idOf(1_025), v: 'x'.repeat(5_000) };
      const dropped = await takeWithinBudget([longer], { limit: 1, maxBytes: 6_000 });
      expect(JSON.parse(dropped.json)[0]).not.toHaveProperty('_id');
    });

    it('stops rather than overflow when even the stub does not fit beside what is already taken', async () => {
      const r = await takeWithinBudget([doc(1, 100), { _id: 2, v: 'x'.repeat(5_000) }], { limit: 10, maxBytes: 2 + size(doc(1, 100)) + 5 });
      expect(r.count).toBe(1);
      expect(r.appliedLimits).toEqual(['bytes']);
      expect(JSON.parse(r.json)).toEqual([doc(1, 100)]);
    });

    it('reports both reasons when a stub was sent and the limit was hit', async () => {
      const r = await takeWithinBudget([{ _id: 1, v: 'x'.repeat(5_000) }, doc(2)], { limit: 1, maxBytes: 1_000 });
      expect(r.appliedLimits).toEqual(['limit', 'bytes']);
      expect(r.truncated).toBe(true);
    });

    it('reports only the limit when the byte budget never binds', async () => {
      const r = await takeWithinBudget([doc(1), doc(2), doc(3)], { limit: 2, maxBytes: 1_000 });
      expect(r.appliedLimits).toEqual(['limit']);
    });
  });

  describe('Relaxed EJSON', () => {
    it('writes BSON types as their relaxed markers', async () => {
      const r = await takeWithinBudget(
        [
          {
            _id: new ObjectId('507f1f77bcf86cd799439011'),
            when: new Date('2024-01-02T03:04:05.678Z'),
            small: Long.fromNumber(5),
            wide: Long.fromString('9007199254740993'),
            dec: Decimal128.fromString('1.50'),
            nan: Number.NaN,
            inf: Number.POSITIVE_INFINITY,
            re: /ab+c/i,
            nothing: null,
            nested: { arr: [1, { z: 2 }] },
          },
        ],
        { limit: 1 },
      );
      expect(JSON.parse(r.json)[0]).toEqual({
        _id: { $oid: '507f1f77bcf86cd799439011' },
        when: { $date: '2024-01-02T03:04:05.678Z' },
        small: 5,
        wide: { $numberLong: '9007199254740993' },
        dec: { $numberDecimal: '1.50' },
        nan: { $numberDouble: 'NaN' },
        inf: { $numberDouble: 'Infinity' },
        re: { $regularExpression: { pattern: 'ab+c', options: 'i' } },
        nothing: null,
        nested: { arr: [1, { z: 2 }] },
      });
    });

    it('refuses a document EJSON cannot serialise, with an INTERNAL error', async () => {
      await expect(takeWithinBudget([() => 1], { limit: 1 })).rejects.toMatchObject({
        code: 'INTERNAL',
        message: 'a document could not be serialised',
      });
    });
  });

  it('accepts a plain iterable', async () => {
    const r = await takeWithinBudget(new Set([doc(1), doc(2)]), { limit: 5 });
    expect(r.count).toBe(2);
  });
});

describe('the budget numbers', () => {
  it('defaults to 64 KiB and lets a call ask for up to 1 MiB', () => {
    expect(DEFAULT_RESPONSE_BYTES).toBe(KIB_64);
    expect(MAX_OPT_IN_BYTES).toBe(1_048_576);
  });

  it('writes a budget in KiB below 1 MiB and in MiB at it', () => {
    expect(formatBudget(KIB_64)).toBe('64 KiB');
    expect(formatBudget(1_024)).toBe('1 KiB');
    expect(formatBudget(1_048_575)).toBe('1023.9990234375 KiB');
    expect(formatBudget(1_048_576)).toBe('1 MiB');
    expect(formatBudget(2_097_152)).toBe('2 MiB');
    expect(formatBudget(1_572_864)).toBe('1536 KiB');
    // Zero is a multiple of a MiB but not a MiB.
    expect(formatBudget(0)).toBe('0 KiB');
  });

  it('turns maxKiB into bytes, and a missing one into the default', () => {
    expect(budgetBytes(undefined)).toBe(KIB_64);
    expect(budgetBytes(64)).toBe(KIB_64);
    expect(budgetBytes(1)).toBe(1_024);
    expect(budgetBytes(1_024)).toBe(MAX_OPT_IN_BYTES);
  });
});

describe('takeWithinBudget at the default budget', () => {
  const kib = (n: number) => ({ _id: n, v: 'x'.repeat(1_000) });

  it('stops a find-sized read at 64 KiB, however many documents the limit allows', async () => {
    const r = await takeWithinBudget(Array.from({ length: 200 }, (_, n) => kib(n)), { limit: 200 });
    expect(r.bytes).toBeLessThanOrEqual(KIB_64);
    expect(r.count).toBeLessThan(200);
    expect(r).toMatchObject({ truncated: true, appliedLimits: ['bytes'], stoppedAtSize: true });
    expect(Buffer.byteLength(r.json)).toBe(r.bytes);
  });

  it('reads all of them when the call raises the budget to 1 MiB', async () => {
    const r = await takeWithinBudget(Array.from({ length: 200 }, (_, n) => kib(n)), { limit: 200, maxBytes: MAX_OPT_IN_BYTES });
    expect(r).toMatchObject({ count: 200, truncated: false, appliedLimits: [] });
  });

  it('replaces a single document over 64 KiB by a stub rather than hiding the ones after it', async () => {
    const r = await takeWithinBudget([{ _id: 1, v: 'x'.repeat(70_000) }, { _id: 2 }], { limit: 5 });
    expect(JSON.parse(r.json)).toEqual([{ _id: 1, _latelierOmitted: { bytes: size({ _id: 1, v: 'x'.repeat(70_000) }) } }, { _id: 2 }]);
    expect(r).toMatchObject({ omitted: 1, appliedLimits: ['bytes'] });
  });
});

describe('describeResult', () => {
  it('has nothing to say when nothing was cut: the Returned line carries the count', () => {
    expect(describeResult({ count: 1, appliedLimits: [] }, 50, KIB_64)).toBeNull();
    expect(describeResult({ count: 0, appliedLimits: [] }, 50, KIB_64)).toBeNull();
    expect(describeResult({ count: 7, appliedLimits: [] }, 50, MAX_OPT_IN_BYTES)).toBeNull();
  });

  it('does not call a stub a stop when the result does not say which it was', () => {
    const note = describeResult({ count: 3, appliedLimits: ['bytes'], omitted: 1 }, 50, KIB_64);
    expect(note).toContain('1 document over 64 KiB was replaced by a stub (_latelierOmitted).');
    expect(note).not.toContain('Stopped at');
  });

  it('names the limit that stopped it', () => {
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64)).toBe('Stopped at the limit of 50 documents, so more exist.');
  });

  it('names the size limit, and says maxKiB raises it while it can still be raised', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, KIB_64)).toBe(
      'Stopped at the 64 KiB size limit. Pass maxKiB (at most 1024) to read more in one call.',
    );
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, 256 * 1024)).toBe(
      'Stopped at the 256 KiB size limit. Pass maxKiB (at most 1024) to read more in one call.',
    );
  });

  it('does not offer maxKiB at the most a call may ask for', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, MAX_OPT_IN_BYTES)).toBe('Stopped at the 1 MiB size limit.');
  });

  it('names both reasons, each as a sentence', () => {
    expect(describeResult({ count: 1, appliedLimits: ['limit', 'bytes'] }, 1, KIB_64)).toBe(
      'Stopped at the limit of 1 documents, so more exist. Stopped at the 64 KiB size limit. Pass maxKiB (at most 1024) to read more in one call.',
    );
  });
});

describe('describeResult: the next page', () => {
  const CUT = 'Stopped at the limit of 50 documents, so more exist.';

  it('tells a find cut at its limit which skip comes next', () => {
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64, { skip: 0 })).toBe(`${CUT} Call again with skip: 50 for the next page.`);
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64, { skip: 120 })).toBe(`${CUT} Call again with skip: 170 for the next page.`);
  });

  it('still names a skip of exactly 10000, which the tool accepts', () => {
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64, { skip: 9_950 })).toBe(`${CUT} Call again with skip: 10000 for the next page.`);
  });

  it('points past 10000 at an _id filter instead of a skip the tool would refuse', () => {
    const past = 'skip stops at 10000: sort on _id and filter on _id greater than the last _id returned for later pages.';
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64, { skip: 9_951 })).toBe(`${CUT} ${past}`);
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64, { skip: 10_000 })).toBe(`${CUT} ${past}`);
  });

  it('tells an aggregate cut at its limit how to page', () => {
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64, 'aggregate')).toBe(
      `${CUT} For the next page, add $skip, or a $match on _id greater than the last _id.`,
    );
  });

  it('gives a cut by size the same way on as a cut by count, before the maxKiB offer', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, KIB_64, { skip: 10 })).toBe(
      'Stopped at the 64 KiB size limit. Call again with skip: 13 for the next page. Pass maxKiB (at most 1024) to read more in one call.',
    );
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, KIB_64, 'aggregate')).toBe(
      'Stopped at the 64 KiB size limit. For the next page, add $skip, or a $match on _id greater than the last _id. Pass maxKiB (at most 1024) to read more in one call.',
    );
  });

  it('keeps the maxKiB offer only while maxKiB can still be raised, and the way on at the most', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, MAX_OPT_IN_BYTES, { skip: 0 })).toBe(
      'Stopped at the 1 MiB size limit. Call again with skip: 3 for the next page.',
    );
  });

  it('says skip stops at 10000 when a size cut lands past it', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, MAX_OPT_IN_BYTES, { skip: 9_999 })).toBe(
      'Stopped at the 1 MiB size limit. skip stops at 10000: sort on _id and filter on _id greater than the last _id returned for later pages.',
    );
  });

  it('gives a stub no way on, since reading went past it', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'], omitted: 1, stoppedAtSize: false }, 50, KIB_64, { skip: 0 })).not.toContain('next page');
  });

  it('says the way on once when both the limit and the size cut it', () => {
    const note = describeResult({ count: 2, appliedLimits: ['limit', 'bytes'], stoppedAtSize: true }, 2, KIB_64, { skip: 0 })!;
    expect(note.match(/Call again with skip/g)).toHaveLength(1);
  });

  it('adds no paging when nothing was cut, or no page was asked about', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, MAX_OPT_IN_BYTES)).toBe('Stopped at the 1 MiB size limit.');
    expect(describeResult({ count: 3, appliedLimits: [] }, 50, KIB_64, { skip: 0 })).toBeNull();
    expect(describeResult({ count: 3, appliedLimits: [] }, 50, KIB_64, 'aggregate')).toBeNull();
    expect(describeResult({ count: 50, appliedLimits: ['limit'] }, 50, KIB_64)).toBe(CUT);
  });

  it('puts the page hint right after the limit it belongs to, before the size cut', () => {
    expect(describeResult({ count: 1, appliedLimits: ['limit', 'bytes'] }, 1, MAX_OPT_IN_BYTES, { skip: 4 })).toBe(
      'Stopped at the limit of 1 documents, so more exist. Call again with skip: 5 for the next page. Stopped at the 1 MiB size limit.',
    );
  });
});

describe('describeValues', () => {
  it('has nothing to say when nothing was cut', () => {
    expect(describeValues({ count: 0, appliedLimits: [] }, 100, KIB_64)).toBeNull();
    expect(describeValues({ count: 7, appliedLimits: [] }, 100, KIB_64)).toBeNull();
  });

  it('says it stopped at the limit and that more exist', () => {
    expect(describeValues({ count: 100, appliedLimits: ['limit'] }, 100, KIB_64)).toBe('Stopped at the limit of 100, so more exist.');
  });

  it('says it stopped at the size limit, with no maxKiB to offer: distinct has no opt-in', () => {
    expect(describeValues({ count: 3, appliedLimits: ['bytes'] }, 100, KIB_64)).toBe('Stopped at the 64 KiB size limit.');
  });

  it('names both reasons when both applied', () => {
    expect(describeValues({ count: 1, appliedLimits: ['limit', 'bytes'] }, 1, KIB_64)).toBe(
      'Stopped at the limit of 1, so more exist. Stopped at the 64 KiB size limit.',
    );
  });

  it('adds no next-page advice: a distinct list has no pages', () => {
    expect(describeValues({ count: 5, appliedLimits: ['limit'] }, 5, KIB_64)).not.toMatch(/skip|next page/i);
  });
});

describe('a value over the whole budget is replaced, not a stop', () => {
  const big = 'x'.repeat(5_000);

  it('reports how many items were replaced and that reading did not stop', async () => {
    const r = await takeWithinBudget(['small', big, 'other'], { limit: 10, maxBytes: 1_000 });
    expect(r).toMatchObject({ count: 3, appliedLimits: ['bytes'], omitted: 1, stoppedAtSize: false });
  });

  it('reports a stop at the budget as a stop, with nothing replaced', async () => {
    const r = await takeWithinBudget(['a'.repeat(400), 'b'.repeat(400), 'c'.repeat(400)], { limit: 10, maxBytes: 1_000 });
    expect(r).toMatchObject({ count: 2, appliedLimits: ['bytes'], omitted: 0, stoppedAtSize: true });
  });

  it('reports neither for a result that fits', async () => {
    expect(await takeWithinBudget(['a', 'b'], { limit: 10 })).toMatchObject({ omitted: 0, stoppedAtSize: false, appliedLimits: [] });
  });

  it('counts every replaced item, and a replaced item beside a stop', async () => {
    const two = await takeWithinBudget([big, big], { limit: 10, maxBytes: 1_000 });
    expect(two).toMatchObject({ count: 2, omitted: 2, stoppedAtSize: false });
    const both = await takeWithinBudget([big, 'a'.repeat(400), 'b'.repeat(400), 'c'.repeat(400)], { limit: 10, maxBytes: 1_000 });
    expect(both).toMatchObject({ omitted: 1, stoppedAtSize: true });
  });

  it('says a document was replaced, one or many, instead of stopped at the size limit', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'], omitted: 1, stoppedAtSize: false }, 50, KIB_64)).toBe(
      '1 document over 64 KiB was replaced by a stub (_latelierOmitted). Pass maxKiB (at most 1024) to read more in one call.',
    );
    expect(describeResult({ count: 3, appliedLimits: ['bytes'], omitted: 2, stoppedAtSize: false }, 50, MAX_OPT_IN_BYTES)).toBe(
      '2 documents over 1 MiB were replaced by a stub (_latelierOmitted).',
    );
  });

  it('says a value was replaced, one or many', () => {
    expect(describeValues({ count: 3, appliedLimits: ['bytes'], omitted: 1, stoppedAtSize: false }, 100, KIB_64)).toBe(
      '1 value over 64 KiB was replaced by a stub (_latelierOmitted).',
    );
    expect(describeValues({ count: 3, appliedLimits: ['bytes'], omitted: 3, stoppedAtSize: false }, 100, KIB_64)).toBe(
      '3 values over 64 KiB were replaced by a stub (_latelierOmitted).',
    );
  });

  it('names both when an item was replaced and reading then stopped, and the limit too', () => {
    expect(describeResult({ count: 2, appliedLimits: ['limit', 'bytes'], omitted: 1, stoppedAtSize: true }, 2, MAX_OPT_IN_BYTES)).toBe(
      'Stopped at the limit of 2 documents, so more exist. Stopped at the 1 MiB size limit. 1 document over 1 MiB was replaced by a stub (_latelierOmitted).',
    );
  });

  it('keeps saying "stopped" for a result that carries only appliedLimits', () => {
    expect(describeResult({ count: 3, appliedLimits: ['bytes'] }, 50, MAX_OPT_IN_BYTES)).toBe('Stopped at the 1 MiB size limit.');
    expect(describeValues({ count: 3, appliedLimits: ['bytes'] }, 50, MAX_OPT_IN_BYTES)).toBe('Stopped at the 1 MiB size limit.');
  });
});
