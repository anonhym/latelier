import type { AgentFailedCode, AgentRefusedCode } from '@shared/types';

/**
 * Refused or failed (X27 §17.5, X30 §19.2), as the renderer reads an outcome.
 * It mirrors main's `electron/agent/outcomeClass.ts`: its Record is typed by
 * the shared unions, so a code added to a union and not classified here, or
 * classified on the wrong side, fails the type check. Every renderer count,
 * filter, tint and label reads it, so a code is classified once on this side too.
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

export type OutcomeKind = 'ok' | 'asked' | 'refused' | 'failed';

const codesOf = (kind: 'refused' | 'failed'): string[] =>
  (Object.keys(KIND) as Array<keyof typeof KIND>)
    .filter((code) => KIND[code] === kind)
    .sort((a, b) => a.localeCompare(b));

/** The codes of each kind, sorted, so a test can compare them with main's. */
export const REFUSED_CODES: readonly string[] = codesOf('refused');
export const FAILED_CODES: readonly string[] = codesOf('failed');

/** `ok`, a paused call's asking round, a refusal, or a failure; an outcome a later version adds is a failure. */
export function outcomeKind(outcome: string): OutcomeKind {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'INPUT_REQUIRED') return 'asked';
  return Object.hasOwn(KIND, outcome) ? KIND[outcome as keyof typeof KIND] : 'failed';
}
