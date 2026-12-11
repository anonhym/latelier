import type { AgentFailedCode, AgentRefusedCode } from '@shared/types';
import type { AgentErrorCode } from './errorMap.ts';

/**
 * Refused or failed (X27 §17.5): the one place main says which side of the
 * line an outcome is on. The SQL filters, the session counts, the live counts
 * and the `list-calls` filter all read these two Records, so a code is
 * classified once.
 */
const REFUSED: Record<AgentRefusedCode, true> = {
  NOT_SHARED: true,
  NOT_OPEN: true,
  ACCESS_OFF: true,
  NAMESPACE_DENIED: true,
  STAGE_NOT_ALLOWED: true,
  JS_NOT_ALLOWED: true,
  INVALID_INPUT: true,
  PROPOSAL_DECLINED: true,
  ALREADY_CONFIGURED: true,
  PROPOSAL_LIMIT: true,
};

const FAILED: Record<AgentFailedCode, true> = {
  TIMEOUT: true,
  DB_ERROR: true,
  UNREACHABLE: true,
  INTERNAL: true,
  BUSY: true,
  CANCELLED: true,
};

/** Every code, sorted, for the SQL below and for tests that compare it with the Records. */
export const REFUSED_CODES: readonly string[] = Object.keys(REFUSED).sort((a, b) => a.localeCompare(b));
export const FAILED_CODES: readonly string[] = Object.keys(FAILED).sort((a, b) => a.localeCompare(b));

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type MustBeTrue<T extends true> = T;
/** Fails the type check when `AGENT_ERROR_CODES` and the two lists differ in either direction. */
export type OutcomeClassCoversEveryErrorCode = MustBeTrue<Same<AgentErrorCode, AgentRefusedCode | AgentFailedCode>>;

export type OutcomeKind = 'ok' | 'asked' | 'refused' | 'failed';

/** `ok`, a paused call's asking round, a refusal, or a failure; any outcome not listed as refused or `ok` or asked is a failure. */
export function outcomeKind(outcome: string): OutcomeKind {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'INPUT_REQUIRED') return 'asked';
  return Object.hasOwn(REFUSED, outcome) ? 'refused' : 'failed';
}

const REFUSED_LIST = REFUSED_CODES.map((code) => `'${code}'`).join(', ');

/**
 * Every fragment starts with the column name, so a caller can qualify it with
 * a table alias (`l.${REFUSED_OUTCOME_SQL}`). The codes are fixed literals of
 * this module, never a value from a query.
 */
export const REFUSED_OUTCOME_SQL = `outcome IN (${REFUSED_LIST})`;
export const FAILED_OUTCOME_SQL = `outcome NOT IN ('ok', 'INPUT_REQUIRED', ${REFUSED_LIST})`;
