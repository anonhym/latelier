import { z } from 'zod';
import { invalidInput } from './errorMap.ts';
import { assertPipelineNamespaces, assertTargetAllowed } from './namespaceGuard.ts';
import { assertDepth, assertNoServerJs, assertPipeline, isRecord } from './pipelineGuard.ts';

/** X27 §6.4 and §9.2. */
export const LIMITS = {
  filterBytes: 16 * 1024,
  projectionBytes: 16 * 1024,
  sortBytes: 16 * 1024,
  pipelineBytes: 64 * 1024,
  pipelineStages: 30,
  skip: 10_000,
  limitDefault: 50,
  limitMax: 200,
  sampleDefault: 50,
  sampleMax: 200,
  fieldMax: 256,
  distinctDefault: 100,
  distinctMax: 1_000,
  /** `maxKiB` on `find` and `aggregate`: the default result budget, and the most a call may ask for (1 MiB). */
  resultKiBDefault: 64,
  resultKiBMax: 1_024,
} as const;

/**
 * A JSON object, kept exactly as sent. Not `z.record`, which copies into a new
 * object and drops an own `__proto__` key; the guards must see every key.
 */
export const jsonObject = (description: string) =>
  z.custom<Record<string, unknown>>((value) => isRecord(value)).meta({ type: 'object', additionalProperties: true, description });

const name = (description: string) => z.string().min(1).max(256).meta({ description });

/** What an Agent reads for the Connection id, in every tool that takes one. */
export const connectionIdField = () =>
  z.uuid().meta({ description: 'The id of a shared Connection, as list_connections returns it.' });

const databaseField = () => name('The database name, as list_databases returns it.');
const collectionField = () => name('The collection name, as list_collections returns it.');

/** The three fields every tool that reads a collection takes. */
export const targetShape = {
  connectionId: connectionIdField(),
  database: databaseField(),
  collection: collectionField(),
};

const limit = z
  .number()
  .int()
  .min(1)
  .max(LIMITS.limitMax)
  .default(LIMITS.limitDefault)
  .meta({ description: `The most documents to return; at most ${LIMITS.limitMax}, ${LIMITS.limitDefault} when omitted.` });

const maxKiB = z
  .number()
  .int()
  .min(1)
  .max(LIMITS.resultKiBMax)
  .default(LIMITS.resultKiBDefault)
  .meta({
    description: `Most KiB of results to return; ${LIMITS.resultKiBDefault} when omitted, at most ${LIMITS.resultKiBMax} (1 MiB). Ask for more only when you need it.`,
  });

const PIPELINE = `The stages, as Extended JSON objects with one operator each; at most ${LIMITS.pipelineStages} stages and 64 KiB. $out, $merge and server-side JavaScript are not allowed.`;

/** X27 §7.1: `find` takes these and nothing else; `hint`, `let`, `collation`, `readConcern`, `comment`, `allowDiskUse`, `maxTimeMS`, `batchSize` and `tailable` are rejected, not ignored. */
export const findInputSchema = z.strictObject({
  ...targetShape,
  filter: jsonObject('A MongoDB query filter as an Extended JSON object, at most 16 KiB. Omit it to match every document.').optional(),
  projection: jsonObject('The fields to return, as an Extended JSON object, at most 16 KiB.').optional(),
  sort: jsonObject('The sort order, as an Extended JSON object such as {"_id": 1}, at most 16 KiB.').optional(),
  limit,
  skip: z
    .number()
    .int()
    .min(0)
    .max(LIMITS.skip)
    .default(0)
    .meta({ description: `How many documents to skip; at most ${LIMITS.skip}. For later pages, sort on _id and filter on _id greater than the last one returned.` }),
  maxKiB,
});

export const countInputSchema = z.strictObject({
  ...targetShape,
  filter: jsonObject('A MongoDB query filter as an Extended JSON object, at most 16 KiB. Omit it to count every document.').optional(),
});

export const aggregateInputSchema = z.strictObject({
  ...targetShape,
  pipeline: z.array(jsonObject('One stage: an object with a single $-operator.')).max(LIMITS.pipelineStages).meta({ description: PIPELINE }),
  limit,
  maxKiB,
});

/** `explain_find` takes what `find` does, bar `maxKiB`: a plan is one item, and is never cut to a budget the Agent could raise (X27 §8). */
export const explainFindInputSchema = findInputSchema.omit({ maxKiB: true });

/** `explain_aggregate` runs the Agent's pipeline as written: no `$limit` is appended to a plan. */
export const explainAggregateInputSchema = z.strictObject({
  ...targetShape,
  pipeline: z.array(jsonObject('One stage: an object with a single $-operator.')).max(LIMITS.pipelineStages).meta({ description: PIPELINE }),
});

export const listDatabasesInputSchema = z.strictObject({ connectionId: connectionIdField() });

export const listCollectionsInputSchema = z.strictObject({ connectionId: connectionIdField(), database: databaseField() });

export const listIndexesInputSchema = z.strictObject(targetShape);

