// The shared lists behind Needs you (X31 §5.5, §6): a failed read keeps a queued one, and a Note
// change re-lists the Note Proposals, since a line that became obsolete leaves with no event of its own.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { act, cleanup, renderHook } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { createListStore } from '../../src/features/agents/listStore';
import { resetNoteProposalStore, useNoteProposalSync, useOpenNoteProposals } from '../../src/features/agents/noteProposalStore';
import type { NotesChangedEvent } from '@shared/types';
import { noteProposal } from '../helpers/noteProposalFixture';

afterEach(() => {
  cleanup();
  uninstallAtelierMock();
  resetNoteProposalStore();
  vi.restoreAllMocks();
});

describe('createListStore', () => {
  it('still reads once more when a refresh arrived while a read that then failed was running', async () => {
    let calls = 0;
    let release: (() => void) | undefined;
    const store = createListStore<string>({
      label: 'things',
      onChanged: () => () => undefined,
      read: async () => {
        calls += 1;
        if (calls === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
          throw new Error('the first read failed');
        }
        return ['fresh'];
      },
    });
    const view = renderHook(() => store.use());
    const first = store.refresh();
    const queued = store.refresh();
    await act(async () => {
      release?.();
      await Promise.all([first, queued]);
    });
    expect(calls).toBe(2);
    expect(view.result.current).toEqual({ list: ['fresh'], loaded: true });
  });

  it('keeps the last good list when a read fails with nothing queued', async () => {
    let fail = false;
    const store = createListStore<string>({
      label: 'things',
      onChanged: () => () => undefined,
      read: async () => {
        if (fail) throw new Error('down');
        return ['kept'];
      },
    });
    const view = renderHook(() => store.use());
    await act(async () => store.refresh());
    fail = true;
    await act(async () => store.refresh());
    expect(view.result.current.list).toEqual(['kept']);
  });
});

describe('the open Note Proposals store', () => {
  it('lists again when a Note changes, and stops listening when the Workspace goes', async () => {
    let notesChanged: ((event: NotesChangedEvent) => void) | undefined;
    const off = vi.fn();
    let open = [noteProposal()];
    installAtelierMock({
      agentNoteProposals: { list: async () => open, onChanged: () => () => undefined },
      notes: {
        onChanged: (cb: (event: NotesChangedEvent) => void) => {
          notesChanged = cb;
          return off;
        },
      },
    });
    const view = renderHook(() => {
      useNoteProposalSync();
      return useOpenNoteProposals();
    });
    await act(async () => undefined);
    expect(view.result.current.list).toHaveLength(1);
    // A Note written elsewhere made every line obsolete: the Proposal is gone from the open list.
    open = [];
    await act(async () => notesChanged?.({}));
    expect(view.result.current.list).toEqual([]);
    view.unmount();
    expect(off).toHaveBeenCalled();
  });
});
