import { calculateObjectSize } from 'bson';
import type { AbstractCursor, Collection, Document, Filter } from 'mongodb';
import { usesMatchForbidden } from '../mongo/countMatches.ts';
import { reviveEjsonDocument } from '../mongo/ejson.ts';
import { EXACT_BSON } from '../mongo/storedDocument.ts';
import type { AgentLease } from './AgentGate.ts';
import { joinNotes, wrap } from './envelope.ts';
import { AgentToolError, invalidInput } from './errorMap.ts';
import { redactExplain } from './explainRedact.ts';
import { COLL_STATS_PIPELINE, foldCollStats, type CollectionStats } from './collectionStats.ts';
import {
  assertDistinctField,
  guardFilterShape,
  guardPipeline,
  type AggregateInput,
  type CollectionSchemaInput,
  type CollectionStatsInput,
  type CountInput,
  type DistinctInput,
  type ExplainAggregateInput,
  type ExplainFindInput,
  type FindInput,
  type ListCollectionsInput,
  type ListDatabasesInput,
  type ListIndexesInput,
  type ServerInfoInput,
} from './findOptions.ts';
import { assertTargetAllowed, cutName, visibleCollections, visibleDatabaseNames } from './namespaceGuard.ts';
import {
  budgetBytes,
  DEFAULT_RESPONSE_BYTES,
  describeResult,
  describeValues,
  formatBudget,
  MAX_OPT_IN_BYTES,
  takeWithinBudget,
  type AppliedLimit,
  type NextPage,
} from './resultBudget.ts';
import { SchemaAccumulator, type SchemaResult } from './schemaInfer.ts';
import { pickBuildInfo, readTopology, topologyKind } from './serverInfo.ts';
import type { ToolContext, ToolOutcome } from './tools.ts';

/** The server's code for a namespace that does not exist. */
const NAMESPACE_NOT_FOUND = 26;

function isNamespaceNotFound(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === NAMESPACE_NOT_FOUND;
}

/** X27 §6.4: on every command an Agent runs. */
export const AGENT_COMMENT = 'latelier-agent';
export const AGENT_MAX_TIME_MS = 10_000;

export const readOptions = { maxTimeMS: AGENT_MAX_TIME_MS, comment: AGENT_COMMENT } as const;

/** Revives the Extended JSON an Agent sent, once the guards have read it as plain JSON. */
export function revive(value: unknown, field: string): Document {
  try {
    return reviveEjsonDocument<Document>(value, field);
  } catch (err) {
    // The parser's message can quote the value; the Agent gets a fixed one.
    throw invalidInput(field, 'is not valid Extended JSON', 'An Extended JSON object such as {"_id": {"$oid": "..."}} is accepted', { cause: err });
  }
}

/** Every document the cursor yields is checked against the gates before anything serialises it (X27 §10). */
export async function* checked(cursor: AsyncIterable<Document>, assertStill: () => void): AsyncGenerator<Document> {
  for await (const doc of cursor) {
    assertStill();
    yield doc;
  }
}

/**
 * Runs `fn` on an admitted operation and always frees its slot. Whatever the
 * driver throws once the operation was aborted (revoked, cancelled by the
 * client, transport closed) is CANCELLED: a closed client or an aborted
 * cursor says nothing the Agent should read as a database fault.
 */
export async function withLease<T>(
  input: { connectionId: string },
  ctx: ToolContext,
  fn: (lease: AgentLease) => Promise<T>,
): Promise<T> {
  const lease = await ctx.gate.acquire(input.connectionId, ctx.session, ctx.signal);
  try {
    const result = await fn(lease);
    // `fn` may await cleanup (closing a cursor) after its own last check: a revocation in that window must not let the buffered result out.
    lease.assertStill();
    return result;
  } catch (err) {
    if (lease.signal.aborted && !(err instanceof AgentToolError)) throw lease.stopReason(err);
    throw err;
  } finally {
    lease.release();
  }
}

