import type { AgentFailedCode, AgentRefusedCode } from '@shared/types';
import type { AgentErrorCode } from './errorMap.ts';

/**
 * Refused or failed (X27 §17.5): the one place main says which side of the
 * line an outcome is on. The SQL filters, the session counts, the live counts
 * and the `list-calls` filter all read this one Record, so a code is
 * classified once, and a code in the wrong list fails the type check.
 */
const KIND: Record<AgentRefusedCode, 'refused'> & Record<AgentFailedCode, 'failed'> = {
  NOT_SHARED: 'refused',
  NOT_OPEN: 'refused',
  ACCESS_OFF: 'refused',
  NAMESPACE_DENIED: 'refused',
  STAGE_NOT_ALLOWED: 'refused',
  JS_NOT_ALLOWED: 'refused',
  INVALID_INPUT: 'refused',
  PROPOSAL_DECLINED: 'refused',
  ALREADY_CONFIGURED: 'refused',
  PROPOSAL_LIMIT: 'refused',
  NOTE_HAS_VALUE: 'refused',
  QUERY_DECLINED: 'refused',
  QUERY_LIMIT: 'refused',
  TIMEOUT: 'failed',
  DB_ERROR: 'failed',
  UNREACHABLE: 'failed',
  INTERNAL: 'failed',
  BUSY: 'failed',
  CANCELLED: 'failed',
};

const codesOf = (kind: 'refused' | 'failed'): string[] =>
  (Object.keys(KIND) as Array<keyof typeof KIND>)
    .filter((code) => KIND[code] === kind)
    .sort((a, b) => a.localeCompare(b));

/** Every code of each kind, sorted, for the SQL below and for tests that compare it with the renderer's. */
export const REFUSED_CODES: readonly string[] = codesOf('refused');
export const FAILED_CODES: readonly string[] = codesOf('failed');

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type MustBeTrue<T extends true> = T;
/** Fails the type check when `AGENT_ERROR_CODES` and the two lists differ in either direction. */
export type OutcomeClassCoversEveryErrorCode = MustBeTrue<Same<AgentErrorCode, AgentRefusedCode | AgentFailedCode>>;

export type OutcomeKind = 'ok' | 'asked' | 'refused' | 'failed';

/** `ok`, a paused call's asking round, a refusal, or a failure; any outcome not listed as refused or `ok` or asked is a failure. */
export function outcomeKind(outcome: string): OutcomeKind {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'INPUT_REQUIRED') return 'asked';
  return Object.hasOwn(KIND, outcome) ? KIND[outcome as keyof typeof KIND] : 'failed';
}

const REFUSED_LIST = REFUSED_CODES.map((code) => `'${code}'`).join(', ');

/**
 * Every fragment starts with the column name, so a caller can qualify it with
 * a table alias (`l.${REFUSED_OUTCOME_SQL}`). The codes are fixed literals of
 * this module, never a value from a query.
 */
export const REFUSED_OUTCOME_SQL = `outcome IN (${REFUSED_LIST})`;
export const FAILED_OUTCOME_SQL = `outcome NOT IN ('ok', 'INPUT_REQUIRED', ${REFUSED_LIST})`;
