import { z } from 'zod';
import { joinNotes, wrap } from './envelope.ts';
import { AgentToolError, toAgentError } from './errorMap.ts';
import {
  agentNoteView,
  agentVisibleNotes,
  attachFieldNotes,
  countPlan,
  MAX_MATCHES,
  ruleVisible,
  rulesBothWays,
  searchCatalog,
} from './catalogView.ts';
import { collectionSchemaInputSchema, connectionIdField, type CollectionSchemaInput } from './findOptions.ts';
import { assertTargetAllowed, cutName, visibleCollections } from './namespaceGuard.ts';
import {
  AGENT_COMMENT,
  AGENT_MAX_TIME_MS,
  EMPTY_DATABASE_NOTE,
  MAX_SAMPLE_BYTES,
  MISSING_COLLECTION_NOTE,
  readCollStats,
  readIndexes,
  readOptions,
  sampleSchema,
  visibleDatabases,
  withLease,
} from './readOps.ts';
import { DEFAULT_RESPONSE_BYTES, formatBudget, MAX_OPT_IN_BYTES, takeWithinBudget, type AppliedLimit } from './resultBudget.ts';
import type { ToolContext, ToolOutcome } from './tools.ts';
import type { AgentLease } from './AgentGate.ts';

/** X31 §5.1 to §5.3: the three read tools of the Catalog. Read-only; Notes are read through `ctx.notes`, never from the table. */

const name = (description: string) => z.string().min(1).max(256).meta({ description });

/** The server's code for an operation that ran past its `maxTimeMS`. */
const MAX_TIME_EXPIRED = 50;

/** `describe_database` lists at most this many collections. */
export const DESCRIBE_DATABASE_LIMIT = 200;
/** `search_catalog` reads the collection names of at most this many databases when none is given. */
export const SEARCH_DATABASES = 20;

/** The clock `describe_database` spends its counts against, replaceable by a test. */
export const catalogTiming = { now: (): number => Date.now(), budgetMs: AGENT_MAX_TIME_MS };

export const describeDatabaseInputSchema = z.strictObject({
  connectionId: connectionIdField(),
  database: name('The database name, as list_databases returns it.'),
  nameContains: z
    .string()
    .min(1)
    .max(100)
    .optional()
    .meta({ description: 'Only the collections whose name contains this text, ignoring case. Use it when the database has more than 200 collections.' }),
});

export const describeCollectionInputSchema = collectionSchemaInputSchema;

export const searchCatalogInputSchema = z.strictObject({
  connectionId: connectionIdField(),
  query: z
    .string()
    .min(2)
    .max(100)
    .meta({ description: 'Text to look for in names, Notes and Reference Rules, ignoring case. At least 2 characters.' }),
  database: name('Only search this database. Omit it to search every database, with collection names read for the first 20 only.').optional(),
});

export type DescribeDatabaseInput = z.infer<typeof describeDatabaseInputSchema>;
export type SearchCatalogInput = z.infer<typeof searchCatalogInputSchema>;

interface CollectionRow {
  name: string;
  type: string;
  note: ReturnType<typeof agentNoteView> | null;
  estimatedCount: number | 'unknown' | null;
  references: ReturnType<typeof rulesBothWays>;
}

