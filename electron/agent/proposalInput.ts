import { z } from 'zod';
import { pairKey, type RulePair } from '../../src/utils/referenceDiscovery.ts';
import { MAX_NAME } from '../services/familyExportFormat.ts';
import { invalidInput } from './errorMap.ts';
import { connectionIdField } from './findOptions.ts';
import { hasUnsafeChars } from './safeText.ts';

/**
 * The input of the two Proposal tools (X28 §4). The schema checks only the
 * shape: the field path rules are check 3 of `propose_reference_rule`, after
 * the gates and the namespace check, so a malformed path on a closed
 * Connection still reports the Connection first.
 */

/** The longest name or field path a Proposal holds: what a saved Reference Rule accepts, so an accepted Proposal always fits one. */
export const MAX_FIELD_PATH = MAX_NAME;
/** The two control characters a reason may hold, to lay out plain text over lines. */
const REASON_LAYOUT = /[\n\t]/g;

/** The longest reason an Agent may give. */
export const MAX_REASON = 500;
/** A bound on what the schema accepts before check 3 refuses it: no Agent input is unbounded. */
const MAX_RAW_FIELD = 4096;

const name = (description: string) => z.string().min(1).max(MAX_NAME).meta({ description });
const field = (description: string) => z.string().max(MAX_RAW_FIELD).meta({ description });

export const proposeInputSchema = z.strictObject({
  connectionId: connectionIdField(),
  sourceDb: name('The database of the collection that holds the reference field.'),
  sourceCollection: name('The collection that holds the reference field.'),
  sourceField: field('The reference field, as a dotted path such as "customer.id".'),
  targetDb: name('The database of the collection the field points to.'),
  targetCollection: name('The collection the field points to.'),
  targetField: field('The field in the target collection the reference matches; _id when omitted.').default('_id'),
  reason: z.string().min(1).max(MAX_REASON).meta({ description: `Why you think these collections relate, in at most ${MAX_REASON} characters. The user reads it when they review the Proposal.` }),
});

export const getProposalInputSchema = z.strictObject({
  proposalId: z.uuid().meta({ description: 'The proposalId that propose_reference_rule or submit_notes returned.' }),
});

export const PROPOSAL_STATUSES = ['pending', 'later', 'accepted', 'declined', 'expired', 'obsolete'] as const;
export const LIST_PROPOSALS_DEFAULT = 50;
export const LIST_PROPOSALS_MAX = 200;

export const listProposalsInputSchema = z.strictObject({
  connectionId: connectionIdField().optional(),
  status: z.enum(PROPOSAL_STATUSES).optional().meta({ description: 'Only the Proposals in this status.' }),
  limit: z
    .number()
    .int()
    .min(1)
    .max(LIST_PROPOSALS_MAX)
    .default(LIST_PROPOSALS_DEFAULT)
    .meta({ description: `The most Proposals to return; at most ${LIST_PROPOSALS_MAX}, ${LIST_PROPOSALS_DEFAULT} when omitted.` }),
});

export type ListProposalsInput = z.infer<typeof listProposalsInputSchema>;
export type ProposeInput = z.infer<typeof proposeInputSchema>;
export type GetProposalInput = z.infer<typeof getProposalInputSchema>;

/** An all-digit segment is an array index, which names no field (X26 §1). */
const ALL_DIGITS = /^\d+$/;

/** Why `path` cannot name a field, or null when it can. Never quotes the path. */
export function fieldPathProblem(path: string): string | null {
  if (path.length === 0 || path.length > MAX_FIELD_PATH) return `must be 1 to ${MAX_FIELD_PATH} characters`;
  for (const segment of path.split('.')) {
    if (segment === '') return 'has an empty segment';
    if (segment.startsWith('$')) return 'has a segment that starts with $';
    if (ALL_DIGITS.test(segment)) return 'has an array index as a segment';
  }
  return null;
}

/** What a field path may be, said once for every refusal of one. */
const FIELD_PATH_ACCEPTED = `A dotted field path of 1 to ${MAX_FIELD_PATH} characters, with no empty segment, no segment that starts with $ and no all-digit segment, is accepted`;
const PLAIN_TEXT_ACCEPTED = 'Text without control, format or separator characters is accepted';
const REASON_ACCEPTED = 'Text without control, format or separator characters, other than line feeds and tabs, is accepted';

function refuse(key: string, problem: string, accepted: string): never {
  throw invalidInput(key, problem, accepted);
}

/**
 * Check 3: both field paths name a field, no name or the reason carries a
 * character that could disguise what the user reads (a reason may still hold
 * line feeds and tabs), and the pair does not
 * point a field at itself. Throws INVALID_INPUT naming the argument, never its value.
 */
export function assertProposalFields(input: PairFields & Pick<ProposeInput, 'reason'>): void {
  for (const key of ['sourceField', 'targetField'] as const) {
    const problem = fieldPathProblem(input[key]);
    if (problem !== null) refuse(key, problem, FIELD_PATH_ACCEPTED);
  }
  // Every one of these is shown to the user: a bidi override or a line separator would let the Agent reorder or forge what they read.
  for (const key of ['sourceDb', 'sourceCollection', 'sourceField', 'targetDb', 'targetCollection', 'targetField'] as const) {
    if (hasUnsafeChars(input[key])) refuse(key, 'has a control, format or separator character', PLAIN_TEXT_ACCEPTED);
  }
  // The reason is plain text that may span lines, shown as such: a line feed and a tab are its only control characters.
  if (hasUnsafeChars(input.reason.replace(REASON_LAYOUT, ''))) refuse('reason', 'has a control, format or separator character', REASON_ACCEPTED);
  if (
    input.sourceDb === input.targetDb &&
    input.sourceCollection === input.targetCollection &&
    input.sourceField === input.targetField
  ) {
    throw invalidInput('targetField', 'is the same field as sourceField', 'A target that differs from the source in database, collection or field is accepted');
  }
}

type PairFields = Pick<ProposeInput, 'sourceDb' | 'sourceCollection' | 'sourceField' | 'targetDb' | 'targetCollection' | 'targetField'>;

/** The pair in X26's shape. */
export function proposalPair(input: PairFields): RulePair {
  return {
    source: { dbName: input.sourceDb, collection: input.sourceCollection, field: input.sourceField },
    target: { dbName: input.targetDb, collection: input.targetCollection, field: input.targetField },
  };
}

/**
 * The Proposal's pair key: X26's own `pairKey`, so Never for this pair, the
 * discovery strip and the one-open-Proposal-per-pair rule all read one key.
 */
export function proposalPairKey(connectionId: string, input: PairFields): string {
  return pairKey(connectionId, proposalPair(input));
}