/** Closing is cleanup: a failure is logged by class and never replaces the result or the error that is already on its way. */
export async function closeQuietly(cursor: AbstractCursor<Document>, ctx: ToolContext): Promise<void> {
  await cursor.close().catch((err: unknown) => {
    ctx.log.warn('agent', 'closing an Agent cursor failed', { errName: err instanceof Error ? err.name : typeof err });
  });
}

/** What an empty answer says when the collection it read does not exist (X27 §17.4). Never names the namespace. */
export const MISSING_COLLECTION_NOTE = 'No collection named this exists in this database; list_collections shows those that do.';
/** What an empty `list_collections` says. */
export const EMPTY_DATABASE_NOTE = 'This database has no collections, or does not exist; list_databases shows those that do.';

/**
 * One `listCollections` filtered to the collection's name, on the lease the
 * read ran on, so it is under the same gates and limits: the note to add to an
 * empty answer, or null when the collection exists (a view counts).
 */
export async function missingCollectionNote(
  lease: AgentLease,
  ctx: ToolContext,
  database: string,
  collection: string,
): Promise<string | null> {
  let found: Document[];
  try {
    found = await lease.client
      .db(database)
      .listCollections({ name: collection }, { ...readOptions, nameOnly: true, authorizedCollections: true, signal: lease.signal })
      .toArray();
    lease.assertStill();
  } catch (err) {
    // A stop ends the call; the probe merely failing must not turn a valid empty answer into an error.
    if (lease.signal.aborted || err instanceof AgentToolError) throw err;
    ctx.log.debug?.('agent', 'the missing-collection probe failed', { errName: err instanceof Error ? err.name : typeof err });
    return null;
  }
  return found.length === 0 ? MISSING_COLLECTION_NOTE : null;
}

async function collect(
  cursor: AbstractCursor<Document>,
  lease: AgentLease,
  limit: number,
  maxBytes: number,
  ctx: ToolContext,
  target: { database: string; collection: string; next: NextPage },
): Promise<ToolOutcome> {
  try {
    const result = await takeWithinBudget(checked(cursor, lease.assertStill), { limit, maxBytes });
    lease.assertStill();
    const missing = result.count === 0 ? await missingCollectionNote(lease, ctx, target.database, target.collection) : null;
    return {
      text: wrap(result.json, { truncationNote: joinNotes(describeResult(result, limit, maxBytes, target.next), missing) }),
      count: result.count,
      truncated: result.truncated,
      appliedLimits: result.appliedLimits,
    };
  } finally {
    await closeQuietly(cursor, ctx);
  }
}

export async function runFind(input: FindInput, ctx: ToolContext): Promise<ToolOutcome> {
  guardFilterShape(input);
  const filter = input.filter === undefined ? {} : revive(input.filter, 'filter');
  const projection = input.projection === undefined ? undefined : revive(input.projection, 'projection');
  const sort = input.sort === undefined ? undefined : revive(input.sort, 'sort');
  return withLease(input, ctx, (lease) => {
    // One past the limit, so a full page can say whether more exist.
    const cursor = lease.client
      .db(input.database)
      .collection(input.collection)
      .find(filter, {
        ...readOptions,
        ...(projection === undefined ? {} : { projection }),
        ...(sort === undefined ? {} : { sort }),
        skip: input.skip,
        limit: input.limit + 1,
        allowDiskUse: false,
        signal: lease.signal,
      });
    return collect(cursor, lease, input.limit, budgetBytes(input.maxKiB), ctx, {
      database: input.database,
      collection: input.collection,
      next: { skip: input.skip },
    });
  });
}

/**
 * A read as a command, where the `Collection` method cannot carry what the call needs.
 *
 * `Db.command` inherits nothing, so the Connection's read preference and read
 * concern are handed over; otherwise it could read another member than `find`.
 */
function readCommand(lease: AgentLease, collection: Collection, command: Document): Promise<Document> {
  const { readConcern, readPreference } = collection;
  return lease.client
    .db(collection.dbName)
    .command({ ...command, ...readOptions, ...(readConcern ? { readConcern } : {}) }, { signal: lease.signal, readPreference });
}

