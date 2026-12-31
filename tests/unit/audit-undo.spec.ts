import { describe, it, expect } from 'vitest';
import { Double, serialize, Timestamp } from 'bson';
import { asStored } from '../../electron/mongo/storedDocument';
import {
  assertRestorable,
  assertUndoable,
  attachUndo,
  boundedCapture,
  captureSize,
  importDigest as digestOfBytes,
  matchesDigest,
  MAX_BULK_CAPTURE_DOCS,
  MAX_BULK_CAPTURE_BYTES,
  undoCaptureOf,
  type UndoCapture,
} from '../../electron/mongo/undo';
import { AppError } from '../../electron/errors';
import { undoFailureMessage, undoneMessage } from '../../src/utils/auditUndo';

function refusal(row: { reversible: number; undone_at: string | null; capture: UndoCapture | undefined }): string | null {
  try {
    assertUndoable(row);
    return null;
  } catch (err) {
    expect(err).toBeInstanceOf(AppError);
    return (err as AppError).code;
  }
}

describe('assertUndoable — refuses before anything is written', () => {
  const held = { reversible: 1, undone_at: null, capture: {} };

  it('lets a held, unused Pre-image through', () => {
    expect(refusal(held)).toBeNull();
  });

  it('refuses an entry that never kept a Pre-image', () => {
    expect(refusal({ reversible: 0, undone_at: null, capture: undefined })).toBe('AUDIT_NOT_REVERSIBLE');
  });

  it('refuses an entry already undone, even though its Pre-image is gone too', () => {
    expect(refusal({ ...held, undone_at: '2026-01-01T00:00:00.000Z', capture: undefined })).toBe('AUDIT_ALREADY_UNDONE');
  });

  it('refuses an entry whose Pre-image was swept', () => {
    expect(refusal({ ...held, capture: undefined })).toBe('AUDIT_UNDO_EXPIRED');
  });

  it('names what happened in the message, not only the code', () => {
    expect(() => assertUndoable({ ...held, capture: undefined })).toThrow("kept only for recent changes, and only until L'Atelier restarts");
    expect(() => assertUndoable({ ...held, reversible: 0 })).toThrow('Nothing was kept');
    expect(() => assertUndoable({ ...held, undone_at: 'x' })).toThrow('already been undone');
  });
});

describe('attachUndo / undoCaptureOf', () => {
  it('hands back the same result object, with the capture readable beside it', () => {
    const result = { deletedCount: 1 };
    const capture = { preImage: serialize({ _id: 1 }) };

    expect(attachUndo(result, capture)).toBe(result);
    expect(undoCaptureOf(result)).toBe(capture);
    expect(Object.keys(result)).toEqual(['deletedCount']);
  });

  it('finds nothing for a result that carried no capture, or for a non-object', () => {
    expect(undoCaptureOf({ deletedCount: 1 })).toBeUndefined();
    expect(undoCaptureOf(null)).toBeUndefined();
    expect(undoCaptureOf(undefined)).toBeUndefined();
    expect(undoCaptureOf('x')).toBeUndefined();
  });
});

describe('boundedCapture — X13 §5\'s bulk Pre-image ceiling', () => {
  const many = (n: number) => Array.from({ length: n }, () => new Uint8Array(5));

  it('keeps exactly MAX_BULK_CAPTURE_DOCS documents, and refuses one more', () => {
    const docs = many(MAX_BULK_CAPTURE_DOCS);
    expect(boundedCapture(docs)).toBe(docs);
    expect(boundedCapture(many(MAX_BULK_CAPTURE_DOCS + 1))).toBeNull();
  });

  it('keeps documents that add up to the byte ceiling, and refuses one byte more', () => {
    const docs = [new Uint8Array(MAX_BULK_CAPTURE_BYTES - 1), new Uint8Array(1)];
    expect(boundedCapture(docs)).toBe(docs);
    expect(boundedCapture([...docs, new Uint8Array(1)])).toBeNull();
  });
});

describe('captureSize — what an entry counts for in the store', () => {
  it('grows by exactly the length of every image it holds', () => {
    const [a, b, c, d, e] = [10, 20, 30, 40, 50].map((n) => new Uint8Array(n));
    const empty = captureSize({});
    expect(empty).toBeLessThan(100);
    expect(captureSize({ preImage: a, postImage: b, preImages: [c!], postImages: [d!], insertedDocs: [e!, a!] }) - empty).toBe(160);
  });

  it('counts the ids, digests and names', () => {
    const empty = captureSize({});
    expect(captureSize({ importedIds: ['x'.repeat(500)] }) - empty).toBeGreaterThanOrEqual(500);
    expect(captureSize({ digests: ['x'.repeat(500)] }) - empty).toBeGreaterThanOrEqual(500);
    expect(captureSize({ fromName: 'x'.repeat(500) }) - empty).toBe(500);
    expect(captureSize({ toName: 'x'.repeat(500) }) - empty).toBe(500);
  });
});