function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`;
}

export function runDescribeDatabase(input: DescribeDatabaseInput, ctx: ToolContext): Promise<ToolOutcome> {
  assertTargetAllowed(input.database);
  return withLease(input, ctx, async (lease) => {
    // Started once the lease is held: opening the client and waiting for a slot are not the counts' time.
    const deadline = catalogTiming.now() + catalogTiming.budgetMs;
    const listed = await lease.client
      .db(input.database)
      .listCollections({}, { ...readOptions, nameOnly: true, authorizedCollections: true, signal: lease.signal })
      .toArray();
    lease.assertStill();
    const needle = input.nameContains?.toLowerCase();
    const visible = visibleCollections(listed).filter((c) => needle === undefined || c.name.toLowerCase().includes(needle));
    const shown = visible.slice(0, DESCRIBE_DATABASE_LIMIT);
    const notes = agentVisibleNotes(ctx.notes.effective(input.connectionId, input.database));
    const rules = ctx.refs.effective(input.connectionId).filter(ruleVisible);

    let timedOut = 0;
    let failed = 0;
    let noCount = 0;
    const rows: CollectionRow[] = [];
    // One at a time on the one lease: the counts must not crowd the Connection's two slots.
    for (const c of shown) {
      const collectionNote = notes.find((n) => n.collection === c.name && n.field === '');
      const row: CollectionRow = {
        name: c.name,
        type: c.type,
        note: collectionNote === undefined ? null : agentNoteView(collectionNote),
        estimatedCount: null,
        references: rulesBothWays(rules, input.database, c.name),
      };
      rows.push(row);
      // A view has no count of its own.
      if (c.type === 'view') continue;
      // A time-series collection answers a count by scanning its buckets, which is the cost this tool promises not to take.
      if (c.type === 'timeseries') {
        row.estimatedCount = 'unknown';
        noCount += 1;
        continue;
      }
      const plan = countPlan(deadline, catalogTiming.now(), AGENT_MAX_TIME_MS);
      if (plan.skip) {
        row.estimatedCount = 'unknown';
        timedOut += 1;
        continue;
      }
      try {
        // `EstimatedDocumentCountOptions` (driver 7.7) takes no `signal`: a revocation ends the call by closing the agent client under it, and `assertStill` discards a late answer. `maxTimeMS` bounds it.
        row.estimatedCount = await lease.client
          .db(input.database)
          .collection(c.name)
          .estimatedDocumentCount({ maxTimeMS: plan.maxTimeMS, comment: AGENT_COMMENT });
        lease.assertStill();
      } catch (err) {
        // A stop ends the call; a count the server could not answer is only unknown.
        if (lease.signal.aborted || ctx.signal.aborted || err instanceof AgentToolError) throw err;
        ctx.log.debug?.('agent', 'a collection count failed', { errName: err instanceof Error ? err.name : typeof err });
        row.estimatedCount = 'unknown';
        // The server's own time limit (code 50) is the call running out of time, not a fault.
        if ((err as { code?: unknown } | null)?.code === MAX_TIME_EXPIRED) timedOut += 1;
        else failed += 1;
      }
    }

    const databaseNote = notes.find((n) => n.collection === '' && n.field === '');
    const head =
      `{"database":${JSON.stringify(cutName(input.database))},` +
      `"note":${JSON.stringify(databaseNote === undefined ? null : agentNoteView(databaseNote))},"collections":`;
    const tail = `,"totalCollections":${visible.length}}`;
    // The budget covers the whole body: the name and the Note are inside it too.
    const result = await takeWithinBudget(rows, {
      limit: Number.POSITIVE_INFINITY,
      maxBytes: DEFAULT_RESPONSE_BYTES - Buffer.byteLength(head) - Buffer.byteLength(tail),
    });
    const body = `${head}${result.json}${tail}`;

    const applied: AppliedLimit[] = [];
    const cuts: string[] = [];
    if (visible.length > shown.length) {
      applied.push('limit');
      cuts.push(`Showing ${shown.length} of ${visible.length} collections; narrow with nameContains.`);
    }
    if (result.appliedLimits.includes('bytes')) {
      applied.push('bytes');
      cuts.push(`Stopped at the ${formatBudget(DEFAULT_RESPONSE_BYTES)} size limit after ${result.count} of ${shown.length} collections; narrow with nameContains.`);
    }
    if (noCount > 0) cuts.push(`${plural(noCount, 'time-series collection')} read unknown: a count would scan them, so none is tried.`);
    if (timedOut > 0) cuts.push(`${plural(timedOut, 'count')} read unknown: the call's time ran out.`);
    if (failed > 0) cuts.push(`${plural(failed, 'count')} read unknown: the server could not answer.`);
    return {
      text: wrap(body, { truncationNote: joinNotes(...cuts, visible.length === 0 ? EMPTY_DATABASE_NOTE : null) }),
      count: result.count,
      truncated: applied.length > 0,
      appliedLimits: applied,
    };
  });
}

type Unavailable = { unavailable: string };

/**
 * One read that may fail without failing the call: its part of the answer
 * reads `{ unavailable: <CODE> }` and the rest stands. A stop still ends it.
 */