/**
 * Counts a filter holding `$near` or `$nearSphere`, which `find` takes and an
 * aggregation's `$match` refuses: the `count` command matches as `find` does.
 *
 * The command, not `Collection.count`, which drops `comment` (driver 7.7).
 * `count` has no `allowDiskUse` to turn off.
 */
async function countAsFind(lease: AgentLease, collection: Collection, filter: Filter<Document>): Promise<number> {
  const reply = await readCommand(lease, collection, { count: collection.collectionName, query: filter });
  return reply.n as number;
}

export async function runCount(input: CountInput, ctx: ToolContext): Promise<ToolOutcome> {
  guardFilterShape(input);
  // `{}` matches everything, exactly as no filter does, so it gets the same free answer from the collection's metadata.
  const filter =
    input.filter === undefined || Object.keys(input.filter).length === 0
      ? undefined
      : (revive(input.filter, 'filter') as Filter<Document>);
  return withLease(input, ctx, async (lease) => {
    const collection = lease.client.db(input.database).collection(input.collection);
    const options = { ...readOptions, signal: lease.signal };
    // No filter: the collection's own metadata, which costs nothing and says so.
    const estimate = filter === undefined;
    let total: number;
    if (estimate) total = await collection.estimatedDocumentCount(options);
    else if (usesMatchForbidden(filter)) total = await countAsFind(lease, collection, filter);
    // `countDocuments` is an aggregation underneath: it takes the same no-spill rule as every other.
    else total = await collection.countDocuments(filter, { ...options, allowDiskUse: false });
    lease.assertStill();
    const missing = total === 0 ? await missingCollectionNote(lease, ctx, input.database, input.collection) : null;
    return { text: wrap(JSON.stringify({ count: total, estimate }), { truncationNote: missing ?? undefined }), count: total, returned: 1, estimate };
  });
}

export async function runAggregate(input: AggregateInput, ctx: ToolContext): Promise<ToolOutcome> {
  guardPipeline(input);
  const stages = input.pipeline.map((stage, index) => revive(stage, `pipeline[${index}]`));
  return withLease(input, ctx, (lease) => {
    // The cap is the server's job, not ours to apply after the fact: the extra $limit stops the cursor at one past the limit.
    const cursor = lease.client
      .db(input.database)
      .collection(input.collection)
      .aggregate([...stages, { $limit: input.limit + 1 }], {
        ...readOptions,
        allowDiskUse: false,
        signal: lease.signal,
      });
    return collect(cursor, lease, input.limit, budgetBytes(input.maxKiB), ctx, {
      database: input.database,
      collection: input.collection,
      next: 'aggregate',
    });
  });
}

/** Listings are bounded like documents are: by count, then by bytes. */
export const LISTING_LIMIT = 5_000;
/** `collection_schema` reads at most this many bytes of sampled documents, whatever `sampleSize` says. */
export const MAX_SAMPLE_BYTES = 32 * 1024 * 1024;

/** Why a listing stopped when it did (what the `Returned` line cannot say), or null when it was not cut. */
export function listingNote(applied: readonly AppliedLimit[], maxBytes: number = DEFAULT_RESPONSE_BYTES): string | null {
  const reasons: string[] = [];
  if (applied.includes('limit')) reasons.push(`Stopped at ${LISTING_LIMIT} entries, so more exist.`);
  if (applied.includes('bytes')) reasons.push(`Stopped at the ${formatBudget(maxBytes)} size limit.`);
  return reasons.length === 0 ? null : reasons.join(' ');
}

/**
 * The outcome of a tool that returns a list: the items inside the envelope,
 * cut by count then by bytes (64 KiB unless `maxBytes` says otherwise), the
 * cut stated first. A new listing tool builds on this rather than on `wrap`.
 */
export async function listingOutcome(items: readonly unknown[], note: string | null = null, maxBytes?: number): Promise<ToolOutcome> {
  const result = await takeWithinBudget(items, { limit: LISTING_LIMIT, maxBytes });
  return {
    text: wrap(result.json, { truncationNote: joinNotes(listingNote(result.appliedLimits, maxBytes), note) }),
    count: result.count,
    truncated: result.truncated,
    appliedLimits: result.appliedLimits,
  };
}

