import { describe, it, expect } from 'vitest';
import {
  getDocId,
  getDocIdText,
  getShownDocIdText,
  getDocIdCopyText,
  getFullDocId,
  buildIdFilter,
  isInlineEditableKind,
  reviveTableValue,
  stripIdForDuplicate,
} from '../../src/pages/Workspace/views/docId';
import { ObjectId, Binary } from 'bson';
import { ejsonParse, ejsonStringify } from '../../src/utils/ejson';
import { kindOf } from '../../src/pages/Workspace/documentFieldTypes';

// The same pipeline `TableCell` runs on a raw wire value.
const isInlineEditable = (value: unknown, fieldPath: string) =>
  isInlineEditableKind(kindOf(reviveTableValue(value)), fieldPath);

describe('getDocId', () => {
  it('shows an ObjectId as an ellipsis and its last 8 hex digits', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    expect(getDocId(doc, undefined)).toBe('…99439011');
  });

  it('returns "(no _id)" when _id is missing or null', () => {
    expect(getDocId({}, undefined)).toBe('(no _id)');
    expect(getDocId({ _id: null }, undefined)).toBe('(no _id)');
  });

  // W06 §8.4 — the id reads like the Table cell does, never as its EJSON wrapper.
  it.each([
    ['Int32', { $numberInt: '1' }, '1'],
    ['Int64', { $numberLong: '9007199254740993' }, '900719925474…'],
    ['Decimal128', { $numberDecimal: '1.5' }, '1.5'],
    ['Double', { $numberDouble: '2.5' }, '2.5'],
    ['Date', { $date: '2025-01-31T10:00:00.000Z' }, '2025-01-31 1…'],
    ['string', 'abc123', 'abc123'],
    ['number', 42, '42'],
  ])('shows a %s _id as its display text', (_name, id, expected) => {
    expect(getDocId({ _id: id }, 'UTC')).toBe(expected);
  });

  it('cuts a long string _id to 12 characters and an ellipsis', () => {
    const id = 'a-primitive-id-well-past-twelve-characters-long';
    expect(getDocId({ _id: id }, undefined)).toBe('a-primitive-…');
  });

  it('keeps a 12 character _id whole', () => {
    expect(getDocId({ _id: 'abcdefghijkl' }, undefined)).toBe('abcdefghijkl');
  });

  it('shows an object or array _id by its size, not its JSON', () => {
    expect(getDocId({ _id: { a: 1, b: 2 } }, undefined)).toBe('{2}');
    expect(getDocId({ _id: [1, 2, 3] }, undefined)).toBe('[3]');
  });

  it('falls back to the display text for non-record input', () => {
    expect(getDocId('this string is much longer than twelve characters', undefined)).toBe('this string …');
  });
});

describe('getDocIdText', () => {
  it('is the full display text of the id, uncut', () => {
    expect(getDocIdText({ _id: { $oid: '507f1f77bcf86cd799439011' } })).toBe('507f1f77bcf86cd799439011');
    expect(getDocIdText({ _id: { $numberLong: '9007199254740993' } })).toBe('9007199254740993');
    expect(getDocIdText({})).toBe('(no _id)');
  });
});

