import { z } from 'zod';
import { AgentToolError } from './errorMap.ts';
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
} as const;

/**
 * A JSON object, kept exactly as sent. Not `z.record`, which copies into a new
 * object and drops an own `__proto__` key; the guards must see every key.
 */
const jsonObject = (description: string) =>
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
});

export const countInputSchema = z.strictObject({
  ...targetShape,
  filter: jsonObject('A MongoDB query filter as an Extended JSON object, at most 16 KiB. Omit it to count every document.').optional(),
});

export const aggregateInputSchema = z.strictObject({
  ...targetShape,
  pipeline: z.array(jsonObject('One stage: an object with a single $-operator.')).max(LIMITS.pipelineStages).meta({ description: PIPELINE }),
  limit,
});

/** `explain_find` takes exactly what `find` does (X27 §8). */
export const explainFindInputSchema = findInputSchema;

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
    throw new AgentToolError('INVALID_INPUT', `${field} is larger than ${maxBytes / 1024} KiB.`);
  }
}

/** Depth first, so the walks and the `JSON.stringify` below never meet a value that could exhaust the stack. */
function assertShape(fields: Array<[string, unknown, number]>): void {
  for (const [, value] of fields) assertDepth(value);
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

/**
 * A `distinct` field is a path: no NUL and no empty segment (the server refuses
 * both with a code that says nothing of why), and no segment starting with `$`,
 * which the server answers with an empty list that reads as "no values". The
 * text names the rule, never the field the Agent sent.
 */
export function assertDistinctField(field: string): void {
  if (field.includes('\u0000')) throw new AgentToolError('INVALID_INPUT', 'field: must not contain a null character');
  const segments = field.split('.');
  if (segments.some((segment) => segment === '')) throw new AgentToolError('INVALID_INPUT', 'field: no path segment may be empty');
  if (segments.some((segment) => segment.startsWith('$'))) {
    throw new AgentToolError('INVALID_INPUT', 'field: no path segment may start with $');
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