/** The databases an Agent may read on an admitted Connection. */
export async function visibleDatabases(lease: AgentLease): Promise<string[]> {
  // The command, not `Admin.listDatabases`, which takes no abort signal.
  const reply = await lease.client
    .db('admin')
    .command(
      { listDatabases: 1, nameOnly: true, authorizedDatabases: true, maxTimeMS: AGENT_MAX_TIME_MS, comment: AGENT_COMMENT },
      { signal: lease.signal },
    );
  lease.assertStill();
  const databases = (reply as { databases?: Array<{ name: string }> }).databases ?? [];
  return visibleDatabaseNames(databases.map((d) => d.name));
}

export function runListDatabases(input: ListDatabasesInput, ctx: ToolContext): Promise<ToolOutcome> {
  return withLease(input, ctx, async (lease) =>
    listingOutcome(await visibleDatabases(lease)),
  );
}

export function runListCollections(input: ListCollectionsInput, ctx: ToolContext): Promise<ToolOutcome> {
  assertTargetAllowed(input.database);
  return withLease(input, ctx, async (lease) => {
    const rows = await lease.client
      .db(input.database)
      .listCollections({}, { ...readOptions, nameOnly: true, authorizedCollections: true, signal: lease.signal })
      .toArray();
    lease.assertStill();
    const visible = visibleCollections(rows);
    return listingOutcome(visible, visible.length === 0 ? EMPTY_DATABASE_NOTE : null);
  });
}

/**
 * A collection's index catalogue, names cut. `listIndexes` reads the catalogue: it never runs `$indexStats`, which is refused as a stage.
 * It cannot be handed `lease.signal`: `ListIndexesOptions` (driver 7.7) has no `signal`, and the type
 * refuses it. A revocation still ends the call, by closing the agent client under it (the gate does that
 * on every revocation), and `assertStill` below discards whatever arrived late. `maxTimeMS` bounds it.
 * A collection that does not exist has no indexes: `missing` says so, instead of an error.
 */
export async function readIndexes(
  lease: AgentLease,
  database: string,
  collection: string,
): Promise<{ indexes: Document[]; missing: boolean }> {
  let rows: Document[];
  try {
    rows = await lease.client.db(database).collection(collection).listIndexes(readOptions).toArray();
  } catch (err) {
    if (lease.signal.aborted || !isNamespaceNotFound(err)) throw err;
    lease.assertStill();
    return { indexes: [], missing: true };
  }
  lease.assertStill();
  return { indexes: rows.map((row) => ({ ...row, name: typeof row.name === 'string' ? cutName(row.name) : row.name })), missing: false };
}

export function runListIndexes(input: ListIndexesInput, ctx: ToolContext): Promise<ToolOutcome> {
  assertTargetAllowed(input.database, input.collection);
  return withLease(input, ctx, async (lease) => {
    const { indexes, missing } = await readIndexes(lease, input.database, input.collection);
    return listingOutcome(indexes, missing ? MISSING_COLLECTION_NOTE : null);
  });
}

/**
 * One `$sample` read through the agent client, folded into a schema. A failed
 * read is thrown, never an empty sample: an empty schema would read as an
 * empty collection. `cutByBytes` is set when the sample hit its size limit.
 */
export async function sampleSchema(
  lease: AgentLease,
  ctx: ToolContext,
  database: string,
  collection: string,
  sampleSize: number,
): Promise<{ result: SchemaResult; cutByBytes: boolean }> {
  const cursor = lease.client
    .db(database)
    .collection(collection)
    .aggregate([{ $sample: { size: sampleSize } }], {
      ...readOptions,
      allowDiskUse: false,
      signal: lease.signal,
      ...EXACT_BSON,
    });
  const schema = new SchemaAccumulator();
  let bytes = 0;
  let cutByBytes = false;
  try {
    for await (const doc of checked(cursor, lease.assertStill)) {
      bytes += calculateObjectSize(doc);
      if (bytes > MAX_SAMPLE_BYTES) {
        cutByBytes = true;
        break;
      }
      schema.add(doc);
    }
  } finally {
    await closeQuietly(cursor, ctx);
  }
  lease.assertStill();
  return { result: schema.result(), cutByBytes };
}