describe('getDocIdCopyText', () => {
  it.each([
    ['ObjectId', { $oid: '507f1f77bcf86cd799439011' }, '507f1f77bcf86cd799439011'],
    ['string', 'abc', 'abc'],
    ['int', 42, '42'],
    ['Int32', { $numberInt: '1' }, '1'],
  ])('keeps a scalar %s _id as its display text', (_n, id, expected) => {
    for (const f of ['readable', 'canonical', 'mongosh'] as const) {
      expect(getDocIdCopyText({ _id: id }, f)).toBe(expected);
    }
  });

  it('copies an embedded-document _id whole, not as {2}', () => {
    const text = getDocIdCopyText({ _id: { tenant: 'a', id: { $numberInt: '1' } } }, 'readable');
    expect(JSON.parse(text)).toEqual({ tenant: 'a', id: 1 });
  });

  it('copies an array _id whole', () => {
    expect(JSON.parse(getDocIdCopyText({ _id: [1, 2] }, 'readable'))).toEqual([1, 2]);
  });

  it.each([
    ['UUID', Binary.createFromHexString('0123456789abcdef0123456789abcdef', Binary.SUBTYPE_UUID)],
    ['Binary', new Binary(Buffer.from('0123456789abcdef0123456789abcdef0123', 'hex'))],
  ])('copies a %s _id losslessly: it parses back to the same _id', (_n, bin) => {
    const wire = JSON.parse(ejsonStringify(bin)) as unknown;
    const text = getDocIdCopyText({ _id: wire }, 'canonical');
    expect(text).not.toContain('Binary(');
    expect(ejsonStringify(ejsonParse(text))).toBe(ejsonStringify(bin));
  });

  it('an object id holding an ObjectId round-trips in canonical format', () => {
    const wire = JSON.parse(ejsonStringify({ k: new ObjectId('507f1f77bcf86cd799439011') })) as unknown;
    expect(JSON.parse(getDocIdCopyText({ _id: wire }, 'canonical'))).toEqual(wire);
  });

  it('uses mongosh spelling when that format is chosen', () => {
    expect(getDocIdCopyText({ _id: { tenant: 'a' } }, 'mongosh')).toBe('{\n  tenant: "a"\n}');
  });

  it('falls back to the placeholder without an _id', () => {
    expect(getDocIdCopyText({}, 'readable')).toBe('(no _id)');
  });
});

describe('getFullDocId', () => {
  it('returns the full $oid unmodified', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    expect(getFullDocId(doc)).toBe('507f1f77bcf86cd799439011');
  });

  it('JSON-stringifies a custom-object _id, truncated to 24 chars', () => {
    const doc = { _id: { a: 'a value long enough to push the JSON past 24 characters' } };
    const expected = JSON.stringify(doc._id).slice(0, 24);
    expect(getFullDocId(doc)).toBe(expected);
    expect(getFullDocId(doc).length).toBe(24);
  });

  it('falls back to a truncated JSON form for non-record input', () => {
    const input = 'this string is much longer than twenty-four characters';
    expect(getFullDocId(input)).toBe(JSON.stringify(input).slice(0, 24));
    expect(getFullDocId(input).length).toBe(24);
  });

  it('returns "(no _id)" when _id is missing or null', () => {
    expect(getFullDocId({})).toBe('(no _id)');
    expect(getFullDocId({ _id: null })).toBe('(no _id)');
  });
});

describe('reviveTableValue', () => {
  it('falls back to the raw value when it cannot be JSON-stringified', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(reviveTableValue(circular)).toBe(circular);
  });
});

// T2.6 — shared `{_id}` filter for inline edit and delete (no drift between
// the write surfaces).
describe('buildIdFilter', () => {
  it('builds a JSON.stringify (not ejsonStringify) filter for an ObjectId sentinel _id', () => {
    const doc = { _id: { $oid: '507f1f77bcf86cd799439011' } };
    expect(buildIdFilter(doc)).toBe(JSON.stringify({ _id: doc._id }));
    expect(JSON.parse(buildIdFilter(doc)!)).toEqual({ _id: { $oid: '507f1f77bcf86cd799439011' } });
  });

  it('builds a filter for a plain string _id', () => {
    expect(buildIdFilter({ _id: 'abc123' })).toBe(JSON.stringify({ _id: 'abc123' }));
  });

  it('builds a filter for a custom-object _id', () => {
    const doc = { _id: { a: 1, b: 2 } };
    expect(buildIdFilter(doc)).toBe(JSON.stringify({ _id: { a: 1, b: 2 } }));
  });

  it('returns null when the document has no _id', () => {
    expect(buildIdFilter({ sku: 'x' })).toBeNull();
  });

  it('returns null for non-record input', () => {
    expect(buildIdFilter('not a doc')).toBeNull();
    expect(buildIdFilter(null)).toBeNull();
  });
});