describe('assertRestorable', () => {
  // BSON's old `undefined` type, which nothing the driver writes can produce.
  const bad = Buffer.from('0800000006760000', 'hex');
  const good = serialize({ _id: 1 });

  it('lets a capture through when every image can be written back', () => {
    expect(() => assertRestorable({ preImage: good, postImages: [good] })).not.toThrow();
    expect(() => assertRestorable({ fromName: 'a', toName: 'b' })).not.toThrow();
  });

  it.each<UndoCapture>([
    { preImage: bad },
    { postImage: bad },
    { preImages: [good, bad] },
    { postImages: [bad] },
    { insertedDocs: [bad] },
  ])('refuses %j', (capture) => {
    expect(() => assertRestorable(capture)).toThrow('cannot be written back exactly');
  });
});

describe('importDigest — what import undo compares a landed document with', () => {
  const importDigest = (doc: object) => digestOfBytes(asStored(doc));

  it('is the same whether _id is written first (server order) or last (driver-appended)', () => {
    expect(importDigest({ _id: 1, name: 'alpha' })).toBe(importDigest({ name: 'alpha', _id: 1 }));
  });

  it('changes when a field value changes', () => {
    expect(importDigest({ _id: 1, name: 'alpha' })).not.toBe(importDigest({ _id: 1, name: 'beta' }));
  });

  it('is order-sensitive beyond _id', () => {
    expect(importDigest({ _id: 1, a: 1, b: 2 })).not.toBe(importDigest({ _id: 1, b: 2, a: 1 }));
  });

  it('hashes the stored form: a parsed integer past int32 matches the double the server reads back', () => {
    expect(importDigest({ _id: 1, at: 1700000000000 })).toBe(importDigest({ _id: 1, at: new Double(1700000000000) }));
  });

  it('matches the same bytes and no others', () => {
    const digest = importDigest({ _id: 1, a: 1 });
    expect(matchesDigest(asStored({ _id: 1, a: 1 }), digest)).toBe(true);
    expect(matchesDigest(asStored({ _id: 1, a: 2 }), digest)).toBe(false);
  });

  it('leaves out only a timestamp the server filled in', () => {
    const at = (t: number) => new Timestamp({ t, i: 1 });
    const empty = new Timestamp({ t: 0, i: 0 });
    const digest = importDigest({ _id: 1, at: empty, n: 1 });
    expect(matchesDigest(asStored({ _id: 1, at: at(5), n: 1 }), digest)).toBe(true);
    expect(matchesDigest(asStored({ _id: 1, at: at(5), n: 2 }), digest)).toBe(false);
    expect(matchesDigest(asStored({ _id: 1, at: 'edited', n: 1 }), digest)).toBe(false);
    expect(matchesDigest(asStored({ _id: 1, at: at(6) }), importDigest({ _id: 1, at: at(5) }))).toBe(false);
  });
});

describe('undoFailureMessage', () => {
  const err = (code: string, message = code) => ({ code, message });

  it.each([
    ['AUDIT_TARGET_CHANGED', /has changed since.*outside L'Atelier can't be unwound from here/],
    ['AUDIT_ALREADY_UNDONE', /^This change has already been undone\.$/],
    ['AUDIT_UNDO_EXPIRED', /^This change can't be undone any more — earlier versions are kept only for recent changes, and only until L'Atelier restarts\.$/],
    ['AUDIT_NOT_REVERSIBLE', /^This change can't be undone/],
    ['CONFLICT', /same _id exists again/],
  ])('explains %s in words', (code, text) => {
    expect(undoFailureMessage(err(code))).toMatch(text);
  });

  it('falls back to the error message for any other failure', () => {
    expect(undoFailureMessage(err('READ_ONLY', 'Connection "prod" is read-only.'))).toBe(
      'Connection "prod" is read-only.',
    );
  });

  it('falls back to a generic line when there is no usable message', () => {
    expect(undoFailureMessage(undefined)).toBe('Undo failed');
    expect(undoFailureMessage({ message: 'no code' })).toBe('no code');
  });
});

describe('undoneMessage', () => {
  it('counts what came back', () => {
    expect(undoneMessage({ restored: 1, skipped: 0 })).toBe('Restored 1 document');
    expect(undoneMessage({ restored: 3, skipped: 0 })).toBe('Restored 3 documents');
  });

  it('names a partial restore honestly (X13 §6: "restored 47 of 50, 3 already exist")', () => {
    expect(undoneMessage({ restored: 2, skipped: 1 })).toBe('Restored 2 of 3 documents (1 skipped)');
  });

  it('uses the singular only when the total is exactly one document', () => {
    expect(undoneMessage({ restored: 0, skipped: 1 })).toBe('Restored 0 of 1 document (1 skipped)');
    expect(undoneMessage({ restored: 1, skipped: 1 })).toBe('Restored 1 of 2 documents (1 skipped)');
  });
});
