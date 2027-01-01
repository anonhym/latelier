import type { LiveBatch, LiveChange, LiveEnd, LiveOp } from '@shared/types';
import type { ChangeStreamDocument, Document } from 'mongodb';
import { ejsonStringify } from './ejson.ts';

/** Past this much text a change keeps only its kind and `_id`. */
export const MAX_CHANGE_CHARS = 1_000_000;
/** What waits between two batches; past either, the oldest are dropped and counted. */
export const MAX_BATCH_CHANGES = 500;
export const MAX_BATCH_CHARS = 8_000_000;
export const BATCH_INTERVAL_MS = 100;

const OPS: ReadonlySet<string> = new Set<LiveOp>(['insert', 'update', 'replace', 'delete']);

/** The event as the feed shows it, or null for one that is not about a document. */
export function toLiveChange(event: ChangeStreamDocument, seq: number, now: Date): LiveChange | null {
  if (!OPS.has(event.operationType)) return null;
  const e = event as unknown as {
    operationType: LiveOp;
    wallTime?: Date;
    documentKey: Document;
    fullDocument?: Document | null;
    updateDescription?: {
      updatedFields?: Document;
      removedFields?: string[];
      truncatedArrays?: { field: string; newSize: unknown }[];
    };
  };
  const base: LiveChange = {
    seq,
    op: e.operationType,
    at: (e.wallTime ?? now).toISOString(),
    idJson: ejsonStringify(e.documentKey._id),
  };
  const full: LiveChange = { ...base };
  if (e.fullDocument) full.documentJson = ejsonStringify(e.fullDocument);
  const update = e.updateDescription;
  if (update) {
    full.setJson = ejsonStringify(update.updatedFields ?? {});
    full.removed = update.removedFields ?? [];
    // Numbers come as BSON types here, since values are read unpromoted.
    full.truncated = (update.truncatedArrays ?? []).map((t) => ({ field: t.field, newSize: Number(t.newSize) }));
  }
  return sizeOf(full) > MAX_CHANGE_CHARS ? { ...base, tooLarge: true } : full;
}

/** Everything whose length the data decides, field names included: an update can remove thousands of them. */
function sizeOf(c: LiveChange): number {
  const names = [...(c.removed ?? []), ...(c.truncated ?? []).map((t) => t.field)];
  return names.reduce((sum, name) => sum + name.length, c.idJson.length + (c.documentJson?.length ?? 0) + (c.setJson?.length ?? 0));
}

/**
 * Holds a stream's changes and hands them over in batches, at most one every
 * `BATCH_INTERVAL_MS` and never over the two limits, so a burst costs the
 * oldest changes rather than memory or a frozen window.
 */
export class LiveBatcher {
  private held: LiveChange[] = [];
  private chars = 0;
  private skipped = 0;
  private timer: NodeJS.Timeout | null = null;
  private closed = false;
  private readonly streamId: string;
  private readonly emit: (batch: LiveBatch) => void;

  constructor(streamId: string, emit: (batch: LiveBatch) => void) {
    this.streamId = streamId;
    this.emit = emit;
  }

  push(change: LiveChange): void {
    if (this.closed) return;
    this.held.push(change);
    this.chars += sizeOf(change);
    while (this.held.length > MAX_BATCH_CHANGES || this.chars > MAX_BATCH_CHARS) {
      this.chars -= sizeOf(this.held.shift()!);
      this.skipped += 1;
    }
    this.timer ??= setTimeout(() => this.flush(), BATCH_INTERVAL_MS);
  }

  /** Ends the feed. With a reason, what is held goes out with it; without, the user asked and nothing more is sent. */
  close(end?: LiveEnd): void {
    if (this.closed) return;
    this.closed = true;
    if (end) this.flush(end);
    else if (this.timer) clearTimeout(this.timer);
  }

  private flush(end?: LiveEnd): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const batch: LiveBatch = { streamId: this.streamId, changes: this.held, skipped: this.skipped, ...(end ? { end } : {}) };
    this.held = [];
    this.chars = 0;
    this.skipped = 0;
    this.emit(batch);
  }
}
