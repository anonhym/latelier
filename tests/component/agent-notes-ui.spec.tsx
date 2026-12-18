// X31 §6 and §7: the Agent page's Notes section, the Unreviewed Notes dialog, the session page's
// Notes block and `submit_notes` summary, and the toast for a new Note Proposal.
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { notifications } from '@mantine/notifications';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { agentState, token } from '../helpers/agentsWorkspace';
import { callRow } from '../helpers/agentProposalFixture';
import { noteLine, noteProposal, unreviewedNote } from '../helpers/noteProposalFixture';
import { AgentPage } from '../../src/features/agents/AgentPage';
import { AgentToastStack, type AgentToastHandlers } from '../../src/features/agents/AgentToastStack';
import { ActivityDetail } from '../../src/features/agents/ActivityDetail';
import { SessionNotes } from '../../src/features/agents/SessionNotes';
import { UnreviewedNotesDialog } from '../../src/features/agents/UnreviewedNotesDialog';
import { refreshNoteProposals, resetNoteProposalStore } from '../../src/features/agents/noteProposalStore';
import { refreshUnreviewedNotes, resetUnreviewedNotesStore } from '../../src/features/agents/unreviewedNotesStore';
import type { AgentNoteProposal, Note, NotesSetInput } from '@shared/types';

beforeEach(() => {
  resetNoteProposalStore();
  resetUnreviewedNotesStore();
});
afterEach(() => {
  notifications.clean();
  cleanup();
  uninstallAtelierMock();
  resetNoteProposalStore();
  resetUnreviewedNotesStore();
  vi.restoreAllMocks();
});

const TOKEN = token('t1', 'laptop-claude', { createdAt: '2026-11-01T00:00:00.000Z' });

async function load(notes: Note[]) {
  await act(async () => {
    await refreshUnreviewedNotes();
  });
  return notes;
}

