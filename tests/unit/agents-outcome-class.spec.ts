import { describe, it, expect } from 'vitest';
import {
  FAILED_CODES as MAIN_FAILED,
  REFUSED_CODES as MAIN_REFUSED,
  outcomeKind as mainKind,
} from '../../electron/agent/outcomeClass';
import { FAILED_CODES, outcomeKind, REFUSED_CODES } from '../../src/features/agents/outcomeClass';

describe('the renderer\'s outcome class (X27 §17.5, X30 §19.2)', () => {
  it('holds the same two lists as main, so a code is on one side of the line in both', () => {
    expect(REFUSED_CODES).toEqual(MAIN_REFUSED);
    expect(FAILED_CODES).toEqual(MAIN_FAILED);
  });

  it('classes each code as main does, and the other outcomes too', () => {
    for (const code of [...REFUSED_CODES, ...FAILED_CODES, 'ok', 'INPUT_REQUIRED', 'FUTURE_CODE', '', 'constructor', '__proto__']) {
      expect(outcomeKind(code), code).toBe(mainKind(code));
    }
  });

  it('reads refused, failed, ok and asked', () => {
    expect(outcomeKind('NOT_SHARED')).toBe('refused');
    expect(outcomeKind('TIMEOUT')).toBe('failed');
    expect(outcomeKind('ok')).toBe('ok');
    expect(outcomeKind('INPUT_REQUIRED')).toBe('asked');
  });

  it('reads an outcome a later version adds as failed, and a prototype key as one too', () => {
    expect(outcomeKind('FUTURE_CODE')).toBe('failed');
    expect(outcomeKind('toString')).toBe('failed');
    expect(outcomeKind('ok ')).toBe('failed');
  });
});