async function orUnavailable<T>(read: () => Promise<T>, lease: AgentLease, ctx: ToolContext): Promise<T | Unavailable> {
  try {
    return await read();
  } catch (err) {
    if (lease.signal.aborted || ctx.signal.aborted) throw err;
    const code = toAgentError(err).code;
    if (code === 'ACCESS_OFF' || code === 'CANCELLED') throw err;
    ctx.log.debug?.('agent', 'a part of describe_collection could not be read', { errName: err instanceof Error ? err.name : typeof err, code });
    return { unavailable: code };
  }
}

export function runDescribeCollection(input: CollectionSchemaInput, ctx: ToolContext): Promise<ToolOutcome> {
  assertTargetAllowed(input.database, input.collection);
  return withLease(input, ctx, async (lease) => {
    // A view or a time-series collection answers `$sample` by reading all of its underlying data, so it is not sampled.
    const kind = await collectionKind(lease, input);
    // A failed sample fails the call: an empty one would read as an empty collection.
    const { result, cutByBytes } =
      kind === 'sampled'
        ? await sampleSchema(lease, ctx, input.database, input.collection, input.sampleSize)
        : { result: { sampled: 0, fields: [], pathsTruncated: false }, cutByBytes: false };
    const indexes = await orUnavailable(async () => (await readIndexes(lease, input.database, input.collection)).indexes, lease, ctx);
    const stats = await orUnavailable(async () => (await readCollStats(lease, ctx, input.database, input.collection)).stats, lease, ctx);

    const notes = agentVisibleNotes(ctx.notes.effective(input.connectionId, input.database, input.collection)).filter(
      (n) => n.dbName === input.database && n.collection === input.collection,
    );
    const collectionNote = notes.find((n) => n.field === '');
    const { byPath, notSeen } = attachFieldNotes(
      result.fields.map((f) => f.path),
      notes.filter((n) => n.field !== ''),
    );
    const fields = result.fields.map((f) => {
      const note = byPath.get(f.path);
      return {
        path: cutName(f.path),
        types: f.types,
        frequency: f.frequency,
        ...(note === undefined ? {} : { note: agentNoteView(note) }),
      };
    });
    const references = rulesBothWays(ctx.refs.effective(input.connectionId).filter(ruleVisible), input.database, input.collection);

    const payload = {
      database: cutName(input.database),
      collection: cutName(input.collection),
      note: collectionNote === undefined ? null : agentNoteView(collectionNote),
      sample: { sampled: result.sampled, fields },
      notedNotSeen: notSeen.map((n) => ({ path: cutName(n.field), note: agentNoteView(n) })),
      references,
      indexes,
      stats,
    };
    const body = await takeWithinBudget([payload], { limit: 1, maxBytes: MAX_OPT_IN_BYTES });

    const applied: AppliedLimit[] = [];
    if (result.pathsTruncated) applied.push('limit');
    if (cutByBytes) applied.push('bytes');
    if (body.appliedLimits.includes('bytes') && !applied.includes('bytes')) applied.push('bytes');
    const cuts: string[] = [];
    if (result.pathsTruncated) cuts.push('more field paths exist than are shown');
    if (cutByBytes) cuts.push(`the sample hit its ${formatBudget(MAX_SAMPLE_BYTES)} size limit`);
    if (body.appliedLimits.includes('bytes')) cuts.push(`the answer hit the ${formatBudget(MAX_OPT_IN_BYTES)} size limit`);
    const noun = result.sampled === 1 ? 'document' : 'documents';
    const sampleSentence =
      kind === 'unsampled'
        ? NOT_SAMPLED_NOTE
        : `Fields inferred from a random sample of ${result.sampled} ${noun} (up to ${input.sampleSize} requested): ${result.fields.length} field paths. Types and frequencies only, no values.`;
    const note =
      sampleSentence +
      (notSeen.length === 0 ? '' : ` ${plural(notSeen.length, 'Note')} name a field this sample did not hold (notedNotSeen).`) +
      (cuts.length === 0 ? '' : ` Incomplete: ${cuts.join(' and ')}.`);
    return {
      text: wrap(body.json.slice(1, -1), { truncationNote: joinNotes(note, kind === 'missing' ? MISSING_COLLECTION_NOTE : null) }),
      // What was read from the database, which is what the Agent Read Log counts.
      count: result.sampled,
      returned: result.fields.length,
      truncated: applied.length > 0,
      appliedLimits: applied,
    };
  });
}

