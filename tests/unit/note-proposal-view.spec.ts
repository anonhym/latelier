// X31 §5.5, §6, §7: the words and rows every surface shows of a Note Proposal and of Unreviewed Notes.
import { describe, expect, it } from 'vitest';
import {
  declineAllTitle,
  deleteUnreviewedLabel,
  deleteUnreviewedTitle,
  initialTicked,
  lineLabel,
  lineStatusText,
  noteProposalCount,
  noteProposalTarget,
  notesCount,
  reviewRows,
  savedForChoice,
  submitFieldText,
  submitSummaryText,
  suggestedSavedFor,
  unreviewedGroups,
  unreviewedSentenceTail,
} from '../../src/features/agents/noteProposalView';
import { noteLine, noteProposal, unreviewedNote } from '../helpers/noteProposalFixture';

describe('words', () => {
  it('counts notes', () => {
    expect(notesCount(1)).toBe('1 note');
    expect(notesCount(0)).toBe('0 notes');
    expect(notesCount(3)).toBe('3 notes');
  });
  it('names the target by database, or database.collection', () => {
    expect(noteProposalTarget('shop', 'orders')).toBe('shop.orders');
    expect(noteProposalTarget('shop', '')).toBe('shop');
  });
  it('names a line by its field, else by what the Note sits on', () => {
    expect(lineLabel('status', 'orders')).toBe('status');
    expect(lineLabel('', 'orders')).toBe('Collection');
    expect(lineLabel('', '')).toBe('Database');
  });
  it('asks the Decline all and Delete questions in the user\'s words', () => {
    expect(declineAllTitle(1)).toBe('Decline all 1 proposed note?');
    expect(declineAllTitle(4)).toBe('Decline all 4 proposed notes?');
    expect(deleteUnreviewedLabel(3)).toBe('Delete unreviewed Notes (3)…');
    expect(deleteUnreviewedTitle(1, 'laptop-claude')).toBe('Delete 1 note laptop-claude saved without review?');
    expect(unreviewedSentenceTail(2)).toBe('saved 2 notes you have not reviewed');
  });
});

describe('noteProposalCount', () => {
  it('counts only the lines still waiting', () => {
    const p = noteProposal({ lines: [noteLine({ field: 'a' }), noteLine({ field: 'b', status: 'obsolete' }), noteLine({ field: 'c', status: 'accepted' }), noteLine({ field: 'd', status: 'declined' })] });
    expect(noteProposalCount(p)).toBe(1);
  });
});

describe('reviewRows', () => {
  it('pairs Now with Proposed, keeps pending and obsolete lines in order, and drops decided ones', () => {
    const p = noteProposal({
      lines: [
        noteLine({ field: 'status', current: { text: 'Old text.', origin: 'local', reviewed: true } }),
        noteLine({ field: '', text: 'The orders.', status: 'obsolete', current: { text: 'The orders.', origin: 'shared', reviewed: true } }),
        noteLine({ field: 'gone', status: 'accepted' }),
        noteLine({ field: 'no', status: 'declined' }),
        noteLine({ field: 'unread', text: null }),
      ],
    });
    expect(reviewRows(p)).toEqual([
      { field: 'status', label: 'status', now: 'Old text.', familyNow: null, proposed: 'Where the order is.', obsolete: false, disabled: false },
      { field: '', label: 'Collection', now: 'The orders.', familyNow: null, proposed: 'The orders.', obsolete: true, disabled: true },
      { field: 'unread', label: 'unread', now: null, familyNow: null, proposed: null, obsolete: false, disabled: true },
    ]);
  });

  it('shows the Family Note only when it differs from the Note now', () => {
    const lines = [
      noteLine({ field: 'a', current: { text: 'Mine.', origin: 'override', reviewed: true }, familyCurrent: { text: "Family's.", reviewed: true } }),
      noteLine({ field: 'b', current: { text: 'Same.', origin: 'shared', reviewed: true }, familyCurrent: { text: 'Same.', reviewed: true } }),
      noteLine({ field: 'c', familyCurrent: null }),
      noteLine({ field: 'd', familyCurrent: { text: 'Only the family has one.', reviewed: false } }),
    ];
    expect(reviewRows(noteProposal({ lines })).map((r) => r.familyNow)).toEqual(["Family's.", null, null, 'Only the family has one.']);
  });

  it('ticks every line that can be saved, and names an empty field as the collection', () => {
    const rows = reviewRows(noteProposal({ lines: [noteLine({ field: 'a' }), noteLine({ field: '' }), noteLine({ field: 'z', status: 'obsolete' }), noteLine({ field: 'u', text: null })] }));
    expect(initialTicked(rows)).toEqual(['a', '']);
  });
});

