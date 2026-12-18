// Test-only builders for Note Proposals (X31 §5.5) and Unreviewed Notes.
import type { AgentNoteProposal, AgentNoteProposalLine, Note } from '@shared/types';

export function noteLine(over: Partial<AgentNoteProposalLine> = {}): AgentNoteProposalLine {
  return { id: `l-${over.field ?? 'status'}`, field: 'status', text: 'Where the order is.', status: 'pending', noteId: null, current: null, familyCurrent: null, suggestedSavedFor: 'family', ...over };
}

export function noteProposal(over: Partial<AgentNoteProposal> = {}): AgentNoteProposal {
  return {
    id: 'np1',
    status: 'pending',
    connectionId: 'c-shop',
    connectionName: 'Shop (prod)',
    dbName: 'shop',
    collection: 'orders',
    tokenId: 't1',
    tokenName: 'laptop-claude',
    sessionId: 's1',
    clientName: 'claude-code',
    createdAt: '2026-11-27T10:00:00.000Z',
    updatedAt: '2026-11-27T10:00:00.000Z',
    decidedAt: null,
    expiresAt: '2026-12-27T10:00:00.000Z',
    familyId: 'f1',
    suggestedSavedFor: 'family',
    lines: [noteLine({ field: 'status' }), noteLine({ field: 'total', text: 'Order total in cents.' })],
    ...over,
  };
}

export function unreviewedNote(over: Partial<Note> = {}): Note {
  return {
    id: 'n1',
    owner: { familyId: 'f1' },
    dbName: 'shop',
    collection: 'orders',
    field: 'status',
    text: 'Where the order is.',
    hidden: false,
    reviewed: false,
    authorKind: 'agent',
    authorTokenId: 't1',
    authorName: 'laptop-claude',
    createdAt: '2026-11-27T10:00:00.000Z',
    updatedAt: '2026-11-27T10:00:00.000Z',
    ...over,
  };
}
