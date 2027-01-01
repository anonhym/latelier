import { z } from 'zod';
import type { AgentQueryKind } from '@shared/types';
import { wrap } from './envelope.ts';
import { AgentToolError, invalidInput } from './errorMap.ts';
import { guardFilterShape, guardPipeline, jsonObject, LIMITS, targetShape } from './findOptions.ts';
import { cutName } from './namespaceGuard.ts';
import { revive } from './readOps.ts';
import { MAX_REASON } from './proposalInput.ts';
import { hasUnsafeChars } from './safeText.ts';
import type { ToolContext, ToolOutcome } from './tools.ts';
import { buildAppLink } from '../links/appLink.ts';

/**
 * `show_query` (X28 §4.4): one flat object rather than one schema per kind, so
 * `tools/list` keeps a top-level `type: "object"` and an unknown field is
 * named. `limit` and `skip` have no default: the tab shows only what the Agent
 * sent, as Open as query does.
 */
export const showQueryInputSchema = z.strictObject({
  ...targetShape,
  kind: z.enum(['find', 'aggregate']).meta({ description: 'find for a filter with its options, aggregate for a pipeline.' }),
  filter: jsonObject('For find: the query filter as an Extended JSON object, at most 16 KiB. Omit it to match every document.').optional(),
  projection: jsonObject('For find: the fields to return, as an Extended JSON object, at most 16 KiB.').optional(),
  sort: jsonObject('For find: the sort order, as an Extended JSON object such as {"_id": 1}, at most 16 KiB.').optional(),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIMITS.limitMax)
    .optional()
    .meta({ description: `For find: the most documents the tab asks for; at most ${LIMITS.limitMax}. Omit it to leave the tab's limit blank.` }),
  skip: z
    .number()
    .int()
    .min(0)
    .max(LIMITS.skip)
    .optional()
    .meta({ description: `For find: how many documents the tab skips; at most ${LIMITS.skip}.` }),
  pipeline: z
    .array(jsonObject('One stage: an object with a single $-operator.'))
    .max(LIMITS.pipelineStages)
    .optional()
    .meta({
      description: `For aggregate, and required with it: the stages, as Extended JSON objects with one operator each; at most ${LIMITS.pipelineStages} stages and 64 KiB. $out, $merge and server-side JavaScript are not allowed.`,
    }),
  reason: z
    .string()
    .min(1)
    .max(MAX_REASON)
    .optional()
    .meta({ description: `Why the user should look at this query, in at most ${MAX_REASON} characters. The user reads it beside the request.` }),
});

export type ShowQueryInput = z.infer<typeof showQueryInputSchema>;

const FIND_FIELDS = ['filter', 'projection', 'sort', 'limit', 'skip'] as const;

/** Line feeds and tabs lay a reason out over lines; every other control character is refused. */
const REASON_LAYOUT = /[\n\t]/g;
const PLAIN_TEXT_ACCEPTED = 'Text without control, format or separator characters is accepted';
const REASON_ACCEPTED = 'Text without control, format or separator characters, other than line feeds and tabs, is accepted';

/** The words an answer and a sentence use for each kind. */
const KIND_WORD: Readonly<Record<AgentQueryKind, string>> = { find: 'find', aggregate: 'aggregation' };

/**
 * Check 2: the fields fit the kind. Returns the query parts as sent, the
 * ones the request keeps and its key is built from.
 */
export function queryParts(input: ShowQueryInput): Record<string, unknown> {
  if (input.kind === 'aggregate') {
    for (const field of FIND_FIELDS) {
      if (input[field] !== undefined) throw invalidInput(field, 'is for find only', 'With kind aggregate, only pipeline and reason are accepted besides the target');
    }
    if (input.pipeline === undefined) throw invalidInput('pipeline', 'is required with kind aggregate', 'An array of stages is accepted');
    return { pipeline: input.pipeline };
  }
  if (input.pipeline !== undefined) throw invalidInput('pipeline', 'is for aggregate only', 'With kind find, filter, projection, sort, limit and skip are accepted');
  const parts: Record<string, unknown> = {};
  for (const field of FIND_FIELDS) {
    if (input[field] !== undefined) parts[field] = input[field];
  }
  return parts;
}

/** Check 4: every name and the reason are shown to the user, so none may disguise what they read. */
function assertShowable(input: ShowQueryInput): void {
  for (const key of ['database', 'collection'] as const) {
    if (hasUnsafeChars(input[key])) throw invalidInput(key, 'has a control, format or separator character', PLAIN_TEXT_ACCEPTED);
  }
  if (input.reason !== undefined && hasUnsafeChars(input.reason.replace(REASON_LAYOUT, ''))) {
    throw invalidInput('reason', 'has a control, format or separator character', REASON_ACCEPTED);
  }
}

/** The note every filed or repeated request answers with: app-written, naming no name. */
export function filedNote(kind: AgentQueryKind): string {
  return `Filed: the user sees a request to look at this ${KIND_WORD[kind]} on the collection below in L'Atelier. Nothing ran.`;
}

export const OPENED_NOTE = 'The user opened this query a few minutes ago. Nothing new was filed, and nothing ran.';

/**
 * `show_query`, checks in X28 §4.4's order. It reads no documents and runs
 * nothing: the gate is asked for a verdict only, never a client or a slot, and
 * a closed Connection passes, since the tab opens only when the user says yes.
 * Synchronous on purpose, so nothing runs between the checks and the request
 * being held: the runner calls `afterCommit` in the same tick, once the row is
 * written, and an in-memory request cannot be rolled back if that write fails.
 */
export function runShowQuery(input: ShowQueryInput, ctx: ToolContext): ToolOutcome {
  const verdict = ctx.gate.checkConnection(input.connectionId);
  if (verdict === 'ACCESS_OFF' || verdict === 'NOT_SHARED') throw new AgentToolError(verdict);
  const parts = queryParts(input);
  if (input.kind === 'find') {
    guardFilterShape(input);
    // The conversion Open as query does later, done now: a filter that cannot be revived would file a request nobody can open.
    for (const field of ['filter', 'projection', 'sort'] as const) {
      if (input[field] !== undefined) revive(input[field], field);
    }
  } else {
    guardPipeline({ database: input.database, collection: input.collection, pipeline: parts.pipeline });
    input.pipeline!.forEach((stage, index) => revive(stage, `pipeline[${index}]`));
  }
  assertShowable(input);
  const plan = ctx.queryRequests.plan(ctx.session, {
    connectionId: input.connectionId,
    database: input.database,
    collection: input.collection,
    kind: input.kind,
    parts,
    reason: input.reason ?? null,
  });
  const body = JSON.stringify({ requestId: plan.id, kind: input.kind, database: cutName(input.database), collection: cutName(input.collection) });
  // The session page lists the request; its link holds the app's own id only, so it sits outside the envelope (X32 §7).
  const link = buildAppLink({ kind: 'session', sessionId: ctx.session.sessionId });
  const said = plan.opened ? OPENED_NOTE : filedNote(input.kind);
  const note = link === null ? said : `${said}\nOpen the session in L'Atelier: ${link}`;
  // Reads nothing, so the Read Log counts no document; the answer is one item, the request.
  return { text: wrap(body, { truncationNote: note }), count: 0, returned: 1, afterCommit: plan.add };
}
