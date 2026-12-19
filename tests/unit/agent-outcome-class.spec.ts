import { describe, it, expect } from 'vitest';
import { AGENT_ERROR_CODES } from '../../electron/agent/errorMap';
import {
  FAILED_CODES,
  FAILED_OUTCOME_SQL,
  outcomeKind,
  REFUSED_CODES,
  REFUSED_OUTCOME_SQL,
} from '../../electron/agent/outcomeClass';

const REFUSED_BY_SPEC = [
  'NOT_SHARED',
  'NOT_OPEN',
  'ACCESS_OFF',
  'NAMESPACE_DENIED',
  'STAGE_NOT_ALLOWED',
  'JS_NOT_ALLOWED',
  'INVALID_INPUT',
  'PROPOSAL_DECLINED',
  'ALREADY_CONFIGURED',
  'PROPOSAL_LIMIT',
  'NOTE_HAS_VALUE',
  'QUERY_DECLINED',
  'QUERY_LIMIT',
];
const FAILED_BY_SPEC = ['TIMEOUT', 'DB_ERROR', 'UNREACHABLE', 'INTERNAL', 'BUSY', 'CANCELLED'];

const sorted = (xs: readonly string[]) => [...xs].sort((a, b) => a.localeCompare(b));
const listed = (sql: string) => [...sql.matchAll(/'([A-Za-z_]+)'/g)].map((m) => m[1]!);

describe('outcomeKind (X27 §17.5)', () => {
  it.each(REFUSED_BY_SPEC)('classes %s as refused', (code) => {
    expect(outcomeKind(code)).toBe('refused');
  });

  it.each(FAILED_BY_SPEC)('classes %s as failed', (code) => {
    expect(outcomeKind(code)).toBe('failed');
  });

  it('keeps ok and a paused call\'s asking round out of both', () => {
    expect(outcomeKind('ok')).toBe('ok');
    expect(outcomeKind('INPUT_REQUIRED')).toBe('asked');
  });

  it('classes an outcome a later version adds as failed, and never reads a prototype key as a code', () => {
    expect(outcomeKind('FUTURE_CODE')).toBe('failed');
    expect(outcomeKind('')).toBe('failed');
    expect(outcomeKind('constructor')).toBe('failed');
    expect(outcomeKind('__proto__')).toBe('failed');
    expect(outcomeKind('OK')).toBe('failed');
  });

  it('classes every code an Agent can receive exactly once', () => {
    const all = [...AGENT_ERROR_CODES].sort((a, b) => a.localeCompare(b));
    expect(sorted([...REFUSED_CODES, ...FAILED_CODES])).toEqual(all);
    expect(REFUSED_CODES.filter((c) => FAILED_CODES.includes(c))).toEqual([]);
    for (const code of AGENT_ERROR_CODES) expect(['refused', 'failed']).toContain(outcomeKind(code));
  });

  it('holds the lists X27 §17.5 names', () => {
    expect(REFUSED_CODES).toEqual(sorted(REFUSED_BY_SPEC));
    expect(FAILED_CODES).toEqual(sorted(FAILED_BY_SPEC));
  });
});

describe('the SQL fragments', () => {
  it('list the refused codes, sorted, and nothing else', () => {
    expect(REFUSED_OUTCOME_SQL).toBe(`outcome IN (${sorted(REFUSED_BY_SPEC).map((c) => `'${c}'`).join(', ')})`);
    expect(listed(REFUSED_OUTCOME_SQL)).toEqual(sorted(REFUSED_BY_SPEC));
  });

  it('exclude ok, the asking round and the refused codes from failed, so the two partition every error', () => {
    expect(FAILED_OUTCOME_SQL).toBe(`outcome NOT IN ('ok', 'INPUT_REQUIRED', ${sorted(REFUSED_BY_SPEC).map((c) => `'${c}'`).join(', ')})`);
    expect(listed(FAILED_OUTCOME_SQL)).toEqual(['ok', 'INPUT_REQUIRED', ...sorted(REFUSED_BY_SPEC)]);
  });

  it('start with the column name, so a table alias can qualify them', () => {
    expect(REFUSED_OUTCOME_SQL.startsWith('outcome ')).toBe(true);
    expect(FAILED_OUTCOME_SQL.startsWith('outcome ')).toBe(true);
  });
});
