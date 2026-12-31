import { createHash } from 'node:crypto';
import { calculateObjectSize } from 'bson';
import { SystemError } from '../errors.ts';
import { documentFrom, serverClockFields, withEmptyTimestamps } from './storedDocument.ts';

/**
 * What a write kept so it can be undone. Documents are held as the BSON bytes
 * the server stores: text loses the difference between a plain object and the
 * Extended JSON value it is spelled like, and a JS object loses the order of
 * integer-like field names. Single-document ops use
 * `preImage`/`postImage` (`postImage` is what the write left behind, which
 * Undo compares against before putting `preImage` back); bulk ops use the
 * plural arrays, paired by index; `insertMany` keeps the documents it
 * inserted (`asStored`) — the Node driver assigns `_id` onto each input
 * document in place unless `forceServerObjectId` is set (neither `insertMany`
 * call sets it), so they hold the ids after the write with no second read;
 * `collectionRename` keeps the two names; `import` keeps only ids plus a
 * per-document digest (X13 §5's option (b)) — a full-body capture like
 * `insertedDocs` would be tens of MB at the ~10,000-document ceiling `import`
 * needs, well past `insertMany`'s ≤1000/≤1MB bulk capture.
 */
export interface UndoCapture {
  preImage?: Uint8Array;
  postImage?: Uint8Array;
  preImages?: Uint8Array[];
  postImages?: Uint8Array[];
  insertedDocs?: Uint8Array[];
  /** `import` only, paired by index with `digests`. */
  importedIds?: unknown[];
  /** `import` only — `importDigest` of each landed document. */
  digests?: string[];
  fromName?: string;
  toName?: string;
}

/** X13 §5: an import capture never keeps more ids/digests than this. */
export const MAX_IMPORT_CAPTURE_DOCS = 10_000;

/**
 * The per-document digest an import capture keeps, of the bytes `asStored`
 * gives. The fields the server fills in are named beside the hash, so
 * `matchesDigest` can leave their value out.
 */
export function importDigest(stored: Uint8Array): string {
  return digestWithout(stored, serverClockFields(stored));
}

function digestWithout(bytes: Uint8Array, clockFields: string[]): string {
  const hash = createHash('sha256').update(withEmptyTimestamps(bytes, clockFields)).digest('hex');
  return JSON.stringify([hash, ...clockFields]);
}

/** Whether a document read back is still the one `digest` was taken of. */
export function matchesDigest(current: Uint8Array, digest: string): boolean {
  const [, ...clockFields] = JSON.parse(digest) as string[];
  return digestWithout(current, clockFields) === digest;
}

/** X13 §5: a bulk Pre-image capture never holds more than this many documents… */
export const MAX_BULK_CAPTURE_DOCS = 1000;
/** …nor more than this many BSON bytes. */
export const MAX_BULK_CAPTURE_BYTES = 1_048_576;

/**
 * Bounds a bulk Pre-image capture (X13 §5): breach either ceiling and nothing
 * is kept — the Operation still runs, only without an Undo, and no partial
 * capture is ever stored. `docs` should be read with a `limit` one past
 * `MAX_BULK_CAPTURE_DOCS` so the doc-count ceiling can be detected without
 * reading an unbounded result set first.
 */
export function boundedCapture(docs: Uint8Array[]): Uint8Array[] | null {
  if (docs.length > MAX_BULK_CAPTURE_DOCS) return null;
  return totalLength(docs) > MAX_BULK_CAPTURE_BYTES ? null : docs;
}

const totalLength = (docs: Uint8Array[]): number => docs.reduce((sum, d) => sum + d.length, 0);

function imagesOf(c: UndoCapture): Uint8Array[] {
  const single = [c.preImage, c.postImage].filter((d) => d !== undefined);
  return [...single, ...(c.preImages ?? []), ...(c.postImages ?? []), ...(c.insertedDocs ?? [])];
}

/** What holding `capture` costs in memory, for `UndoStore`'s total. */
export function captureSize(capture: UndoCapture): number {
  const { importedIds = [], digests = [], fromName = '', toName = '' } = capture;
  return totalLength(imagesOf(capture)) + calculateObjectSize({ importedIds, digests, fromName, toName });
}

/** Throws when an image could not be written back or compared exactly, so an Undo that would fail is never offered. */
export function assertRestorable(capture: UndoCapture): void {
  for (const bytes of imagesOf(capture)) documentFrom(bytes);
}

// Keyed by the result object a service returns, which is the same object the
// router hands the audit sink as the envelope's data. The Pre-image rides next
// to the result instead of inside it, so it can never cross IPC.
const captures = new WeakMap<object, UndoCapture>();

export function attachUndo<T extends object>(result: T, capture: UndoCapture): T {
  captures.set(result, capture);
  return result;
}

// `WeakMap#get` answers undefined for a primitive rather than throwing.
export function undoCaptureOf(result: unknown): UndoCapture | undefined {
  return captures.get(result as object);
}

/**
 * Refuses an Undo before anything is written (X13 §6). `reversible` records
 * whether a Pre-image was ever captured and never changes afterwards; a
 * Pre-image lives in memory only, so `capture` (read from the store) is absent
 * once L'Atelier has restarted, which is how an expired entry stays
 * distinguishable from one that was never reversible.
 */
export function assertUndoable(row: {
  reversible: number;
  undone_at: string | null;
  capture: UndoCapture | undefined;
}): asserts row is { reversible: number; undone_at: null; capture: UndoCapture } {
  if (row.reversible !== 1) {
    throw new SystemError('AUDIT_NOT_REVERSIBLE', 'Nothing was kept that could undo this change.');
  }
  if (row.undone_at !== null) {
    throw new SystemError('AUDIT_ALREADY_UNDONE', 'This change has already been undone.');
  }
  if (row.capture === undefined) {
    throw new SystemError('AUDIT_UNDO_EXPIRED', "This change can't be undone any more — earlier versions are kept only for recent changes, and only until L'Atelier restarts.");
  }
}
