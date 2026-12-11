import type { AgentFailedCode, AgentRefusedCode } from '@shared/types';

/**
 * Refused or failed (X27 §17.5, X30 §19.2), as the renderer reads an outcome.
 * It mirrors main's `electron/agent/outcomeClass.ts`: the two Records are
 * typed by the shared unions, so a code added to a union and not classified
 * here fails the type check. Every renderer count, filter, tint and label
 * reads these, so a code is classified once on this side too.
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

export type OutcomeKind = 'ok' | 'asked' | 'refused' | 'failed';

/** The codes of each kind, sorted, so a test can compare them with main's. */
export const REFUSED_CODES: readonly string[] = Object.keys(REFUSED).sort((a, b) => a.localeCompare(b));
export const FAILED_CODES: readonly string[] = Object.keys(FAILED).sort((a, b) => a.localeCompare(b));

/** `ok`, a paused call's asking round, a refusal, or a failure; an outcome a later version adds is a failure. */
export function outcomeKind(outcome: string): OutcomeKind {
  if (outcome === 'ok') return 'ok';
  if (outcome === 'INPUT_REQUIRED') return 'asked';
  return Object.hasOwn(REFUSED, outcome) ? 'refused' : 'failed';
}