describe('isInlineEditableKind', () => {
  it('allows a plain string value on a non-_id field', () => {
    expect(isInlineEditable('pending', 'status')).toBe(true);
  });

  it('never allows editing _id, even when its value is a string', () => {
    expect(isInlineEditable('abc123', '_id')).toBe(false);
  });

  // W18 §8 — widened from v1: the BSON numeric sentinels keep their loaded
  // type through the guarded save path (`documentDiff.ts`), so they're no
  // longer routed away from the cell.
  it('allows the BSON numeric sentinels (Int32/Int64/Double/Decimal128)', () => {
    expect(isInlineEditable({ $numberInt: '5' }, 'qty')).toBe(true);
    expect(isInlineEditable({ $numberDouble: '5.5' }, 'qty')).toBe(true);
    expect(isInlineEditable({ $numberLong: '5' }, 'qty')).toBe(true);
    expect(isInlineEditable({ $numberDecimal: '5.5' }, 'qty')).toBe(true);
  });

  // W18 §8 — booleans are the other type this widens to allow.
  it('allows booleans', () => {
    expect(isInlineEditable(true, 'active')).toBe(true);
    expect(isInlineEditable(false, 'active')).toBe(true);
  });

  it('rejects sentinel types the inline editor still doesn\'t handle (Date, ObjectId, Binary) — those open the Document Editor on the field instead', () => {
    expect(isInlineEditable({ $date: '2026-01-01T00:00:00Z' }, 'createdAt')).toBe(false);
    expect(isInlineEditable({ $oid: '507f1f77bcf86cd799439011' }, 'userId')).toBe(false);
    expect(isInlineEditable({ $binary: { base64: 'AA==', subType: '00' } }, 'blob')).toBe(false);
  });

  it('rejects null, array, and plain-object values', () => {
    expect(isInlineEditable(null, 'note')).toBe(false);
    expect(isInlineEditable([1, 2], 'tags')).toBe(false);
    expect(isInlineEditable({ city: 'Springfield' }, 'address')).toBe(false);
  });

  it('rejects a plain number too — canonical EJSON never round-trips a bare JS number', () => {
    expect(isInlineEditable(42, 'qty')).toBe(false);
  });
});

describe('stripIdForDuplicate', () => {
  it('returns the document EJSON with _id removed', () => {
    const doc = {
      _id: { $oid: '507f1f77bcf86cd799439011' },
      name: 'alpha',
      qty: { $numberInt: '5' },
    };
    const result = stripIdForDuplicate(doc);
    // the int32 arrives as a plain number now. It re-parses to the same
    // int32, which is the rule that made the drawer safe to relax.
    expect(JSON.parse(result)).toEqual({ name: 'alpha', qty: 5 });
  });

  it('preserves a BSON-typed sibling field across the strip', () => {
    const doc = { _id: 1, price: { $numberDecimal: '9.99' } };
    const result = stripIdForDuplicate(doc);
    expect(JSON.parse(result)).toEqual({ price: { $numberDecimal: '9.99' } });
  });

  it('falls back to "{}" for non-record input', () => {
    expect(stripIdForDuplicate('not a doc')).toBe('{}');
    expect(stripIdForDuplicate(null)).toBe('{}');
    expect(stripIdForDuplicate(42)).toBe('{}');
  });

  it('falls back to "{}" when the round-tripped document is not a record', () => {
    // A document whose only key is itself a BSON sentinel round-trips
    // through `ejsonStringify`/`ejsonParse` to that sentinel's *revived
    // value*, not a record — `{ $undefined: true }` revives to `null`.
    expect(stripIdForDuplicate({ $undefined: true })).toBe('{}');
  });

  it('falls back to "{}" when the document fails to encode as EJSON', () => {
    // An invalid $oid hex string encodes fine (it's just a string at that
    // point) but throws on the way back in — proves the catch is reached,
    // not just theoretical.
    const doc = { _id: { $oid: 'not-a-valid-hex-string' }, name: 'x' };
    expect(stripIdForDuplicate(doc)).toBe('{}');
  });
});

describe('the id of a document whose _id is a date', () => {
  const doc = { _id: { $date: '2026-11-18T03:01:24.000Z' } };

  it('is shown in the zone, short and whole', () => {
    expect(getDocId(doc, 'America/New_York')).toBe('2026-11-17 2…');
    expect(getShownDocIdText(doc, 'America/New_York')).toBe('2026-11-17 22:01:24 EST');
  });

  it('is copied and filtered on in UTC', () => {
    expect(getDocIdText(doc)).toBe('2026-11-18T03:01:24.000Z');
    expect(getDocIdCopyText(doc, 'readable')).toContain('2026-11-18T03:01:24.000Z');
  });
});