export function runCollectionSchema(input: CollectionSchemaInput, ctx: ToolContext): Promise<ToolOutcome> {
  assertTargetAllowed(input.database, input.collection);
  return withLease(input, ctx, async (lease) => {
    const { result, cutByBytes } = await sampleSchema(lease, ctx, input.database, input.collection, input.sampleSize);
    const applied: AppliedLimit[] = [];
    if (result.pathsTruncated) applied.push('limit');
    if (cutByBytes) applied.push('bytes');
    const body = await takeWithinBudget([{ sampled: result.sampled, fields: result.fields }], { limit: 1, maxBytes: MAX_OPT_IN_BYTES });
    if (body.appliedLimits.includes('bytes') && !applied.includes('bytes')) applied.push('bytes');
    const noun = result.sampled === 1 ? 'document' : 'documents';
    const cuts: string[] = [];
    if (result.pathsTruncated) cuts.push('more field paths exist than are shown');
    if (cutByBytes) cuts.push('the sample hit its size limit');
    if (body.appliedLimits.includes('bytes')) cuts.push(`the answer hit the ${formatBudget(MAX_OPT_IN_BYTES)} size limit`);
    const missing = result.sampled === 0 ? await missingCollectionNote(lease, ctx, input.database, input.collection) : null;
    const note =
      `Inferred from a random sample of ${result.sampled} ${noun} (up to ${input.sampleSize} requested): ` +
      `${result.fields.length} field paths. Types and frequencies only, no values.` +
      (cuts.length === 0 ? '' : ` Incomplete: ${cuts.join(' and ')}.`);
    return {
      text: wrap(body.json.slice(1, -1), { truncationNote: joinNotes(note, missing) }),
      // What was read from the database, which is what the Agent Read Log counts.
      count: result.sampled,
      // The footer counts what the answer holds, not the documents sampled to build it.
      returned: result.fields.length,
      truncated: applied.length > 0,
      appliedLimits: applied,
    };
  });
}

/** One explain, at `queryPlanner` verbosity only: `executionStats` would run the query. */
async function explainOutcome(plan: unknown): Promise<ToolOutcome> {
  const result = await takeWithinBudget([redactExplain(plan)], { limit: 1, maxBytes: MAX_OPT_IN_BYTES });
  return {
    text: wrap(result.json.slice(1, -1), {
      truncationNote: 'Query plan only: the query was not executed. A plan is advisory, and nothing is refused because of it.',
    }),
    count: 1,
    truncated: result.truncated,
    appliedLimits: result.appliedLimits,
  };
}

export async function runExplainFind(input: ExplainFindInput, ctx: ToolContext): Promise<ToolOutcome> {
  guardFilterShape(input);
  const filter = input.filter === undefined ? {} : revive(input.filter, 'filter');
  const projection = input.projection === undefined ? undefined : revive(input.projection, 'projection');
  const sort = input.sort === undefined ? undefined : revive(input.sort, 'sort');
  return withLease(input, ctx, async (lease) => {
    const cursor = lease.client
      .db(input.database)
      .collection(input.collection)
      .find(filter, {
        ...readOptions,
        ...(projection === undefined ? {} : { projection }),
        ...(sort === undefined ? {} : { sort }),
        skip: input.skip,
        limit: input.limit,
        allowDiskUse: false,
        signal: lease.signal,
      });
    try {
      const plan = await cursor.explain('queryPlanner');
      lease.assertStill();
      return await explainOutcome(plan);
    } finally {
      await closeQuietly(cursor, ctx);
    }
  });
}

