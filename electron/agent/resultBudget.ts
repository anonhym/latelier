import { SystemError } from '../errors.ts';
import { ejsonStringifyRelaxed } from '../mongo/ejson.ts';
import { LIMITS } from './findOptions.ts';

/**
 * X27 §9.2: the serialised Relaxed EJSON of a response is at most this many
 * bytes unless the call asks for more. Relaxed EJSON runs 3 to 4 bytes per
 * token, so 64 KiB is 16,000 to 22,000 tokens: under the 25,000 a host such as
 * Claude Code takes of one tool output, with room for the lines around it.
 */
export const DEFAULT_RESPONSE_BYTES = 65_536;

/** The most a call may ask for (`maxKiB` on `find` and `aggregate`), and what a single-item answer such as a plan or a schema gets. */
export const MAX_OPT_IN_BYTES = 1_048_576;

const KIB = 1_024;
const MIB = KIB * KIB;

/** A byte budget as an Agent reads it: "64 KiB" below 1 MiB, "1 MiB" at it. */
export function formatBudget(bytes: number): string {
  if (bytes >= MIB && bytes % MIB === 0) return `${bytes / MIB} MiB`;
  return `${bytes / KIB} KiB`;
}

/** The byte budget of a call: `maxKiB` when it gave one, else the default. */
export function budgetBytes(maxKiB: number | undefined): number {
  return maxKiB === undefined ? DEFAULT_RESPONSE_BYTES : maxKiB * KIB;
}

/** An `_id` longer than this is left out of an oversize stub, so the stub stays small whatever the document was. */
const MAX_STUB_ID_BYTES = 1_024;

export type AppliedLimit = 'limit' | 'bytes';

export interface BudgetResult {
  /** A JSON array of Relaxed EJSON documents, at most `maxBytes` long. */
  json: string;
  /** Documents in `json`, stubs included. */
  count: number;
  bytes: number;
  truncated: boolean;
  appliedLimits: AppliedLimit[];
  /** Items over the whole budget that were replaced by a stub: they were sent, cut, and reading went on. */
  omitted: number;
  /** Reading stopped because the next item did not fit the byte budget. */
  stoppedAtSize: boolean;
}

export interface BudgetOptions {
  /** Documents to return. Callers read `limit + 1` from the cursor, so a document past the limit means more exist. */
  limit: number;
  maxBytes?: number;
}

function encode(doc: unknown): string {
  const json = ejsonStringifyRelaxed(doc);
  // `undefined` is what EJSON returns for a value it cannot serialise.
  if (json === undefined) throw new SystemError('INTERNAL', 'a document could not be serialised');
  return json;
}

/** What replaces one document too large to send alone: its `_id` and its size. */
function stubFor(doc: unknown, bytes: number): string {
  const omitted = `"_latelierOmitted":{"bytes":${bytes}}`;
  const id = (doc as { _id?: unknown } | null)?._id;
  if (id === undefined) return `{${omitted}}`;
  const idJson = ejsonStringifyRelaxed(id);
  if (idJson === undefined || Buffer.byteLength(idJson) > MAX_STUB_ID_BYTES) return `{${omitted}}`;
  return `{"_id":${idJson},${omitted}}`;
}

/**
 * Takes documents from a cursor (or any iterable) while they fit (X27 §9.2).
 * Iteration stops, and a cursor is closed by the `for await` that ends, at
 * whichever comes first: the document limit, or the next document not fitting
 * the byte budget. A single document larger than the whole budget becomes a
 * stub, so one huge document cannot hide the ones after it.
 */
export async function takeWithinBudget(
  source: AsyncIterable<unknown> | Iterable<unknown>,
  options: BudgetOptions,
): Promise<BudgetResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_RESPONSE_BYTES;
  const pieces: string[] = [];
  // The brackets, then one comma between every two pieces.
  let bytes = 2;
  let hitLimit = false;
  let hitBytes = false;
  let omitted = 0;

  for await (const doc of source) {
    if (pieces.length >= options.limit) {
      hitLimit = true;
      break;
    }
    let piece = encode(doc);
    let size = Buffer.byteLength(piece);
    const oversize = size + 2 > maxBytes;
    if (oversize) {
      piece = stubFor(doc, size);
      size = Buffer.byteLength(piece);
    }
    const added = size + (pieces.length === 0 ? 0 : 1);
    if (bytes + added > maxBytes) {
      hitBytes = true;
      break;
    }
    pieces.push(piece);
    bytes += added;
    if (oversize) omitted += 1;
  }

  // A stub is a cut, so it counts as `bytes` too; one dropped to fit the budget was not sent and is only the stop.
  const appliedLimits: AppliedLimit[] = [];
  if (hitLimit) appliedLimits.push('limit');
  if (hitBytes || omitted > 0) appliedLimits.push('bytes');
  return {
    json: `[${pieces.join(',')}]`,
    count: pieces.length,
    bytes,
    truncated: appliedLimits.length > 0,
    appliedLimits,
    omitted,
    stoppedAtSize: hitBytes,
  };
}