describe('the Agent page, Notes', () => {
  function mountAgent(t = TOKEN, notes: Note[] = [], unreadable: { tokenId: string; count: number }[] = []) {
    const setNoteTrust = vi.fn(async ({ allow }: { allow: boolean }) => ({ saveNotesUnreviewed: allow }));
    const deleteUnreviewed = vi.fn<(input: { tokenId: string; count: number }) => Promise<{ deleted: number }>>(async () => ({ deleted: notes.length }));
    installAtelierMock({
      agentAccess: { setNoteTrust, listSessions: async () => [] },
      notes: { listUnreviewed: async () => ({ notes, unreadable }), deleteUnreviewed },
    });
    render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={agentState({ tokens: [t] })} onNavigate={vi.fn()} />);
    return { setNoteTrust, deleteUnreviewed };
  }

  it('turning "Save Notes without asking" on or off goes through setNoteTrust, and the dialog decides', async () => {
    const m = mountAgent();
    const toggle = screen.getByRole('switch', { name: /Save Notes without asking/ }) as HTMLInputElement;
    expect(toggle.checked).toBe(false);
    fireEvent.click(toggle);
    await waitFor(() => expect(m.setNoteTrust).toHaveBeenCalledWith({ tokenId: 't1', allow: true }));
  });

  it('shows the setting as it is in force, and turns it off with allow false', async () => {
    const m = mountAgent({ ...TOKEN, saveNotesUnreviewed: true });
    const toggle = screen.getByRole('switch', { name: /Save Notes without asking/ }) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    await waitFor(() => expect(m.setNoteTrust).toHaveBeenCalledWith({ tokenId: 't1', allow: false }));
  });

  it('says so when the setting could not be changed', async () => {
    installAtelierMock({
      agentAccess: {
        setNoteTrust: async () => {
          throw { code: 'SYSTEM', message: 'Could not reach main.' };
        },
        listSessions: async () => [],
      },
    });
    render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={agentState({ tokens: [TOKEN] })} onNavigate={vi.fn()} />);
    fireEvent.click(screen.getByRole('switch', { name: /Save Notes without asking/ }));
    expect(await screen.findByText('Could not reach main.')).toBeTruthy();
  });

  it('counts the unreviewed notes, and offers Review and Delete only when there are some', () => {
    mountAgent();
    expect(screen.getByTestId('agent-unreviewed-count').textContent).toBe('0 unreviewed notes');
    expect((screen.getByRole('button', { name: 'Review' }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Delete unreviewed Notes (0)…' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('counts from the token until the list is read, then from the list', async () => {
    const notes = [unreviewedNote(), unreviewedNote({ id: 'n2' }), unreviewedNote({ id: 'other', authorTokenId: 't2' })];
    mountAgent({ ...TOKEN, unreviewedNoteCount: 5 }, notes);
    expect(screen.getByTestId('agent-unreviewed-count').textContent).toBe('5 unreviewed notes');
    await load(notes);
    expect(screen.getByTestId('agent-unreviewed-count').textContent).toBe('2 unreviewed notes');
  });

  it('counts the notes that cannot be opened too, and Delete unreviewed Notes confirms that total', async () => {
    const notes = [unreviewedNote()];
    const m = mountAgent(TOKEN, notes, [{ tokenId: 't1', count: 2 }, { tokenId: 't2', count: 9 }]);
    await load(notes);
    expect(screen.getByTestId('agent-unreviewed-count').textContent).toBe('3 unreviewed notes');
    fireEvent.click(screen.getByRole('button', { name: 'Delete unreviewed Notes (3)…' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.deleteUnreviewed).toHaveBeenCalledWith({ tokenId: 't1', count: 3 }));
  });

  it('Delete unreviewed Notes asks first and deletes only that Agent\'s notes after the confirm', async () => {
    const notes = [unreviewedNote(), unreviewedNote({ id: 'n2' })];
    const m = mountAgent(TOKEN, notes);
    await load(notes);
    fireEvent.click(screen.getByRole('button', { name: 'Delete unreviewed Notes (2)…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete 2 notes laptop-claude saved without review?' });
    expect(dialog.textContent).toContain('This cannot be undone');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(m.deleteUnreviewed).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Delete unreviewed Notes (2)…' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    // The count on the button is the count main checks against.
    await waitFor(() => expect(m.deleteUnreviewed).toHaveBeenCalledWith({ tokenId: 't1', count: 2 }));
  });

  it('says nothing was deleted when main finds the Agent\'s notes changed since they were shown', async () => {
    const notes = [unreviewedNote()];
    const m = mountAgent(TOKEN, notes);
    m.deleteUnreviewed.mockRejectedValueOnce({ code: 'CONFLICT', message: 'changed' });
    await load(notes);
    fireEvent.click(screen.getByRole('button', { name: 'Delete unreviewed Notes (1)…' }));
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByText(/These notes changed while you were deciding/)).toBeTruthy();
  });

  it('Review opens the Agent\'s Unreviewed Notes', async () => {
    const notes = [unreviewedNote()];
    mountAgent(TOKEN, notes);
    await load(notes);
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    expect((await screen.findByRole('dialog')).textContent).toContain('laptop-claude saved 1 note you have not reviewed');
  });
});

describe('the Unreviewed Notes dialog', () => {
  async function mountDialog(
    notes: Note[],
    over: { set?: (input: NotesSetInput) => Promise<Note>; unreadable?: number; review?: () => Promise<Note> } = {},
  ) {
    const set = vi.fn(over.set ?? (async () => unreviewedNote({ reviewed: true })));
    const remove = vi.fn(async () => undefined);
    const keep = vi.fn(over.review ?? (async () => unreviewedNote({ reviewed: true })));
    const deleteUnreviewed = vi.fn(async () => ({ deleted: notes.length }));
    installAtelierMock({
      notes: {
        listUnreviewed: async () => ({ notes, unreadable: over.unreadable ? [{ tokenId: 't1', count: over.unreadable }] : [] }),
        set,
        delete: remove,
        review: keep,
        deleteUnreviewed,
      },
      families: { list: async () => [{ id: 'f1', name: 'Production', memberIds: ['c1'] } as never] },
      conn: { list: async () => [{ id: 'c1', name: 'Shop (prod)' } as never] },
    });
    render(<UnreviewedNotesDialog tokenId="t1" agent="laptop-claude" onClose={vi.fn()} />);
    await load(notes);
    return { set, remove, keep, deleteUnreviewed };
  }

  it('names each Note\'s owner and path and draws the text as text', async () => {
    await mountDialog([unreviewedNote({ text: '<script>x</script> Where.' }), unreviewedNote({ id: 'n2', owner: { connectionId: 'c1' }, field: '', collection: 'orders' })]);
    const rows = await screen.findAllByTestId('unreviewed-note');
    await waitFor(() => expect(rows[0]!.textContent).toContain('Production · shop.orders.status'));
    expect(rows[0]!.textContent).toContain('<script>x</script> Where.');
    expect(document.querySelector('script')).toBeNull();
    expect(rows[1]!.textContent).toContain('Shop (prod) · shop.orders');
  });

  it('Edit saves the text through notes.set for the same owner and target', async () => {
    const m = await mountDialog([unreviewedNote()]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: shop.orders.status' }));
    const area = screen.getByRole('textbox', { name: 'Note on shop.orders.status' });
    fireEvent.change(area, { target: { value: 'Mine now.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(m.set).toHaveBeenCalledWith({ owner: { familyId: 'f1' }, dbName: 'shop', collection: 'orders', field: 'status', text: 'Mine now.' }));
  });

  it('Edit starts from the text shown now when the Agent replaced the Note after the dialog opened', async () => {
    let current: Note[] = [unreviewedNote({ text: 'First text.' })];
    installAtelierMock({
      notes: { listUnreviewed: async () => ({ notes: current, unreadable: [] }), set: vi.fn(), delete: vi.fn(), review: vi.fn(), deleteUnreviewed: vi.fn() },
      families: { list: async () => [{ id: 'f1', name: 'Production', memberIds: ['c1'] } as never] },
      conn: { list: async () => [{ id: 'c1', name: 'Shop (prod)' } as never] },
    });
    render(<UnreviewedNotesDialog tokenId="t1" agent="laptop-claude" onClose={vi.fn()} />);
    await load(current);
    await screen.findByText('First text.');

    current = [unreviewedNote({ text: 'Replaced by the Agent.' })];
    await act(async () => {
      await refreshUnreviewedNotes();
    });
    await screen.findByText('Replaced by the Agent.');
    fireEvent.click(screen.getByRole('button', { name: 'Edit: shop.orders.status' }));
    expect((screen.getByRole('textbox', { name: 'Note on shop.orders.status' }) as HTMLTextAreaElement).value).toBe('Replaced by the Agent.');
  });

  it('Edit warns when the value scan finds something, and Save anyway sends allowDetected', async () => {
    const set = vi
      .fn<(input: NotesSetInput) => Promise<Note>>()
      .mockRejectedValueOnce({ code: 'VALIDATION', message: 'detected', details: { kinds: ['email'] } })
      .mockResolvedValueOnce(unreviewedNote({ reviewed: true }));
    await mountDialog([unreviewedNote()], { set });
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: shop.orders.status' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note on shop.orders.status' }), { target: { value: 'write to a@b.co' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('an email address');
    fireEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
    await waitFor(() => expect(set).toHaveBeenLastCalledWith(expect.objectContaining({ text: 'write to a@b.co', allowDetected: true })));
  });

  it('Cancel leaves the Note as it was', async () => {
    const m = await mountDialog([unreviewedNote()]);
    fireEvent.click(await screen.findByRole('button', { name: 'Edit: shop.orders.status' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note on shop.orders.status' }), { target: { value: 'Nope.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(m.set).not.toHaveBeenCalled();
    expect(screen.getByText('Where the order is.')).toBeTruthy();
  });

  it('Delete of a family Note asks "for every connection in {family}" first; a connection\'s own does not ask', async () => {
    const m = await mountDialog([unreviewedNote(), unreviewedNote({ id: 'n2', owner: { connectionId: 'c1' }, field: 'total' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete: shop.orders.status' }));
    const dialog = await screen.findByRole('dialog', { name: /Delete this note for every connection in/ });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.remove).toHaveBeenCalledWith({ id: 'n1' }));

    fireEvent.click(screen.getByRole('button', { name: 'Delete: shop.orders.total' }));
    await waitFor(() => expect(m.remove).toHaveBeenCalledWith({ id: 'n2' }));
  });

  it('Keep sends the version the user was shown', async () => {
    const m = await mountDialog([unreviewedNote({ updatedAt: '2026-11-27T10:05:00.000Z' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'Keep: shop.orders.status' }));
    await waitFor(() => expect(m.keep).toHaveBeenCalledWith({ id: 'n1', updatedAt: '2026-11-27T10:05:00.000Z' }));
  });

  it('says the note changed when Keep is refused with CONFLICT, and lists again', async () => {
    const m = await mountDialog([unreviewedNote()], { review: async () => Promise.reject({ code: 'CONFLICT', message: 'changed' }) });
    fireEvent.click(await screen.findByRole('button', { name: 'Keep: shop.orders.status' }));
    expect((await screen.findByRole('alert')).textContent).toBe('This note changed while you were looking at it. Check it again.');
    expect(m.keep).toHaveBeenCalledTimes(1);
  });

  it('says how many notes cannot be opened, keeps Delete all on for them, and confirms readable plus unreadable', async () => {
    const m = await mountDialog([unreviewedNote()], { unreadable: 2 });
    expect((await screen.findByTestId('unreadable-unreviewed')).textContent).toBe('2 notes cannot be opened. They are deleted too.');
    fireEvent.click(await screen.findByRole('button', { name: 'Delete unreviewed Notes (3)…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Delete 3 notes laptop-claude saved without review?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.deleteUnreviewed).toHaveBeenCalledWith({ tokenId: 't1', count: 3 }));
  });

  it('keeps Delete all enabled when only unreadable notes are left', async () => {
    await mountDialog([], { unreadable: 1 });
    expect((await screen.findByTestId('unreadable-unreviewed')).textContent).toBe('1 note cannot be opened. It is deleted too.');
    expect((screen.getByRole('button', { name: 'Delete unreviewed Notes (1)…' }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.queryByText('No unreviewed notes.')).toBeNull();
  });

  it('Delete all is reachable from here, behind its confirm', async () => {
    const m = await mountDialog([unreviewedNote()]);
    fireEvent.click(await screen.findByRole('button', { name: 'Delete unreviewed Notes (1)…' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Delete 1 note laptop-claude saved without review?' })).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(m.deleteUnreviewed).toHaveBeenCalledWith({ tokenId: 't1', count: 1 }));
  });
});

describe('the session page, Notes', () => {
  const listFor = (list: AgentNoteProposal[]) => vi.fn(async () => list);

  it('lists the session\'s Note Proposals with their line statuses, and Review while one is open', async () => {
    const open = noteProposal({ lines: [noteLine({ field: 'status' }), noteLine({ field: 'total', status: 'accepted' })] });
    const done = noteProposal({ id: 'np2', status: 'decided', collection: 'customers', lines: [noteLine({ field: '', status: 'declined' })] });
    const list = listFor([open, done]);
    installAtelierMock({ agentNoteProposals: { list: async (q) => (q.status === 'open' ? [open] : await list()) } });
    render(<SessionNotes sessionId="s1" />);
    await act(async () => {
      await refreshNoteProposals();
    });
    const [first, second] = await screen.findAllByTestId('session-note-proposal');
    expect(first!.textContent).toContain('shop.orders · waiting for you');
    expect(first!.textContent).toContain('status: waiting for you');
    expect(first!.textContent).toContain('total: saved');
    expect(within(first!).getByRole('button', { name: 'Review: shop.orders' })).toBeTruthy();
    expect(second!.textContent).toContain('shop.customers · decided');
    expect(second!.textContent).toContain('Collection: declined');
    expect(within(second!).queryByRole('button')).toBeNull();
    fireEvent.click(within(first!).getByRole('button', { name: 'Review: shop.orders' }));
    expect((await screen.findByRole('dialog')).textContent).toContain('laptop-claude proposes 1 note on shop.orders');
  });

  it('asks for this session\'s Proposals of every status, and draws nothing when it filed none', async () => {
    const list = vi.fn(async () => []);
    installAtelierMock({ agentNoteProposals: { list } });
    render(<SessionNotes sessionId="s9" />);
    await waitFor(() => expect(list).toHaveBeenCalledWith({ sessionId: 's9', status: 'all' }));
    expect(screen.queryByTestId('session-notes')).toBeNull();
  });
});

describe('a submit_notes call, opened', () => {
  it('lists the fields as Saved, Waiting for you and Unchanged, with Review while its Proposal is open', async () => {
    const open = noteProposal();
    installAtelierMock({ agentNoteProposals: { list: async () => [open] } });
    await act(async () => {
      await refreshNoteProposals();
    });
    const row = callRow({
      tool: 'submit_notes',
      resultSummary: {
        items: [
          { field: 'a', status: 'saved' },
          { field: 'status', status: 'waiting for the user' },
          { field: '', status: 'unchanged' },
        ],
        proposalId: 'np1',
      },
    });
    render(<ActivityDetail row={row} pending={false} onOpenQuery={vi.fn()} />);
    const summary = screen.getByTestId('note-submit-summary');
    expect(summary.textContent).toContain('Saved: a · Waiting for you: status · Unchanged: the collection');
    fireEvent.click(within(summary).getByRole('button', { name: 'Review' }));
    expect(await screen.findByRole('dialog')).toBeTruthy();
  });

  it('offers no Review once the Proposal is no longer open, and nothing on another tool\'s row', () => {
    installAtelierMock({});
    const summary = { items: [{ field: 'a', status: 'saved' as const }], proposalId: 'gone' };
    const { unmount } = render(<ActivityDetail row={callRow({ tool: 'submit_notes', resultSummary: summary })} pending={false} onOpenQuery={vi.fn()} />);
    expect(within(screen.getByTestId('note-submit-summary')).queryByRole('button', { name: 'Review' })).toBeNull();
    unmount();
    render(<ActivityDetail row={callRow({ tool: 'find', resultSummary: summary })} pending={false} onOpenQuery={vi.fn()} />);
    expect(screen.queryByTestId('note-submit-summary')).toBeNull();
  });
});

describe('the toast for a Note Proposal', () => {
  const handlers: AgentToastHandlers = { onOpenConnection: vi.fn(), onViewSession: vi.fn(), onReview: vi.fn(), onOpenAgents: vi.fn(), onOpenQuery: vi.fn() };
  function mount(noteProposals: AgentNoteProposal[], loaded = true) {
    const later = vi.fn(async () => ({ ok: true as const }));
    installAtelierMock({ agentNoteProposals: { later, list: async () => [] } });
    const ui = (list: AgentNoteProposal[], isLoaded: boolean) => (
      <AgentToastStack state={agentState()} proposals={[]} proposalsLoaded noteProposals={list} noteProposalsLoaded={isLoaded} needsYouVisible={false} handlers={handlers} />
    );
    const view = render(ui(noteProposals, loaded));
    return { later, update: (list: AgentNoteProposal[]) => view.rerender(ui(list, true)) };
  }

  it('toasts a new Note Proposal like a Proposal, but not one open at launch', () => {
    const m = mount([noteProposal({ id: 'old' })]);
    expect(screen.queryByTestId('agent-toast-note-proposal')).toBeNull();
    m.update([noteProposal({ id: 'new', createdAt: new Date().toISOString() }), noteProposal({ id: 'old' })]);
    const toast = screen.getByTestId('agent-toast-note-proposal');
    expect(toast.textContent).toContain('laptop-claude proposes 2 notes on shop.orders');
  });

  it('Review opens the review dialog and hides the toast; Not now sets it aside', async () => {
    const m = mount([]);
    m.update([noteProposal({ createdAt: new Date().toISOString() })]);
    fireEvent.click(within(screen.getByTestId('agent-toast-note-proposal')).getByRole('button', { name: 'Review' }));
    expect(screen.queryByTestId('agent-toast-note-proposal')).toBeNull();
    expect((await screen.findByRole('dialog')).textContent).toContain('proposes 2 notes on shop.orders');
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(m.later).toHaveBeenCalledWith({ id: 'np1' }));
  });

  it('Not now on the toast puts the Proposal off and hides the toast', async () => {
    const m = mount([]);
    m.update([noteProposal({ createdAt: new Date().toISOString() })]);
    fireEvent.click(within(screen.getByTestId('agent-toast-note-proposal')).getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(m.later).toHaveBeenCalledWith({ id: 'np1' }));
    expect(screen.queryByTestId('agent-toast-note-proposal')).toBeNull();
  });

  it('the ✕ hides it without deciding', () => {
    const m = mount([]);
    m.update([noteProposal({ createdAt: new Date().toISOString() })]);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss Note Proposal from laptop-claude' }));
    expect(screen.queryByTestId('agent-toast-note-proposal')).toBeNull();
    expect(m.later).not.toHaveBeenCalled();
  });

  it('returns focus to the toast region when the review closes, since the toast is gone by then', async () => {
    const m = mount([]);
    m.update([noteProposal({ createdAt: new Date().toISOString() })]);
    fireEvent.click(within(screen.getByTestId('agent-toast-note-proposal')).getByRole('button', { name: 'Review' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'Agent requests' }));
  });

  it('folds two or more from one Agent into one toast, whose Open goes to Agents and hides only that Agent\'s', () => {
    const m = mount([]);
    const now = new Date().toISOString();
    m.update([
      noteProposal({ id: 'a1', tokenId: 'tA', tokenName: 'alpha', createdAt: now }),
      noteProposal({ id: 'a2', tokenId: 'tA', tokenName: 'alpha', createdAt: now }),
      noteProposal({ id: 'b1', tokenId: 'tB', tokenName: 'beta', createdAt: now }),
    ]);
    const fold = screen.getByTestId('agent-toast-note-proposal-fold');
    expect(fold.textContent).toContain('2 Note Proposals from alpha');
    expect(screen.getAllByTestId('agent-toast-note-proposal')).toHaveLength(1);
    fireEvent.click(within(fold).getByRole('button', { name: 'Open' }));
    expect(handlers.onOpenAgents).toHaveBeenCalled();
    expect(screen.queryByTestId('agent-toast-note-proposal-fold')).toBeNull();
    expect(screen.getAllByTestId('agent-toast-note-proposal')).toHaveLength(1);
  });
});
