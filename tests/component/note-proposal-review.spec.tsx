// X31 §5.5: reviewing a Note Proposal. Every line ticked at first, Now beside Proposed, the Family
// by default, and only Save ticked writes. Agent texts are drawn as text; clicks and Escape stop at the dialog.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { notifications } from '@mantine/notifications';
import { cleanup, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { noteLine, noteProposal } from '../helpers/noteProposalFixture';
import { NoteProposalReviewDialog } from '../../src/features/agents/NoteProposalReviewDialog';
import { resetNoteProposalStore } from '../../src/features/agents/noteProposalStore';
import type { AgentNoteProposal, AgentNoteProposalDecideInput, AgentNoteProposalDecideResult } from '@shared/types';

afterEach(() => {
  // Mantine keeps at most a few toasts up and queues the rest: a toast of an earlier test would hide this one's.
  notifications.clean();
  cleanup();
  uninstallAtelierMock();
  resetNoteProposalStore();
  vi.restoreAllMocks();
});

type Decide = (input: AgentNoteProposalDecideInput) => Promise<AgentNoteProposalDecideResult>;

function mount(p: AgentNoteProposal = noteProposal(), over: { decide?: Decide } = {}) {
  const decide = vi.fn<Decide>(over.decide ?? (async () => ({ accepted: 2, declined: 0 })));
  const later = vi.fn(async () => ({ ok: true as const }));
  const reopen = vi.fn(async () => ({ ok: true as const }));
  installAtelierMock({ agentNoteProposals: { decide, later, reopen, list: async () => [] } });
  const onClose = vi.fn();
  render(<NoteProposalReviewDialog proposal={p} onClose={onClose} />);
  return { decide, later, reopen, onClose };
}

const box = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement;

describe('NoteProposalReviewDialog', () => {
  it('names the Agent, the count and the target, and ticks every line', () => {
    mount();
    const dialog = screen.getByRole('dialog');
    expect(dialog.textContent).toContain('laptop-claude proposes 2 notes on shop.orders');
    expect(box('status').checked).toBe(true);
    expect(box('total').checked).toBe(true);
  });

  it('puts the Note now beside the Note proposed, and says "No note yet" when there is none', () => {
    mount(
      noteProposal({
        lines: [noteLine({ field: 'status', current: { text: 'Old words.', origin: 'local', reviewed: true } }), noteLine({ field: 'total', text: 'Order total in cents.' })],
      }),
    );
    const [first, second] = screen.getAllByTestId('note-proposal-line');
    expect(first!.textContent).toContain('NowOld words.');
    expect(first!.textContent).toContain('ProposedWhere the order is.');
    expect(second!.textContent).toContain('NowNo note yet');
    expect(second!.textContent).toContain('ProposedOrder total in cents.');
  });

  it('shows the Family Note when the line carries one', () => {
    mount(noteProposal({ lines: [noteLine({ field: 'status', current: { text: 'Mine.', origin: 'override', reviewed: true }, familyCurrent: { text: 'The family version.', reviewed: true } })] }));
    expect(screen.getByTestId('note-proposal-line').textContent).toContain('Family Note nowThe family version.');
  });

  it('draws Agent text as text, never as markup', () => {
    mount(noteProposal({ tokenName: '<b>x</b>', lines: [noteLine({ field: 'status', text: '<img src=x onerror=alert(1)> **bold**' })] }));
    expect(document.querySelector('img')).toBeNull();
    expect(screen.getByRole('dialog').textContent).toContain('<img src=x onerror=alert(1)> **bold**');
    expect(screen.getByRole('dialog').textContent).toContain('<b>x</b> proposes 1 note');
  });

  it('Save ticked sends the ticked fields for the Family by default, with the Proposal\'s updatedAt', async () => {
    const m = mount();
    fireEvent.click(box('total'));
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith({ id: 'np1', acceptFields: ['status'], savedFor: 'family', updatedAt: '2026-11-27T10:00:00.000Z' }));
    await waitFor(() => expect(m.onClose).toHaveBeenCalled());
  });

  it('saves for this connection only when that radio is chosen', async () => {
    const m = mount();
    expect((screen.getByRole('radio', { name: 'The family' }) as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByRole('radio', { name: 'This connection only' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith(expect.objectContaining({ acceptFields: ['status', 'total'], savedFor: 'connection' })));
  });

  it('starts on the connection when the list suggests it', () => {
    mount(noteProposal({ suggestedSavedFor: 'connection' }));
    expect((screen.getByRole('radio', { name: 'This connection only' }) as HTMLInputElement).checked).toBe(true);
  });

  it('offers no choice, and saves for the connection, when the Connection is in no Family', async () => {
    const m = mount(noteProposal({ familyId: null }));
    expect(screen.queryByRole('radio')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith(expect.objectContaining({ savedFor: 'connection' })));
  });

  it('keeps an empty field (the Collection\'s own Note) and names it', async () => {
    const m = mount(noteProposal({ lines: [noteLine({ field: '', text: 'The orders.' })] }));
    expect(box('Collection').checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith(expect.objectContaining({ acceptFields: [''] })));
  });

  it('disables Save ticked when nothing is ticked', () => {
    mount(noteProposal({ lines: [noteLine({ field: 'status' })] }));
    fireEvent.click(box('status'));
    expect((screen.getByRole('button', { name: 'Save ticked' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows an obsolete line muted, unticked and disabled, and never sends it', async () => {
    const m = mount(noteProposal({ lines: [noteLine({ field: 'status' }), noteLine({ field: 'total', status: 'obsolete' })] }));
    expect(box('total').disabled).toBe(true);
    expect(box('total').checked).toBe(false);
    expect(screen.getByRole('dialog').textContent).toContain('Already the current note');
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith(expect.objectContaining({ acceptFields: ['status'] })));
  });

  it('cannot save a line whose text could not be read', () => {
    mount(noteProposal({ lines: [noteLine({ field: 'status', text: null })] }));
    expect(box('status').disabled).toBe(true);
    expect(screen.getByRole('dialog').textContent).toContain('The text could not be read');
  });

  it('Not now sets it aside and closes', async () => {
    const m = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Not now' }));
    await waitFor(() => expect(m.later).toHaveBeenCalledWith({ id: 'np1' }));
    await waitFor(() => expect(m.onClose).toHaveBeenCalled());
  });

  it('offers Move back instead of Not now for a Proposal that was set aside', async () => {
    const m = mount(noteProposal({ status: 'later' }));
    expect(screen.queryByRole('button', { name: 'Not now' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Move back' }));
    await waitFor(() => expect(m.reopen).toHaveBeenCalledWith({ id: 'np1' }));
  });

  it('Decline all asks first, and declines with nothing ticked once confirmed', async () => {
    const m = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Decline all' }));
    const confirm = await screen.findByRole('dialog', { name: 'Decline all 2 proposed notes?' });
    fireEvent.click(within(confirm).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Decline all 2 proposed notes?' })).toBeNull());
    expect(m.decide).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Decline all' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Decline all 2 proposed notes?' })).getByRole('button', { name: 'Decline all' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith({ id: 'np1', acceptFields: [], savedFor: 'connection', updatedAt: '2026-11-27T10:00:00.000Z' }));
  });

  it('says the Proposal changed when the decision is refused as a conflict, and stays open', async () => {
    const conflict = vi.fn<Decide>(async () => {
      throw { code: 'CONFLICT', message: 'x' };
    });
    const m = mount(noteProposal(), { decide: conflict });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(conflict).toHaveBeenCalled());
    // The notice is in the dialog itself, with its way forward.
    expect((await screen.findByTestId('note-proposal-changed')).textContent).toContain('This Proposal changed while you were reviewing it');
    expect(screen.getByRole('button', { name: 'Review again' })).toBeTruthy();
    expect(m.onClose).not.toHaveBeenCalled();
  });

  it('says the Proposal was already decided, apart from the changed notice, when main says so', async () => {
    const decided = vi.fn<Decide>(async () => {
      throw { code: 'CONFLICT', message: 'x', details: { reason: 'decided' } };
    });
    mount(noteProposal(), { decide: decided });
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    expect(await screen.findByText('This Proposal was already decided.')).toBeTruthy();
    expect(screen.queryByTestId('note-proposal-changed')).toBeNull();
  });

  it('stops clicks and Escape, so a surface under the dialog does not react to them', async () => {
    installAtelierMock({});
    const parentClick = vi.fn();
    const parentKey = vi.fn();
    render(
      <div onClick={parentClick} onKeyDown={parentKey}>
        <NoteProposalReviewDialog proposal={noteProposal()} onClose={() => undefined} />
      </div>,
    );
    fireEvent.click(screen.getByRole('checkbox', { name: 'status' }));
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    const overlay = document.querySelector('.mantine-Modal-overlay');
    expect(overlay).not.toBeNull();
    fireEvent.click(overlay!);
    expect(parentClick).not.toHaveBeenCalled();
    expect(parentKey).not.toHaveBeenCalled();
  });
});

describe('a Proposal that changed under the dialog', () => {
  const MOVED = '2026-11-27T10:05:00.000Z';
  function mountLive() {
    const decide = vi.fn<Decide>(async () => ({ accepted: 1, declined: 0 }));
    installAtelierMock({ agentNoteProposals: { list: async () => [], decide } });
    const first = noteProposal({ lines: [noteLine({ field: 'status', text: 'Old words.' })] });
    const next = noteProposal({ updatedAt: MOVED, lines: [noteLine({ field: 'status', text: 'New words.' })] });
    const view = render(<NoteProposalReviewDialog proposal={first} onClose={vi.fn()} />);
    return { decide, first, next, move: () => view.rerender(<NoteProposalReviewDialog proposal={next} onClose={vi.fn()} />) };
  }

  it('keeps the text the user was shown, with a notice, and saves with the updatedAt it showed', async () => {
    const m = mountLive();
    fireEvent.click(box('status'));
    m.move();
    expect(screen.getByTestId('note-proposal-changed').textContent).toContain('This Proposal changed while you were reviewing it');
    // Nothing the user ticked or read was replaced.
    expect(screen.getByTestId('note-proposal-line').textContent).toContain('Old words.');
    expect(screen.getByTestId('note-proposal-line').textContent).not.toContain('New words.');
    expect(box('status').checked).toBe(false);
    fireEvent.click(box('status'));
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: m.first.updatedAt })));
  });

  it('Review again shows the new text, ticks again and sends the new updatedAt', async () => {
    const m = mountLive();
    fireEvent.click(box('status'));
    m.move();
    fireEvent.click(screen.getByRole('button', { name: 'Review again' }));
    expect(screen.queryByTestId('note-proposal-changed')).toBeNull();
    expect(screen.getByTestId('note-proposal-line').textContent).toContain('New words.');
    expect(box('status').checked).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Save ticked' }));
    await waitFor(() => expect(m.decide).toHaveBeenCalledWith(expect.objectContaining({ updatedAt: MOVED })));
  });

  it('shows no notice while the Proposal is as it was', () => {
    mountLive();
    expect(screen.queryByTestId('note-proposal-changed')).toBeNull();
  });
});

describe('the panes', () => {
  it('draws three columns when the Family\'s own Note differs, and two otherwise', () => {
    mount(noteProposal({ lines: [noteLine({ field: 'status', current: { text: 'Mine.', origin: 'override', reviewed: true }, familyCurrent: { text: 'Theirs.', reviewed: true } }), noteLine({ field: 'total' })] }));
    // The grid has a column for every pane it draws, so the Proposed text never wraps under the others.
    const grid = (field: string) => document.querySelector(`[data-field="${field}"] [style*="grid"]`) as HTMLElement;
    expect(grid('status').children).toHaveLength(3);
    expect(grid('status').getAttribute('style')).toContain('repeat(3');
    expect(grid('total').children).toHaveLength(2);
    expect(grid('total').getAttribute('style')).toContain('repeat(2');
  });
});