describe('where the Notes are saved', () => {
  it('uses the Family only when the Connection is in one and it was chosen', () => {
    expect(savedForChoice('f1', 'family')).toBe('family');
    expect(savedForChoice('f1', 'connection')).toBe('connection');
    expect(savedForChoice(null, 'family')).toBe('connection');
  });
  it('starts on the suggestion the Proposal carries', () => {
    expect(suggestedSavedFor(noteProposal())).toBe('family');
    expect(suggestedSavedFor(noteProposal({ suggestedSavedFor: 'connection' }))).toBe('connection');
  });
});

describe('submit_notes summary', () => {
  it('names the collection for an empty field', () => {
    expect(submitFieldText('')).toBe('the collection');
    expect(submitFieldText('a.b')).toBe('a.b');
    // A submission that named no collection is about the database.
    expect(submitFieldText('', '')).toBe('the database');
    expect(submitSummaryText({ items: [{ field: '', status: 'saved' }], proposalId: null }, '')).toBe('Saved: the database');
  });
  it('lists each group with its fields and leaves out an empty group', () => {
    expect(
      submitSummaryText({
        items: [
          { field: 'a', status: 'saved' },
          { field: 'b', status: 'saved' },
          { field: 'c', status: 'waiting for the user' },
          { field: '', status: 'unchanged' },
        ],
        proposalId: 'np1',
      }),
    ).toBe('Saved: a, b · Waiting for you: c · Unchanged: the collection');
    expect(submitSummaryText({ items: [{ field: 'x', status: 'unchanged' }], proposalId: null })).toBe('Unchanged: x');
    expect(submitSummaryText({ items: [], proposalId: null })).toBe('');
  });
  it('words each line status of a Proposal', () => {
    const words = (status: 'pending' | 'accepted' | 'declined' | 'obsolete') => lineStatusText({ field: 'status', status }, 'orders');
    expect(words('pending')).toBe('status: waiting for you');
    expect(words('accepted')).toBe('status: saved');
    expect(words('declined')).toBe('status: declined');
    expect(words('obsolete')).toBe('status: no longer needed');
    expect(lineStatusText({ field: '', status: 'pending' }, '')).toBe('Database: waiting for you');
  });
});

describe('unreviewedGroups', () => {
  it('skips reviewed Notes and Notes with no Agent author', () => {
    expect(unreviewedGroups([unreviewedNote({ reviewed: true }), unreviewedNote({ authorTokenId: null })])).toEqual([]);
  });
  it('orders equal times by token id', () => {
    const at = '2026-11-27T10:00:00.000Z';
    const groups = unreviewedGroups([unreviewedNote({ authorTokenId: 'b', updatedAt: at }), unreviewedNote({ authorTokenId: 'a', updatedAt: at })]);
    expect(groups.map((g) => g.tokenId)).toEqual(['a', 'b']);
  });
  it('keeps the newest time even when an older Note comes later', () => {
    const groups = unreviewedGroups([unreviewedNote({ updatedAt: '2026-11-27T11:00:00.000Z' }), unreviewedNote({ updatedAt: '2026-11-27T09:00:00.000Z' })]);
    expect(groups).toEqual([{ tokenId: 't1', agent: 'laptop-claude', count: 2, at: '2026-11-27T11:00:00.000Z' }]);
  });
  it('counts the Notes that cannot be opened with the readable ones of the same Agent', () => {
    const groups = unreviewedGroups([unreviewedNote()], new Map([['t1', 3]]));
    expect(groups).toEqual([{ tokenId: 't1', agent: 'laptop-claude', count: 4, at: '2026-11-27T10:00:00.000Z' }]);
  });
  it('makes a group for an Agent with only unreadable Notes, after the groups that have a time', () => {
    const groups = unreviewedGroups([unreviewedNote()], new Map([['gone', 2]]));
    expect(groups).toEqual([
      { tokenId: 't1', agent: 'laptop-claude', count: 1, at: '2026-11-27T10:00:00.000Z' },
      { tokenId: 'gone', agent: 'An Agent', count: 2, at: '' },
    ]);
  });
  it('ignores an unreadable count of zero', () => {
    expect(unreviewedGroups([], new Map([['gone', 0]]))).toEqual([]);
  });
});
