import { describe, expect, it } from 'vitest';
import type { AgentNoteProposalStatus } from '@shared/types';
import {
  expiresAt,
  isExpired,
  isOpen,
  limitReached,
  lineIsObsolete,
  linesLimitReached,
  MAX_LINES_PER_NOTE_PROPOSAL,
  MAX_OPEN_NOTE_PROPOSALS_PER_TOKEN,
  needsNewProposal,
  nextStatus,
  NOTE_PROPOSAL_TTL_DAYS,
  OPEN_NOTE_STATUSES,
  submitItemAction,
  suggestProposalSavedFor,
  suggestSavedFor,
  sweepEvent,
  touchTime,
  type NoteProposalEvent,
} from '../../electron/agent/noteProposalLifecycle';

const STATUSES: AgentNoteProposalStatus[] = ['pending', 'later', 'decided', 'expired'];
const EVENTS: NoteProposalEvent[] = ['later', 'reopen', 'decide', 'expire'];
const DAY = 24 * 60 * 60 * 1000;

describe('a Note Proposal lifecycle (X31 §5.5)', () => {
  it('is open while pending or set aside, and closed once decided or expired', () => {
    expect(STATUSES.filter(isOpen)).toEqual(['pending', 'later']);
    expect([...OPEN_NOTE_STATUSES]).toEqual(['pending', 'later']);
  });

  it('moves only along §5.5: Not now from pending, reopen from later, decide and expire from either open state', () => {
    const table = Object.fromEntries(STATUSES.map((s) => [s, Object.fromEntries(EVENTS.map((e) => [e, nextStatus(s, e)]))]));
    expect(table).toEqual({
      pending: { later: 'later', reopen: null, decide: 'decided', expire: 'expired' },
      later: { later: null, reopen: 'pending', decide: 'decided', expire: 'expired' },
      decided: { later: null, reopen: null, decide: null, expire: null },
      expired: { later: null, reopen: null, decide: null, expire: null },
    });
  });

  it('expires 30 days after the last touch, and a later touch moves the date', () => {
    expect(NOTE_PROPOSAL_TTL_DAYS).toBe(30);
    expect(expiresAt('2026-12-01T10:00:00.000Z')).toBe('2026-12-31T10:00:00.000Z');
    expect(expiresAt('2026-12-15T08:30:00.000Z')).toBe('2027-01-14T08:30:00.000Z');
  });

  it('counts the expiry instant itself as expired, and the millisecond before as not', () => {
    const at = '2026-12-31T10:00:00.000Z';
    const ms = Date.parse(at);
    expect(isExpired(ms - 1, at)).toBe(false);
    expect(isExpired(ms, at)).toBe(true);
    expect(isExpired(ms + DAY, at)).toBe(true);
  });

  describe('the sweep', () => {
    const now = Date.parse('2026-12-18T00:00:00.000Z');
    const future = '2027-01-01T00:00:00.000Z';
    const past = '2026-12-01T00:00:00.000Z';

    it('expires an open Proposal whose 30 days are up, on the injected clock', () => {
      expect(sweepEvent({ status: 'pending', expiresAt: past, connectionExists: true }, now)).toBe('expire');
      expect(sweepEvent({ status: 'later', expiresAt: past, connectionExists: true }, now)).toBe('expire');
      expect(sweepEvent({ status: 'pending', expiresAt: future, connectionExists: true }, now)).toBeNull();
      // The same row read a month later has expired: nothing but the clock moved.
      expect(sweepEvent({ status: 'pending', expiresAt: future, connectionExists: true }, now + 30 * DAY)).toBe('expire');
    });

    it('expires an open Proposal whose Connection was deleted, however young', () => {
      expect(sweepEvent({ status: 'pending', expiresAt: future, connectionExists: false }, now)).toBe('expire');
      expect(sweepEvent({ status: 'later', expiresAt: future, connectionExists: false }, now)).toBe('expire');
    });

    it('never touches a decided or expired Proposal', () => {
      for (const status of ['decided', 'expired'] as const) {
        expect(sweepEvent({ status, expiresAt: past, connectionExists: false }, now)).toBeNull();
      }
    });
  });

  describe('a line made obsolete', () => {
    it('when the visible Note now says the same, compared trimmed', () => {
      expect(lineIsObsolete('The order status.', 'The order status.')).toBe(true);
      expect(lineIsObsolete('  The order status.\n', 'The order status.')).toBe(true);
      expect(lineIsObsolete('The order status.', ' The order status. ')).toBe(true);
    });

    it('never when the texts differ, case included, or when no Note is visible', () => {
      expect(lineIsObsolete('The order status.', 'The order state.')).toBe(false);
      expect(lineIsObsolete('The order status.', 'the order status.')).toBe(false);
      expect(lineIsObsolete('The order status.', null)).toBe(false);
      expect(lineIsObsolete('', null)).toBe(false);
    });
  });

  describe('what one submitted item does (X31 §5.4)', () => {
    it('is unchanged when the visible Note already says it, whatever the trust', () => {
      for (const canSaveDirectly of [true, false]) {
        expect(submitItemAction({ text: 'Status.', current: ' Status. ', canSaveDirectly })).toBe('unchanged');
      }
    });

    it('is saved when §6.2 allows it, otherwise a line', () => {
      expect(submitItemAction({ text: 'Status.', current: null, canSaveDirectly: true })).toBe('save');
      expect(submitItemAction({ text: 'Status.', current: 'Other.', canSaveDirectly: true })).toBe('save');
      expect(submitItemAction({ text: 'Status.', current: null, canSaveDirectly: false })).toBe('line');
      expect(submitItemAction({ text: 'Status.', current: 'Other.', canSaveDirectly: false })).toBe('line');
    });
  });

  describe('the 20 cap', () => {
    it('stops a new Proposal at 20 open, and lets the 20th through', () => {
      expect(MAX_OPEN_NOTE_PROPOSALS_PER_TOKEN).toBe(20);
      expect(limitReached(0)).toBe(false);
      expect(limitReached(19)).toBe(false);
      expect(limitReached(20)).toBe(true);
      expect(limitReached(21)).toBe(true);
    });

    it('applies only to a new Proposal: lines added to an open one, or a call with no line, need none', () => {
      expect(needsNewProposal({ hasOpenForTarget: false, anyLine: true })).toBe(true);
      expect(needsNewProposal({ hasOpenForTarget: true, anyLine: true })).toBe(false);
      expect(needsNewProposal({ hasOpenForTarget: false, anyLine: false })).toBe(false);
      expect(needsNewProposal({ hasOpenForTarget: true, anyLine: false })).toBe(false);
    });
  });
});