/** What `describeResult` and `describeValues` read of a budget result; the size fields default to what `appliedLimits` alone says. */
export type SizedResult = Pick<BudgetResult, 'count' | 'appliedLimits'> & Partial<Pick<BudgetResult, 'omitted' | 'stoppedAtSize'>>;

/**
 * The size part of the note. An item over the whole budget is replaced by a
 * stub and reading goes on, so it is not "stopped at the size limit": the note
 * says which item was replaced.
 */
function sizeReasons(result: SizedResult, noun: 'document' | 'value', maxBytes: number): { reasons: string[]; stopped: boolean } {
  const omitted = result.omitted ?? 0;
  const stopped = result.stoppedAtSize ?? (result.appliedLimits.includes('bytes') && omitted === 0);
  const budget = formatBudget(maxBytes);
  const reasons: string[] = [];
  if (stopped) reasons.push(`Stopped at the ${budget} size limit.`);
  if (omitted > 0) {
    reasons.push(`${omitted} ${noun}${omitted === 1 ? '' : 's'} over ${budget} ${omitted === 1 ? 'was' : 'were'} replaced by a stub (_latelierOmitted).`);
  }
  return { reasons, stopped };
}

/** Where a cut result's next page starts: a `find` pages by `skip`, an `aggregate` by its own `$skip` or an `_id` filter. */
export type NextPage = { skip: number } | 'aggregate';

function nextPageHint(next: NextPage, count: number): string {
  if (next === 'aggregate') return 'For the next page, add $skip, or a $match on _id greater than the last _id.';
  const nextSkip = next.skip + count;
  if (nextSkip > LIMITS.skip) {
    return `skip stops at ${LIMITS.skip}: sort on _id and filter on _id greater than the last _id returned for later pages.`;
  }
  return `Call again with skip: ${nextSkip} for the next page.`;
}

/**
 * The note for a result of documents: why it stopped when it did, or null when
 * nothing was cut (the `Returned` line says how many came back, X27 §9.3). A
 * result cut at its limit, or by size, also says how to ask for the next page (X27 §17.4);
 * one cut by size also says that `maxKiB` raises the budget while it is below the
 * most a call may ask for.
 */
export function describeResult(result: SizedResult, limit: number, maxBytes: number, next?: NextPage): string | null {
  const reasons: string[] = [];
  if (result.appliedLimits.includes('limit')) {
    reasons.push(`Stopped at the limit of ${limit} documents, so more exist.`);
    if (next !== undefined) reasons.push(nextPageHint(next, result.count));
  }
  const sizeCut = sizeReasons(result, 'document', maxBytes);
  reasons.push(...sizeCut.reasons);
  // A cut by size alone leaves documents unread just as a cut by count does, so it gets the same way on.
  if (sizeCut.stopped && !result.appliedLimits.includes('limit') && next !== undefined) reasons.push(nextPageHint(next, result.count));
  if (sizeCut.reasons.length > 0 && maxBytes < MAX_OPT_IN_BYTES) {
    reasons.push(`Pass maxKiB (at most ${MAX_OPT_IN_BYTES / KIB}) to read more in one call.`);
  }
  return reasons.length === 0 ? null : reasons.join(' ');
}

/**
 * The note for a list of distinct values, or null when nothing was cut.
 * Callers hand over every value the server sent, so a result cut at its limit
 * means more exist.
 */
export function describeValues(result: SizedResult, limit: number, maxBytes: number): string | null {
  const reasons: string[] = [];
  if (result.appliedLimits.includes('limit')) reasons.push(`Stopped at the limit of ${limit}, so more exist.`);
  reasons.push(...sizeReasons(result, 'value', maxBytes).reasons);
  return reasons.length === 0 ? null : reasons.join(' ');
}
