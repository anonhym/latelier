import { BSON, deserialize, serialize } from 'bson';
import type { Document } from 'mongodb';
import { SystemError } from '../errors.ts';

/**
 * Read options that keep every BSON value as its own type — a Double stays a
 * Double rather than coming back as a JS number that re-inserts as an Int32, a
 * Long stays a Long, a regex keeps flags a JS RegExp can't hold.
 */
export const EXACT_BSON = { promoteValues: false, bsonRegExp: true } as const;

/**
 * Read options that hand back each document as the bytes the server sent. The
 * driver supports this but types the result as a document: read it through
 * `asBytes`.
 */
export const RAW_BSON = { raw: true } as const;

/** What a read under `RAW_BSON` really returned. */
export const asBytes = (raw: Document): Uint8Array => raw as Uint8Array;

export const sameBytes = (a: Uint8Array, b: Uint8Array): boolean => Buffer.compare(a, b) === 0;

const TYPE_DOCUMENT = 3;
const TYPE_ARRAY = 4;
const TYPE_TIMESTAMP = 17;

interface Element {
  type: number;
  name: string;
  /** The whole element: type byte, name and value. */
  raw: Uint8Array;
  value: Uint8Array;
}

function elementsOf(bytes: Uint8Array): Element[] {
  return [...BSON.onDemand.parseToElements(bytes)].map(([type, nameOffset, nameLength, offset, length]) => ({
    type,
    name: Buffer.from(bytes.buffer, bytes.byteOffset + nameOffset, nameLength).toString('utf8'),
    raw: bytes.subarray(nameOffset - 1, offset + length),
    value: bytes.subarray(offset, offset + length),
  }));
}

/** A BSON document holding just `element`. */
function alone(element: Uint8Array): Uint8Array {
  const doc = Buffer.alloc(element.length + 5);
  doc.writeInt32LE(doc.length, 0);
  doc.set(element, 4);
  return doc;
}

function valueOf({ type, name, raw, value }: Element): unknown {
  if (type === TYPE_DOCUMENT) return orderedDocument(value);
  if (type === TYPE_ARRAY) return elementsOf(value).map(valueOf);
  return (deserialize(alone(raw), EXACT_BSON) as Record<string, unknown>)[name];
}

/**
 * The document as nested Maps, which hold what a JS object cannot: field names
 * that look like integers in the order they were stored (an object moves them
 * to the front), and `$ref`/`$id` pairs without the driver making a DBRef of
 * them. The driver writes a Map like any document.
 */
function orderedDocument(bytes: Uint8Array): Document {
  return new Map(elementsOf(bytes).map((e) => [e.name, valueOf(e)]));
}

function writesAs(doc: Document, bytes: Uint8Array): boolean {
  try {
    return sameBytes(serialize(doc), bytes);
  } catch {
    // Refused outright: a top-level `$ref`/`$id` pair came back as a DBRef,
    // which is no document, or a field is itself named `_bsontype`.
    return false;
  }
}

/**
 * A document that serializes to exactly `bytes`. Throws for the rare one that
 * nothing the driver accepts can (a BSON `undefined`, say), rather than return
 * an approximation that Undo would write back.
 */
export function documentFrom(bytes: Uint8Array): Document {
  const plain = deserialize(bytes, EXACT_BSON);
  if (writesAs(plain, bytes)) return plain;
  const ordered = orderedDocument(bytes);
  if (writesAs(ordered, bytes)) return ordered;
  throw new SystemError('INTERNAL', 'This document holds a value that cannot be written back exactly.');
}

const isLostDate = (v: unknown): boolean => v instanceof Date && Number.isNaN(v.getTime());

const isContainer = (v: unknown): v is Record<string, unknown> =>
  Array.isArray(v) || (typeof v === 'object' && v !== null && Object.getPrototypeOf(v) === Object.prototype);

/** Whether `restoreDates` has work to do: only a saving, for nearly every document has none. */
const holdsLostDate = (v: unknown): boolean =>
  isLostDate(v) || (isContainer(v) && Object.values(v).some(holdsLostDate));

function restoreDates(container: Record<string, unknown>, bytes: Uint8Array): void {
  // A stored document can hold a name twice. bson keeps the last one, so only
  // that element's bytes are the ones `read` came from.
  const lastOfEachName = new Map(elementsOf(bytes).map(({ name, value }) => [name, value]));
  for (const [name, value] of lastOfEachName) {
    const read = container[name];
    if (isLostDate(read)) {
      container[name] = { $date: { $numberLong: Buffer.from(value).readBigInt64LE().toString() } };
    } else if (isContainer(read)) {
      restoreDates(read, value);
    }
  }
}

/**
 * A document to show, copy or export, from the bytes of a `RAW_BSON` read: what
 * a read under `EXACT_BSON` gives, except for a date outside JavaScript's
 * range. The driver makes an Invalid Date of that one, and its number is gone;
 * here it is the canonical Extended JSON of the stored date, which every EJSON
 * writer passes through. Never write one back: it would be stored as an object.
 *
 * A date inside a DBRef's extra fields or a Code's scope is not reached.
 */
export function documentToShow(raw: Document): Document {
  const bytes = asBytes(raw);
  const doc = deserialize(bytes, EXACT_BSON);
  if (holdsLostDate(doc)) restoreDates(doc, bytes);
  return doc;
}

export const idOf = (doc: Document): unknown => (doc instanceof Map ? doc.get('_id') : doc._id);

/** A type-exact key for a document's `_id`: `1`, `1.0` and `"1"` are three keys. */
export function idKey(bytes: Uint8Array): string {
  const id = elementsOf(bytes).find((e) => e.name === '_id');
  return id ? Buffer.from(id.raw).toString('hex') : '';
}

/** `idKey` of the document whose `_id` is `id`. */
export const idKeyOf = (id: unknown): string => idKey(serialize({ _id: id }));

/**
 * The bytes the server stores for a document it is about to be sent: `_id`
 * first, wherever the driver or the user put it.
 */
export function asStored(doc: Document): Uint8Array {
  const { _id, ...rest } = doc;
  // A Map, because in an object an integer-like name would come before `_id`.
  return serialize(new Map([['_id', _id], ...Object.entries(rest)]));
}

const isEmptyTimestamp = (e: Element): boolean => e.type === TYPE_TIMESTAMP && e.value.every((b) => b === 0);

/**
 * The top-level fields of an inserted document that the server fills in with
 * its own clock: an empty Timestamp anywhere but in `_id`.
 */
export const serverClockFields = (bytes: Uint8Array): string[] =>
  elementsOf(bytes)
    .filter((e) => e.name !== '_id' && isEmptyTimestamp(e))
    .map((e) => e.name);

/** `bytes` with the named top-level Timestamps emptied, as they were before the server filled them in. */
export function withEmptyTimestamps(bytes: Uint8Array, names: readonly string[]): Uint8Array {
  if (names.length === 0) return bytes;
  const copy = Uint8Array.from(bytes);
  for (const e of elementsOf(copy)) if (e.type === TYPE_TIMESTAMP && names.includes(e.name)) e.value.fill(0);
  return copy;
}