describe('a Note Proposal\u2019s lines (X31 §5.4)', () => {
  it('holds at most 200 lines: reaching 200 passes, one past it does not', () => {
    expect(MAX_LINES_PER_NOTE_PROPOSAL).toBe(200);
    expect(linesLimitReached(0, 50)).toBe(false);
    expect(linesLimitReached(150, 50)).toBe(false);
    expect(linesLimitReached(199, 1)).toBe(false);
    expect(linesLimitReached(200, 1)).toBe(true);
    expect(linesLimitReached(151, 50)).toBe(true);
  });

  it('counts only lines added: new text for held fields never reaches the cap', () => {
    expect(linesLimitReached(200, 0)).toBe(false);
  });
});

describe('touching an open Proposal', () => {
  const at = Date.parse('2026-12-01T10:00:00.000Z');
  it('stamps now when the clock moved past the last touch', () => {
    expect(touchTime(at + 5000, '2026-12-01T10:00:00.000Z')).toBe('2026-12-01T10:00:05.000Z');
  });

  it('stamps one millisecond past the last touch when the clock has not moved, or went back', () => {
    expect(touchTime(at, '2026-12-01T10:00:00.000Z')).toBe('2026-12-01T10:00:00.001Z');
    expect(touchTime(at - 60_000, '2026-12-01T10:00:00.000Z')).toBe('2026-12-01T10:00:00.001Z');
  });
});

describe('who a line is best saved for', () => {
  it('is the Family only for a Connection in one that holds no row of its own for the target', () => {
    expect(suggestSavedFor({ inFamily: true, connectionHoldsRow: false })).toBe('family');
    expect(suggestSavedFor({ inFamily: true, connectionHoldsRow: true })).toBe('connection');
    expect(suggestSavedFor({ inFamily: false, connectionHoldsRow: false })).toBe('connection');
    expect(suggestSavedFor({ inFamily: false, connectionHoldsRow: true })).toBe('connection');
  });

  it('is the Family for a Proposal only when it is in one and every pending line suggests it', () => {
    expect(suggestProposalSavedFor(true, ['family', 'family'])).toBe('family');
    expect(suggestProposalSavedFor(true, ['family', 'connection'])).toBe('connection');
    expect(suggestProposalSavedFor(true, [])).toBe('family');
    expect(suggestProposalSavedFor(false, [])).toBe('connection');
    expect(suggestProposalSavedFor(false, ['family'])).toBe('connection');
  });
});