export async function runExplainAggregate(input: ExplainAggregateInput, ctx: ToolContext): Promise<ToolOutcome> {
  guardPipeline(input);
  const stages = input.pipeline.map((stage, index) => revive(stage, `pipeline[${index}]`));
  return withLease(input, ctx, async (lease) => {
    const cursor = lease.client
      .db(input.database)
      .collection(input.collection)
      .aggregate(stages, { ...readOptions, allowDiskUse: false, signal: lease.signal });
    try {
      const plan = await cursor.explain('queryPlanner');
      lease.assertStill();
      return await explainOutcome(plan);
    } finally {
      await closeQuietly(cursor, ctx);
    }
  });
}

export async function runDistinct(input: DistinctInput, ctx: ToolContext): Promise<ToolOutcome> {
  guardFilterShape(input);
  assertDistinctField(input.field);
  const filter = input.filter === undefined ? {} : revive(input.filter, 'filter');
  return withLease(input, ctx, async (lease) => {
    // The command, not `Collection.distinct`: its options (driver 7.7) take no abort signal, and `Db.command` does.
    const collection = lease.client.db(input.database).collection(input.collection);
    const reply = await readCommand(lease, collection, { distinct: input.collection, key: input.field, query: filter });
    lease.assertStill();
    const values: unknown[] = Array.isArray((reply as { values?: unknown }).values) ? (reply as { values: unknown[] }).values : [];
    // Every value the server sent is read, so a cut at the limit means more exist.
    const result = await takeWithinBudget(values, { limit: input.limit });
    const missing = values.length === 0 ? await missingCollectionNote(lease, ctx, input.database, input.collection) : null;
    return {
      text: wrap(result.json, { truncationNote: joinNotes(describeValues(result, input.limit, DEFAULT_RESPONSE_BYTES), missing) }),
      count: result.count,
      truncated: result.truncated,
      appliedLimits: result.appliedLimits,
    };
  });
}

export function runServerInfo(input: ServerInfoInput, ctx: ToolContext): Promise<ToolOutcome> {
  return withLease(input, ctx, async (lease) => {
    // `buildInfo` only: `hello` names hosts, and the feature compatibility version needs `getParameter`, which a read-only user lacks.
    const reply = await lease.client
      .db('admin')
      .command({ buildInfo: 1, ...readOptions }, { signal: lease.signal });
    lease.assertStill();
    const info = { ...pickBuildInfo(reply), topology: topologyKind(readTopology(lease.client)) };
    return { text: wrap(JSON.stringify(info)), count: 1 };
  });
}

/**
 * The folded `$collStats` figures of a collection. A collection that does not
 * exist has no figures: `missing` says so, with an empty object, instead of an error.
 */
export async function readCollStats(
  lease: AgentLease,
  ctx: ToolContext,
  database: string,
  collection: string,
): Promise<{ stats: CollectionStats | Record<string, never>; missing: boolean }> {
  const cursor = lease.client
    .db(database)
    .collection(collection)
    .aggregate([...COLL_STATS_PIPELINE] as Document[], { ...readOptions, allowDiskUse: false, signal: lease.signal });
  const replies: Document[] = [];
  try {
    for await (const doc of checked(cursor, lease.assertStill)) replies.push(doc);
  } catch (err) {
    if (lease.signal.aborted || !isNamespaceNotFound(err)) throw err;
    lease.assertStill();
    return { stats: {}, missing: true };
  } finally {
    await closeQuietly(cursor, ctx);
  }
  lease.assertStill();
  return { stats: foldCollStats(replies), missing: false };
}

export function runCollectionStats(input: CollectionStatsInput, ctx: ToolContext): Promise<ToolOutcome> {
  // The pipeline is the app's, so it skips `guardPipeline`; the target is still the Agent's.
  assertTargetAllowed(input.database, input.collection);
  return withLease(input, ctx, async (lease) => {
    const { stats, missing } = await readCollStats(lease, ctx, input.database, input.collection);
    return missing
      ? { text: wrap('{}', { truncationNote: MISSING_COLLECTION_NOTE }), count: 0 }
      : { text: wrap(JSON.stringify(stats)), count: 1 };
  });
}
