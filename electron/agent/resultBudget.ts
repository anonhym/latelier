import { SystemError } from '../errors.ts';
import { ejsonStringifyRelaxed } from '../mongo/ejson.ts';
import { LIMITS } from './findOptions.ts';

/** X27 §9.2: at most 1 MiB of serialised Relaxed EJSON per response. */
export const MAX_RESPONSE_BYTES = 1_048_576;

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
  const maxBytes = options.maxBytes ?? MAX_RESPONSE_BYTES;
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
function sizeReasons(result: SizedResult, noun: 'document' | 'value'): string[] {
  const omitted = result.omitted ?? 0;
  const stopped = result.stoppedAtSize ?? (result.appliedLimits.includes('bytes') && omitted === 0);
  const reasons: string[] = [];
  if (stopped) reasons.push(`stopped at the ${MAX_RESPONSE_BYTES / 1024 / 1024} MiB size limit`);
  if (omitted > 0) {
    reasons.push(`${omitted} ${noun}${omitted === 1 ? '' : 's'} over ${MAX_RESPONSE_BYTES / 1024 / 1024} MiB ${omitted === 1 ? 'was' : 'were'} replaced by a stub (_latelierOmitted)`);
  }
  return reasons;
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
 * The sentence after the envelope: how many documents came back, and why it
 * stopped when it did. A result cut at its limit also says how to ask for the
 * next page (X27 §17.4); one cut by size alone does not.
 */
export function describeResult(result: SizedResult, limit: number, next?: NextPage): string {
  const noun = result.count === 1 ? 'document' : 'documents';
  const reasons: string[] = [];
  if (result.appliedLimits.includes('limit')) {
    reasons.push(`stopped at the limit of ${limit} documents, so more exist`);
  }
  reasons.push(...sizeReasons(result, 'document'));
  if (reasons.length === 0) return `Returned ${result.count} ${noun}.`;
  const head = `Returned ${result.count} ${noun}; ${reasons.join(' and ')}.`;
  return next !== undefined && result.appliedLimits.includes('limit') ? `${head} ${nextPageHint(next, result.count)}` : head;
}

/**
 * The sentence after the envelope for a list of distinct values: how many came
 * back, and why it stopped when it did. Callers hand over every value the
 * server sent, so a result cut at its limit means more exist.
 */
export function describeValues(result: SizedResult, limit: number): string {
  const noun = result.count === 1 ? 'distinct value' : 'distinct values';
  const reasons: string[] = [];
  if (result.appliedLimits.includes('limit')) reasons.push(`stopped at the limit of ${limit}, so more exist`);
  reasons.push(...sizeReasons(result, 'value'));
  const head = `Returned ${result.count} ${noun}`;
  return reasons.length === 0 ? `${head}.` : `${head}; ${reasons.join(' and ')}.`;
}