/** What `describe_collection` says in place of a sample for a view or a time-series collection. */
export const NOT_SAMPLED_NOTE = 'Fields are not sampled for a view or a time-series collection.';

/** Whether to sample the collection, or why not: it does not exist, or reading a sample of it would scan its underlying data. */
async function collectionKind(lease: AgentLease, input: CollectionSchemaInput): Promise<'sampled' | 'unsampled' | 'missing'> {
  const found = await lease.client
    .db(input.database)
    .listCollections({ name: input.collection }, { ...readOptions, nameOnly: true, authorizedCollections: true, signal: lease.signal })
    .toArray();
  lease.assertStill();
  if (found.length === 0) return 'missing';
  return found[0]!.type === 'view' || found[0]!.type === 'timeseries' ? 'unsampled' : 'sampled';
}

/** What `search_catalog` says it did not look at, every time. */
export const SEARCH_SCOPE_NOTE = 'Only names, Notes and Reference Rules are searched. A field nobody noted is not found here; use describe_collection.';

export function runSearchCatalog(input: SearchCatalogInput, ctx: ToolContext): Promise<ToolOutcome> {
  if (input.database !== undefined) assertTargetAllowed(input.database);
  return withLease(input, ctx, async (lease) => {
    // Started once the lease is held, like describe_database's.
    const deadline = catalogTiming.now() + catalogTiming.budgetMs;
    const databases = await visibleDatabases(lease);
    const scope = input.database === undefined ? databases.slice(0, SEARCH_DATABASES) : [input.database];
    const collectionsByDatabase = new Map<string, string[]>();
    let unread = 0;
    for (const db of scope) {
      // Out of time: the names, Notes and rules already in hand are still searched.
      if (catalogTiming.now() >= deadline) {
        unread += 1;
        continue;
      }
      try {
        const listed = await lease.client
          .db(db)
          .listCollections({}, { ...readOptions, nameOnly: true, authorizedCollections: true, signal: lease.signal })
          .toArray();
        lease.assertStill();
        collectionsByDatabase.set(
          db,
          visibleCollections(listed).map((c) => c.name),
        );
      } catch (err) {
        // A stop ends the call; one database that cannot be listed is only left unread.
        if (lease.signal.aborted || ctx.signal.aborted || err instanceof AgentToolError) throw err;
        ctx.log.debug?.('agent', 'a database could not be listed for search_catalog', { errName: err instanceof Error ? err.name : typeof err });
        unread += 1;
      }
    }
    const { matches, total } = searchCatalog({
      query: input.query,
      ...(input.database === undefined ? {} : { database: input.database }),
      databases,
      collectionsByDatabase,
      notes: agentVisibleNotes(ctx.notes.effective(input.connectionId)),
      rules: ctx.refs.effective(input.connectionId).filter(ruleVisible),
    });
    const result = await takeWithinBudget(matches, { limit: Number.POSITIVE_INFINITY });
    const applied: AppliedLimit[] = [];
    const cuts: string[] = [];
    if (total > MAX_MATCHES) {
      applied.push('limit');
      cuts.push(`Showing ${MAX_MATCHES} of ${total} matches.`);
    }
    if (result.appliedLimits.includes('bytes')) {
      applied.push('bytes');
      cuts.push(`Stopped at the ${formatBudget(DEFAULT_RESPONSE_BYTES)} size limit after ${result.count} of ${matches.length} matches.`);
    }
    if (input.database === undefined && databases.length > SEARCH_DATABASES) {
      cuts.push(`Collection names were read for the first ${SEARCH_DATABASES} of ${databases.length} databases; pass database to search another.`);
    }
    if (unread > 0) cuts.push(`Collection names of ${plural(unread, 'database')} could not be read in time or at all, so those names were not searched.`);
    return {
      text: wrap(result.json, { truncationNote: joinNotes(SEARCH_SCOPE_NOTE, ...cuts) }),
      // Nothing was read from a document: the log counts what the answer holds.
      count: result.count,
      truncated: applied.length > 0,
      appliedLimits: applied,
    };
  });
}