export const collectionSchemaInputSchema = z.strictObject({
  ...targetShape,
  sampleSize: z
    .number()
    .int()
    .min(1)
    .max(LIMITS.sampleMax)
    .default(LIMITS.sampleDefault)
    .meta({ description: `How many documents to sample; at most ${LIMITS.sampleMax}, ${LIMITS.sampleDefault} when omitted.` }),
});

const distinctLimit = z
  .number()
  .int()
  .min(1)
  .max(LIMITS.distinctMax)
  .default(LIMITS.distinctDefault)
  .meta({
    description: `The most distinct values to return; at most ${LIMITS.distinctMax}, ${LIMITS.distinctDefault} when omitted. A cut is stated, with how many were returned.`,
  });

/** X27 §17.9: the server's `distinct` over one field, capped here. The field's own rules are `assertDistinctField`'s: zod reports a refusal of them as a bare code. */
export const distinctInputSchema = z.strictObject({
  ...targetShape,
  field: z
    .string()
    .min(1)
    .max(LIMITS.fieldMax)
    .meta({ description: 'The field path to read the distinct values of, such as "status" or "address.city"; at most 256 characters, and no path segment may start with $.' }),
  filter: jsonObject('A MongoDB query filter as an Extended JSON object, at most 16 KiB. Omit it to read the field across every document.').optional(),
  limit: distinctLimit,
});

/** `server_info` takes the Connection and nothing else. */
export const serverInfoInputSchema = z.strictObject({ connectionId: connectionIdField() });

/** `collection_stats` takes the three fields every collection read does. */
export const collectionStatsInputSchema = z.strictObject(targetShape);

export type DistinctInput = z.infer<typeof distinctInputSchema>;
export type ServerInfoInput = z.infer<typeof serverInfoInputSchema>;
export type CollectionStatsInput = z.infer<typeof collectionStatsInputSchema>;
export type FindInput = z.infer<typeof findInputSchema>;
export type ExplainFindInput = z.infer<typeof explainFindInputSchema>;
export type CountInput = z.infer<typeof countInputSchema>;
export type AggregateInput = z.infer<typeof aggregateInputSchema>;
export type ExplainAggregateInput = z.infer<typeof explainAggregateInputSchema>;
export type ListDatabasesInput = z.infer<typeof listDatabasesInputSchema>;
export type ListCollectionsInput = z.infer<typeof listCollectionsInputSchema>;
export type ListIndexesInput = z.infer<typeof listIndexesInputSchema>;
export type CollectionSchemaInput = z.infer<typeof collectionSchemaInputSchema>;

function assertWithin(field: string, value: unknown, maxBytes: number): void {
  if (value === undefined) return;
  if (Buffer.byteLength(JSON.stringify(value)) > maxBytes) {
    throw invalidInput(field, `is larger than ${maxBytes / 1024} KiB`, `At most ${maxBytes / 1024} KiB of Extended JSON is accepted`);
  }
}

/** Depth first, so the walks and the `JSON.stringify` below never meet a value that could exhaust the stack. */
function assertShape(fields: Array<[string, unknown, number]>): void {
  for (const [field, value] of fields) assertDepth(value, undefined, field);
  for (const [field, value, maxBytes] of fields) assertWithin(field, value, maxBytes);
}

/** The refusals for a filter, a projection and a sort (X27 §6.4, §7.3, §7.4). */
export function guardFilterShape(input: {
  database: string;
  collection: string;
  filter?: unknown;
  projection?: unknown;
  sort?: unknown;
}): void {
  assertShape([
    ['filter', input.filter, LIMITS.filterBytes],
    ['projection', input.projection, LIMITS.projectionBytes],
    ['sort', input.sort, LIMITS.sortBytes],
  ]);
  assertNoServerJs([input.filter, input.projection, input.sort]);
  assertTargetAllowed(input.database, input.collection);
}

/** What a `distinct` field may be, said once for each refusal of one. */
const DISTINCT_FIELD_ACCEPTED = `A dotted path of 1 to ${LIMITS.fieldMax} characters, with no empty segment and none that starts with $, is accepted`;

/**
 * A `distinct` field is a path: no NUL and no empty segment (the server refuses
 * both with a code that says nothing of why), and no segment starting with `$`,
 * which the server answers with an empty list that reads as "no values". The
 * text names the rule, never the field the Agent sent.
 */
export function assertDistinctField(field: string): void {
  if (field.includes('\u0000')) throw invalidInput('field', 'must not contain a null character', DISTINCT_FIELD_ACCEPTED);
  const segments = field.split('.');
  if (segments.some((segment) => segment === '')) throw invalidInput('field', 'must not have an empty path segment', DISTINCT_FIELD_ACCEPTED);
  if (segments.some((segment) => segment.startsWith('$'))) {
    throw invalidInput('field', 'must not have a path segment that starts with $', DISTINCT_FIELD_ACCEPTED);
  }
}

/** The refusals for a pipeline: size, stages, server-side JavaScript, namespaces. */
export function guardPipeline(input: { database: string; collection: string; pipeline: unknown }): void {
  assertShape([['pipeline', input.pipeline, LIMITS.pipelineBytes]]);
  assertPipeline(input.pipeline);
  assertNoServerJs(input.pipeline);
  assertTargetAllowed(input.database, input.collection);
  assertPipelineNamespaces(input.pipeline);
}
