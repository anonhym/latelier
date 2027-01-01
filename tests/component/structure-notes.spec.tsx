import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { SchemaView } from '../../src/pages/Workspace/SchemaView';
import { StructureView } from '../../src/pages/Workspace/StructureView';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { resetNotesStore } from '../../src/features/notes/notesStore';
import { notifyReferenceRulesChanged } from '../../src/features/connections/familyChanged';
import { DEFAULT_SCHEMA_TAB_STATE } from '@shared/defaults';
import type {
  EffectiveNote,
  Note,
  NotesChangedEvent,
  NotesSetInput,
  SchemaSampleEntry,
  SchemaTabState,
  SettingOwner,
} from '@shared/types';

const CONN = 'c1';
const FAMILY = { id: 'f1', name: 'Production', memberIds: [CONN, 'c2'] };

const entry = (path: string): SchemaSampleEntry => ({ path, frequency: 1, types: { string: 1 } });
const SAMPLED: SchemaTabState = {
  ...DEFAULT_SCHEMA_TAB_STATE,
  entries: [entry('_id'), entry('amount'), entry('items.sku')],
  sampledCount: 3,
  sampledOf: 100,
  ranAt: '2026-12-17T00:00:00.000Z',
};

let seq = 0;
function stored(over: Partial<Note> & { owner: SettingOwner; text: string }): Note {
  seq += 1;
  return {
    id: `n${seq}`,
    dbName: 'shop',
    collection: 'orders',
    field: '',
    hidden: false,
    reviewed: true,
    authorKind: 'user',
    authorTokenId: null,
    authorName: null,
    createdAt: '2026-12-17T00:00:00.000Z',
    updatedAt: '2026-12-17T00:00:00.000Z',
    ...over,
  };
}

const sameTarget = (a: Note, b: { dbName: string; collection: string; field: string }) =>
  a.dbName === b.dbName && a.collection === b.collection && a.field === b.field;
const ownedBy = (n: Note, owner: SettingOwner) =>
  JSON.stringify(n.owner) === JSON.stringify(owner);

/**
 * An in-test Notes backend. `list` resolves the effective Notes of CONN from
 * the rows below the way the service does, and every write changes the rows
 * and then pushes `notes:changed-event`, so a surface only sees an effect
 * once it round-trips through the store.
 */
function makeBackend(opts: { family: boolean; rows?: Note[] }) {
  // `opts.family` is read on every call, so a test can join the Family while a surface is mounted.
  const rows: Note[] = [...(opts.rows ?? [])];
  let push: ((e: NotesChangedEvent) => void) | null = null;
  const changed = (): void => {
    act(() => push?.({ connectionId: CONN }));
  };

  const effective = (): EffectiveNote[] => {
    const out: EffectiveNote[] = [];
    const mine = rows.filter((n) => ownedBy(n, { connectionId: CONN }));
    const shared = opts.family ? rows.filter((n) => ownedBy(n, { familyId: FAMILY.id })) : [];
    for (const s of shared) {
      const over = mine.find((m) => sameTarget(m, s));
      out.push(over ? { ...over, origin: 'override', sharedNoteId: s.id } : { ...s, origin: 'shared' });
    }
    for (const m of mine) if (!shared.some((s) => sameTarget(s, m))) out.push({ ...m, origin: 'local' });
    return out;
  };

  const set = vi.fn(async (input: NotesSetInput): Promise<Note> => {
    if (!input.allowDetected && input.text.includes('@')) {
      throw { code: 'VALIDATION', message: 'detected', details: { kinds: ['email'] } };
    }
    const target = { dbName: input.dbName, collection: input.collection ?? '', field: input.field ?? '' };
    const found = rows.find((n) => ownedBy(n, input.owner) && sameTarget(n, target));
    let row: Note;
    if (found) {
      found.text = input.text.trim();
      row = found;
    } else {
      row = stored({ ...target, owner: input.owner, text: input.text.trim() });
      rows.push(row);
    }
    changed();
    return row;
  });
  const override = vi.fn(async (input: { connectionId: string; sharedNoteId: string; patch: { text?: string; hidden?: true } }) => {
    const shared = rows.find((n) => n.id === input.sharedNoteId)!;
    const target = { dbName: shared.dbName, collection: shared.collection, field: shared.field };
    let row = rows.find((n) => ownedBy(n, { connectionId: CONN }) && sameTarget(n, target));
    if (!row) {
      row = stored({ ...target, owner: { connectionId: CONN }, text: '' });
      rows.push(row);
    }
    if (input.patch.hidden) {
      row.hidden = true;
      row.text = '';
    } else {
      row.hidden = false;
      row.text = input.patch.text ?? '';
    }
    changed();
    return row;
  });
  const resetToShared = vi.fn(async ({ id }: { id: string }) => {
    rows.splice(rows.findIndex((n) => n.id === id), 1);
    changed();
  });
  const del = vi.fn(async ({ id }: { id: string }) => {
    rows.splice(rows.findIndex((n) => n.id === id), 1);
    changed();
  });

  const review = vi.fn(async ({ id }: { id: string }): Promise<Note> => {
    const row = rows.find((n) => n.id === id)!;
    row.reviewed = true;
    changed();
    return row;
  });

  installAtelierMock({
    notes: {
      list: async () => effective(),
      review,
      set,
      override: override as never,
      resetToShared,
      delete: del,
      onChanged: (cb) => {
        push = cb;
        return () => {
          push = null;
        };
      },
    },
    families: { list: async () => (opts.family ? [FAMILY as never] : []) },
    meta: { sampleSchema: vi.fn(async () => ({ docs: [] })) as never },
  });
  return { rows, set, override, resetToShared, del, review, opts };
}

function Stateful({
  initial = SAMPLED,
  onPatch = vi.fn(),
  onFilterField,
}: {
  initial?: SchemaTabState;
  onPatch?: (p: Partial<SchemaTabState>) => void;
  onFilterField?: (path: string) => void;
}) {
  const [state, setState] = React.useState<SchemaTabState>(initial);
  const patch = React.useCallback(
    (p: Partial<SchemaTabState>) => {
      onPatch(p);
      setState((s) => ({ ...s, ...p }));
    },
    [onPatch],
  );
  return (
    <SchemaView
      tabId="t1"
      connectionId={CONN}
      dbName="shop"
      collection="orders"
      state={state}
      onPatch={patch}
      onFilterField={onFilterField}
    />
  );
}

const region = () => screen.getByRole('region', { name: 'Schema' });
const row = (path: string) => screen.getByTitle(path).closest('tr')!;

beforeEach(() => resetNotesStore());
afterEach(() => {
  uninstallAtelierMock();
  resetNotesStore();
  vi.restoreAllMocks();
});

const saveWithKeys = async () => userEvent.keyboard('{Control>}{Enter}{/Control}');

describe('Structure — adding, editing and deleting a Note', () => {
  it('adds a Collection Note with Mod+Enter, edits it on blur and deletes a local one without asking', async () => {
    const b = makeBackend({ family: false });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'One row per order.');
    await saveWithKeys();

    expect(await screen.findByText('One row per order.')).toBeTruthy();
    expect(b.set).toHaveBeenCalledWith({
      owner: { connectionId: CONN },
      dbName: 'shop',
      collection: 'orders',
      text: 'One row per order.',
    });
    expect(within(region()).getByText('Local')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Edit: shop.orders' }));
    const area = screen.getByRole('textbox', { name: 'Note on shop.orders' });
    await userEvent.clear(area);
    await userEvent.type(area, 'Orders, newest first.');
    // Blur leaves the editor for somewhere that is not its own controls.
    await userEvent.click(document.body);
    expect(await screen.findByText('Orders, newest first.')).toBeTruthy();
    expect(b.set).toHaveBeenCalledTimes(2);

    await userEvent.click(screen.getByRole('button', { name: 'Delete: shop.orders' }));
    await waitFor(() => expect(screen.queryByText('Orders, newest first.')).toBeNull());
    expect(b.del).toHaveBeenCalledTimes(1);
    const add = screen.getByRole('button', { name: 'Add a note: shop.orders' });
    expect(add).toBeTruthy();
    // The Delete button that had focus is gone; focus is not left on the page.
    await waitFor(() => expect(document.activeElement).toBe(add));
  });

  it('moves focus to the row\'s Add note after deleting a field Note, and after a shared Note\'s confirmed delete', async () => {
    const local = stored({ owner: { connectionId: CONN }, field: 'amount', text: 'Local one.' });
    makeBackend({ family: false, rows: [local] });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Delete: amount' }));
    const add = await within(row('amount')).findByRole('button', { name: 'Add note: amount' });
    await waitFor(() => expect(document.activeElement).toBe(add));
  });

  it('keeps focus in the editor after Reset to shared and after a confirmed shared delete', async () => {
    const shared = stored({ owner: { familyId: FAMILY.id }, field: 'amount', text: 'Shared.' });
    const over = stored({ owner: { connectionId: CONN }, field: 'amount', text: 'Mine.' });
    makeBackend({ family: true, rows: [shared, over] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Reset to shared: amount' }));
    await within(row('amount')).findByText('Shared.');
    await waitFor(() =>
      expect(within(row('amount')).getByRole('button', { name: 'Change for the whole family: amount' })).toBe(document.activeElement),
    );

    await userEvent.click(screen.getByRole('button', { name: 'Delete: amount' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    const add = await within(row('amount')).findByRole('button', { name: 'Add note: amount' });
    await waitFor(() => expect(document.activeElement).toBe(add));
  });

  it('adds a field Note in the row, in a Note column, with no sample and no tab patch', async () => {
    const b = makeBackend({ family: false });
    const onPatch = vi.fn();
    render(<Stateful onPatch={onPatch} />);

    expect((await screen.findByRole('columnheader', { name: 'Note' })).textContent).toBe('Note');
    await userEvent.click(within(row('amount')).getByRole('button', { name: 'Add note: amount' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on amount' }), 'Gross, in cents.');
    await saveWithKeys();

    expect(await within(row('amount')).findByText('Gross, in cents.')).toBeTruthy();
    expect(b.set).toHaveBeenCalledWith(expect.objectContaining({ field: 'amount', collection: 'orders' }));
    expect(onPatch).not.toHaveBeenCalled();
    expect(vi.mocked(window.atelier!.meta.sampleSchema)).not.toHaveBeenCalled();
  });

  it('shows the Agents sentence once under the editor and a live counter', async () => {
    makeBackend({ family: false });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'abc');

    expect(screen.getAllByText('Agents can read every note on a connection you share with them.')).toHaveLength(1);
    expect(screen.getByTestId('note-counter').textContent).toBe('3/500');
  });

  it('refuses to save over 500 characters', async () => {
    const b = makeBackend({ family: false });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Note on shop.orders' }), { target: { value: 'x'.repeat(501) } });

    expect(screen.getByTestId('note-counter').textContent).toBe('501/500');
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await saveWithKeys();
    expect(screen.getByRole('alert').textContent).toContain('1 to 500');
    expect(b.set).not.toHaveBeenCalled();
  });

  it('keeps a Note editable on a Read-Only Connection', async () => {
    makeBackend({ family: false });
    installDetails();
    render(
      <StructureView tabId="t1" connectionId={CONN} dbName="shop" collection="orders" state={SAMPLED} onPatch={vi.fn()} readOnly />,
    );
    expect(await screen.findByRole('button', { name: 'Add a note: shop.orders' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add note: amount' })).toBeTruthy();
  });
});

function installDetails() {
  const base = window.atelier!;
  installAtelierMock({
    notes: base.notes,
    families: base.families,
    index: { list: async () => [] },
    meta: {
      collectionDetails: async () => ({ name: 'orders', type: 'collection', capped: false, options: {}, stats: { documentCount: 1 } }) as never,
      sampleSchema: async () => ({ docs: [] }),
    },
  });
}

describe('Structure — before the Notes have been read', () => {
  it('offers no editor while the read is pending, and the Note appears once it settles', async () => {
    const b = makeBackend({ family: false, rows: [stored({ owner: { connectionId: CONN }, text: 'Existing.' })] });
    let release: (() => void) | undefined;
    const list = window.atelier!.notes.list;
    window.atelier!.notes.list = (async (input: Parameters<typeof list>[0]) => {
      await new Promise<void>((resolve) => { release = resolve; });
      return list(input);
    }) as typeof list;
    render(<Stateful />);

    expect(await screen.findByRole('status', { name: 'Loading notes' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Add a note: shop.orders' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add note: amount' })).toBeNull();

    await act(async () => release?.());
    expect(await screen.findByText('Existing.')).toBeTruthy();
    expect(b.set).not.toHaveBeenCalled();
  });

  it('offers no editor after a failed read, and Try again lists the Notes again', async () => {
    makeBackend({ family: false, rows: [stored({ owner: { connectionId: CONN }, text: 'Existing.' })] });
    const list = window.atelier!.notes.list;
    let calls = 0;
    window.atelier!.notes.list = (async (input: Parameters<typeof list>[0]) => {
      calls += 1;
      if (calls === 1) throw { code: 'SYSTEM', message: 'disk unreadable' };
      return list(input);
    }) as typeof list;
    render(<Stateful />);

    expect((await screen.findByRole('alert')).textContent).toContain('disk unreadable');
    expect(screen.queryByRole('button', { name: 'Add a note: shop.orders' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add note: amount' })).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('Existing.')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

describe('Structure — the Family default', () => {
  it('saves a new Note for the Family unless "This connection only" is ticked', async () => {
    const b = makeBackend({ family: true });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'Shared text.');
    expect((screen.getByRole('checkbox', { name: 'This connection only' }) as HTMLInputElement).checked).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Shared text.')).toBeTruthy();
    expect(b.set).toHaveBeenLastCalledWith(expect.objectContaining({ owner: { familyId: FAMILY.id } }));

    await userEvent.click(within(row('amount')).getByRole('button', { name: 'Add note: amount' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on amount' }), 'Only here.');
    await userEvent.click(screen.getByRole('checkbox', { name: 'This connection only' }));
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(await within(row('amount')).findByText('Only here.')).toBeTruthy();
    expect(b.set).toHaveBeenLastCalledWith(expect.objectContaining({ owner: { connectionId: CONN }, field: 'amount' }));
  });

  it('saves for the Family once the Connection joins one while Structure stays open', async () => {
    const b = makeBackend({ family: false });
    render(<Stateful />);
    await screen.findByRole('button', { name: 'Add a note: shop.orders' });

    // The join happens in a dialog elsewhere and announces itself.
    b.opts.family = true;
    act(() => notifyReferenceRulesChanged());

    await userEvent.click(screen.getByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'After the join.');
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'This connection only' })).toBeTruthy());
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('After the join.')).toBeTruthy();
    expect(b.set).toHaveBeenCalledWith(expect.objectContaining({ owner: { familyId: FAMILY.id } }));
  });

  it('offers no "This connection only" choice on a Connection with no Family', async () => {
    makeBackend({ family: false });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    expect(screen.queryByRole('checkbox', { name: 'This connection only' })).toBeNull();
  });
});

describe('Structure — badges and the actions of each origin', () => {
  const fieldRow = (field: string, owner: SettingOwner, text: string, hidden = false) =>
    stored({ owner, field, text, hidden });

  it('names a Shared, an Overridden here and a Local Note, each with its own actions', async () => {
    const shared = fieldRow('amount', { familyId: FAMILY.id }, 'Shared text.');
    const sharedSku = fieldRow('items.sku', { familyId: FAMILY.id }, 'Shared sku.');
    const over = fieldRow('items.sku', { connectionId: CONN }, 'Mine.');
    const local = fieldRow('_id', { connectionId: CONN }, 'Local text.');
    makeBackend({ family: true, rows: [shared, sharedSku, over, local] });
    render(<Stateful />);

    const amount = row('amount');
    expect(await within(amount).findByText('Shared')).toBeTruthy();
    for (const name of ['Change for the whole family: amount', 'Override on this connection: amount', 'Delete: amount']) {
      expect(within(amount).getByRole('button', { name })).toBeTruthy();
    }
    const sku = row('items.sku');
    expect(within(sku).getByText('Overridden here')).toBeTruthy();
    expect(within(sku).getByText('Mine.')).toBeTruthy();
    for (const name of ['Reset to shared: items.sku', 'Hide here: items.sku']) {
      expect(within(sku).getByRole('button', { name })).toBeTruthy();
    }
    const id = row('_id');
    expect(within(id).getByText('Local')).toBeTruthy();
    expect(within(id).getByRole('button', { name: 'Edit: _id' })).toBeTruthy();
    expect(within(id).queryByRole('button', { name: /Change for the whole family/ })).toBeNull();
  });

  it('Keep refused because the Agent replaced the Note shows the new text still Unreviewed, with a notice', async () => {
    const note = { ...fieldRow('amount', { familyId: FAMILY.id }, 'First wording.'), reviewed: false, authorKind: 'agent' as const, authorTokenId: 't1', authorName: 'laptop-claude' };
    const b = makeBackend({ family: true, rows: [note] });
    b.review.mockImplementationOnce(async () => {
      // The Agent replaced its own Note after the list was read; main marks nothing.
      note.text = 'Second wording.';
      note.updatedAt = '2026-12-18T10:00:00.000Z';
      throw { code: 'CONFLICT', message: 'changed', details: { reason: 'changed' } };
    });
    render(<Stateful />);
    await userEvent.click(await within(row('amount')).findByRole('button', { name: 'Keep: amount' }));
    expect((await within(row('amount')).findByRole('alert')).textContent).toBe('This note changed while you were looking at it. Check it again.');
    expect(within(row('amount')).getByText('Second wording.')).toBeTruthy();
    expect(within(row('amount')).getByTestId('note-unreviewed')).toBeTruthy();
  });

  it('marks an Agent\'s Unreviewed Note with its author, and Keep clears the mark but not the Note', async () => {
    const note = { ...fieldRow('amount', { familyId: FAMILY.id }, 'Saved by the Agent.'), reviewed: false, authorKind: 'agent' as const, authorTokenId: 't1', authorName: 'laptop-claude' };
    const b = makeBackend({ family: true, rows: [note, fieldRow('_id', { connectionId: CONN }, 'Mine.')] });
    render(<Stateful />);

    const amount = row('amount');
    expect((await within(amount).findByTestId('note-unreviewed')).textContent).toBe('Unreviewed · laptop-claude');
    // Reviewed Notes carry no mark.
    expect(within(row('_id')).queryByTestId('note-unreviewed')).toBeNull();
    // A shared Note keeps its shared actions beside Keep, and Delete still asks for the whole family.
    expect(within(amount).getByRole('button', { name: 'Change for the whole family: amount' })).toBeTruthy();

    await userEvent.click(within(amount).getByRole('button', { name: 'Keep: amount' }));
    await waitFor(() => expect(within(row('amount')).queryByTestId('note-unreviewed')).toBeNull());
    expect(b.review).toHaveBeenCalledWith({ id: note.id, updatedAt: note.updatedAt });
    expect(within(row('amount')).getByText('Saved by the Agent.')).toBeTruthy();
    expect(within(row('amount')).queryByRole('button', { name: 'Keep: amount' })).toBeNull();
  });

  it('editing an Unreviewed Note saves it as the user\'s, through the same set as any edit', async () => {
    const note = { ...fieldRow('amount', { familyId: FAMILY.id }, 'Agent text.'), reviewed: false, authorKind: 'agent' as const, authorTokenId: 't1', authorName: 'laptop-claude' };
    const b = makeBackend({ family: true, rows: [note] });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Change for the whole family: amount' }));
    const area = screen.getByRole('textbox', { name: 'Note on amount' });
    await userEvent.clear(area);
    await userEvent.type(area, 'My text.');
    await saveWithKeys();
    await waitFor(() => expect(b.set).toHaveBeenCalledWith(expect.objectContaining({ owner: { familyId: FAMILY.id }, text: 'My text.' })));
  });

  it('changes a shared Note for the whole family', async () => {
    const shared = fieldRow('amount', { familyId: FAMILY.id }, 'Old shared.');
    const b = makeBackend({ family: true, rows: [shared] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Change for the whole family: amount' }));
    const area = screen.getByRole('textbox', { name: 'Note on amount' });
    expect((area as HTMLTextAreaElement).value).toBe('Old shared.');
    await userEvent.clear(area);
    await userEvent.type(area, 'New shared.');
    await saveWithKeys();

    expect(await within(row('amount')).findByText('New shared.')).toBeTruthy();
    expect(b.set).toHaveBeenCalledWith(expect.objectContaining({ owner: { familyId: FAMILY.id }, text: 'New shared.' }));
    expect(within(row('amount')).getByText('Shared')).toBeTruthy();
  });

  it('overrides on this connection, then resets to shared', async () => {
    const shared = fieldRow('amount', { familyId: FAMILY.id }, 'Shared text.');
    const b = makeBackend({ family: true, rows: [shared] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Override on this connection: amount' }));
    const area = screen.getByRole('textbox', { name: 'Note on amount' });
    await userEvent.clear(area);
    await userEvent.type(area, 'Only here.');
    await saveWithKeys();

    expect(await within(row('amount')).findByText('Overridden here')).toBeTruthy();
    expect(b.override).toHaveBeenCalledWith({ connectionId: CONN, sharedNoteId: shared.id, patch: { text: 'Only here.' } });

    await userEvent.click(within(row('amount')).getByRole('button', { name: 'Reset to shared: amount' }));
    expect(await within(row('amount')).findByText('Shared text.')).toBeTruthy();
    expect(b.resetToShared).toHaveBeenCalledTimes(1);
    expect(within(row('amount')).getByText('Shared')).toBeTruthy();
  });

  it('creates the override when the prefilled text is saved unchanged', async () => {
    const shared = fieldRow('amount', { familyId: FAMILY.id }, 'Shared text.');
    const b = makeBackend({ family: true, rows: [shared] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Override on this connection: amount' }));
    await saveWithKeys();

    expect(await within(row('amount')).findByText('Overridden here')).toBeTruthy();
    expect(b.override).toHaveBeenCalledWith({ connectionId: CONN, sharedNoteId: shared.id, patch: { text: 'Shared text.' } });
  });

  it('hides an Override here and offers Reset to shared on the hidden one', async () => {
    const shared = fieldRow('amount', { familyId: FAMILY.id }, 'Shared text.');
    const over = fieldRow('amount', { connectionId: CONN }, 'Mine.');
    const b = makeBackend({ family: true, rows: [shared, over] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Hide here: amount' }));
    expect(await within(row('amount')).findByText('Hidden on this connection')).toBeTruthy();
    expect(b.override).toHaveBeenCalledWith({ connectionId: CONN, sharedNoteId: shared.id, patch: { hidden: true } });
    expect(within(row('amount')).queryByText('Mine.')).toBeNull();

    await userEvent.click(within(row('amount')).getByRole('button', { name: 'Reset to shared: amount' }));
    expect(await within(row('amount')).findByText('Shared text.')).toBeTruthy();
  });

  it('asks before deleting a shared Note, and Cancel keeps it', async () => {
    const shared = fieldRow('amount', { familyId: FAMILY.id }, 'Shared text.');
    const b = makeBackend({ family: true, rows: [shared] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Delete: amount' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Delete this note for every connection in Production?')).toBeTruthy();
    expect(b.del).not.toHaveBeenCalled();

    await userEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(b.del).not.toHaveBeenCalled();
    expect(screen.getByText('Shared text.')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Delete: amount' }));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.queryByText('Shared text.')).toBeNull());
    expect(b.del).toHaveBeenCalledTimes(1);
  });
});

describe('Structure — the value scan warning', () => {
  it('names the kind, does not save on blur, and saves only after Save anyway', async () => {
    const b = makeBackend({ family: false });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'Ask ann@example.com');
    await saveWithKeys();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain(
      'This looks like it contains an email address. Notes describe data and should not contain it.',
    );
    expect(b.set).toHaveBeenCalledTimes(1);
    expect(b.set.mock.calls[0]![0].allowDetected).toBeUndefined();

    // Leaving the field while the warning shows is not a save.
    await userEvent.click(document.body);
    expect(b.set).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('textbox', { name: 'Note on shop.orders' })).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Save anyway' }));
    expect(await screen.findByText('Ask ann@example.com')).toBeTruthy();
    expect(b.set).toHaveBeenCalledTimes(2);
    expect(b.set.mock.calls[1]![0].allowDetected).toBe(true);
  });

  it('joins several kinds with "and", and Edit returns to the text', async () => {
    const b = makeBackend({ family: false });
    b.set.mockRejectedValueOnce({
      code: 'VALIDATION',
      message: 'detected',
      details: { kinds: ['email', 'uuid'] },
    });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'something');
    await saveWithKeys();

    expect((await screen.findByRole('alert')).textContent).toContain('an email address and a UUID');
    await userEvent.click(screen.getByRole('button', { name: 'Edit' }));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Note on shop.orders' }));
  });

  it('shows a plain error for any other failure and keeps the text', async () => {
    const b = makeBackend({ family: false });
    b.set.mockRejectedValueOnce({ code: 'SYSTEM', message: 'database is locked' });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'keep me');
    await saveWithKeys();

    expect((await screen.findByRole('alert')).textContent).toContain('database is locked');
    expect(screen.queryByRole('button', { name: 'Save anyway' })).toBeNull();
    expect((screen.getByRole('textbox', { name: 'Note on shop.orders' }) as HTMLTextAreaElement).value).toBe('keep me');
  });
});

describe('Structure — Notes whose field the sample lacks', () => {
  it('lists them under "Not seen in this sample", and keeps them, with their editor', async () => {
    const gone = stored({ owner: { connectionId: CONN }, field: 'legacy.code', text: 'Retired in 2024.' });
    const seen = stored({ owner: { connectionId: CONN }, field: 'amount', text: 'In cents.' });
    makeBackend({ family: false, rows: [gone, seen] });
    render(<Stateful />);

    const heading = await screen.findByText('Not seen in this sample');
    const list = heading.parentElement!;
    expect(within(list).getByText('legacy.code')).toBeTruthy();
    expect(within(list).getByText('Retired in 2024.')).toBeTruthy();
    expect(within(list).queryByText('In cents.')).toBeNull();
    expect(within(row('amount')).getByText('In cents.')).toBeTruthy();
    expect(within(list).getByRole('button', { name: 'Edit: legacy.code' })).toBeTruthy();
  });

  it('matches a Note to a sampled path that marks an array level', async () => {
    const note = stored({ owner: { connectionId: CONN }, field: 'items.sku', text: 'Stock code.' });
    makeBackend({ family: false, rows: [note] });
    render(<Stateful initial={{ ...SAMPLED, entries: [entry('items[].sku')] }} />);

    await screen.findByText('Stock code.');
    expect(screen.queryByText('Not seen in this sample')).toBeNull();
  });

  it('shows the Notes alone under "Notes" before the first sample', async () => {
    const note = stored({ owner: { connectionId: CONN }, field: 'amount', text: 'In cents.' });
    makeBackend({ family: false, rows: [note] });
    render(<Stateful initial={{ ...DEFAULT_SCHEMA_TAB_STATE, entries: [] }} />);

    expect(await screen.findByText('In cents.')).toBeTruthy();
    expect(screen.getByText('Notes')).toBeTruthy();
    expect(screen.queryByText('Not seen in this sample')).toBeNull();
  });

  it('shows a hidden Override there with its Reset to shared', async () => {
    const shared = stored({ owner: { familyId: FAMILY.id }, field: 'gone', text: 'Shared.' });
    const hidden = stored({ owner: { connectionId: CONN }, field: 'gone', text: '', hidden: true });
    makeBackend({ family: true, rows: [shared, hidden] });
    render(<Stateful />);

    expect(await screen.findByText('Hidden on this connection')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Reset to shared: gone' })).toBeTruthy();
  });
});

describe('Structure — the row menu', () => {
  it('"Add note" opens the row editor with the caret in the text, "Edit note" for a Note that exists', async () => {
    const local = stored({ owner: { connectionId: CONN }, field: '_id', text: 'Primary key.' });
    makeBackend({ family: false, rows: [local] });
    render(<Stateful />);
    await screen.findByText('Primary key.');

    fireEvent.contextMenu(row('amount'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add note' }));
    expect(document.activeElement).toBe(await screen.findByRole('textbox', { name: 'Note on amount' }));

    fireEvent.contextMenu(row('_id'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit note' }));
    const area = (await screen.findByRole('textbox', { name: 'Note on _id' })) as HTMLTextAreaElement;
    expect(area.value).toBe('Primary key.');
  });
});

describe('Structure — a right-click inside a Note', () => {
  it('leaves the native text menu alone and opens no row menu', async () => {
    const local = stored({ owner: { connectionId: CONN }, field: '_id', text: 'Primary key.' });
    makeBackend({ family: false, rows: [local] });
    render(<Stateful />);
    await screen.findByText('Primary key.');
    fireEvent.contextMenu(row('_id'));
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Edit note' }));
    const area = await screen.findByRole('textbox', { name: 'Note on _id' });

    const notPrevented = fireEvent.contextMenu(area);

    expect(notPrevented).toBe(true);
    expect(screen.queryByRole('menuitem', { name: 'Add note' })).toBeNull();
  });
});

describe('Structure — the row menu from the keyboard route', () => {
  it('opens the menu from the Actions button on a Connection with no index items to offer', async () => {
    makeBackend({ family: false });
    render(<Stateful />);

    const actions = await screen.findByRole('button', { name: 'Actions for amount' });
    actions.focus();
    await userEvent.keyboard('{Enter}');
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add note' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Note on amount' })));
  });

  it('lands the caret in the editor even though the menu hands focus back to its Actions button', async () => {
    makeBackend({ family: false });
    render(<Stateful onFilterField={vi.fn()} />);

    const actions = await screen.findByRole('button', { name: 'Actions for amount' });
    await userEvent.click(actions);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add note' }));

    const area = await screen.findByRole('textbox', { name: 'Note on amount' });
    await waitFor(() => expect(document.activeElement).toBe(area));
  });
});

describe('Note editor — keys and focus', () => {
  it('Escape cancels without saving, stops the key at the editor and ignores the blur that follows', async () => {
    const b = makeBackend({ family: false });
    const parentKey = vi.fn();
    render(
      // The parent stands for a tab or drawer that answers Escape itself.
      <div onKeyDown={parentKey}>
        <Stateful />
      </div>,
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    const area = screen.getByRole('textbox', { name: 'Note on shop.orders' });
    fireEvent.change(area, { target: { value: 'half written' } });

    act(() => {
      fireEvent.keyDown(area, { key: 'Escape' });
      // jsdom never blurs an element that unmounts; a browser may.
      fireEvent.blur(area);
    });

    expect(parentKey).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox', { name: 'Note on shop.orders' })).toBeNull();
    expect(screen.queryByText('half written')).toBeNull();
    expect(b.set).not.toHaveBeenCalled();
  });

  it('Mod+Enter does not reach the parent either, and Cmd works as well as Ctrl', async () => {
    const b = makeBackend({ family: false });
    const parentKey = vi.fn();
    render(
      <div onKeyDown={parentKey}>
        <Stateful />
      </div>,
    );

    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    const area = screen.getByRole('textbox', { name: 'Note on shop.orders' });
    fireEvent.change(area, { target: { value: 'saved with cmd' } });
    parentKey.mockClear();
    fireEvent.keyDown(area, { key: 'Enter', metaKey: true });

    expect(await screen.findByText('saved with cmd')).toBeTruthy();
    expect(parentKey).not.toHaveBeenCalled();
    expect(b.set).toHaveBeenCalledTimes(1);
  });

  it('a plain Enter adds a line and saves nothing', async () => {
    const b = makeBackend({ family: false });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    const area = screen.getByRole('textbox', { name: 'Note on shop.orders' }) as HTMLTextAreaElement;
    await userEvent.type(area, 'one{Enter}two');

    expect(area.value).toBe('one\ntwo');
    expect(b.set).not.toHaveBeenCalled();
  });

  it('does not save a second time when a blur follows the save', async () => {
    const b = makeBackend({ family: false });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    const area = screen.getByRole('textbox', { name: 'Note on shop.orders' });
    fireEvent.change(area, { target: { value: 'once' } });
    await act(async () => {
      fireEvent.keyDown(area, { key: 'Enter', ctrlKey: true });
      fireEvent.blur(area);
    });

    await screen.findByText('once');
    expect(b.set).toHaveBeenCalledTimes(1);
  });

  it('gives the old text back when an existing Note is cleared and the field is left, and keeps the error for an explicit Save', async () => {
    const local = stored({ owner: { connectionId: CONN }, field: '', text: 'Keep me.' });
    const b = makeBackend({ family: false, rows: [local] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Edit: shop.orders' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Note on shop.orders' }));
    await userEvent.click(document.body);
    expect(await screen.findByText('Keep me.')).toBeTruthy();
    expect(screen.queryByRole('textbox', { name: 'Note on shop.orders' })).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: 'Edit: shop.orders' }));
    await userEvent.clear(screen.getByRole('textbox', { name: 'Note on shop.orders' }));
    await saveWithKeys();
    expect(screen.getByRole('alert').textContent).toContain('1 to 500');
    expect(screen.getByRole('textbox', { name: 'Note on shop.orders' })).toBeTruthy();
    expect(b.set).not.toHaveBeenCalled();
  });

  it('closes an unchanged edit on blur without writing, and an empty new Note leaves nothing', async () => {
    const local = stored({ owner: { connectionId: CONN }, field: '', text: 'Same.' });
    const b = makeBackend({ family: false, rows: [local] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Edit: shop.orders' }));
    await userEvent.click(document.body);
    await screen.findByText('Same.');
    expect(b.set).not.toHaveBeenCalled();

    await userEvent.click(within(row('amount')).getByRole('button', { name: 'Add note: amount' }));
    await userEvent.click(document.body);
    expect(screen.queryByRole('textbox', { name: 'Note on amount' })).toBeNull();
    expect(b.set).not.toHaveBeenCalled();
  });

  it('Cancel leaves the Note as it was', async () => {
    const local = stored({ owner: { connectionId: CONN }, field: '', text: 'Original.' });
    const b = makeBackend({ family: false, rows: [local] });
    render(<Stateful />);

    await userEvent.click(await screen.findByRole('button', { name: 'Edit: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), ' more');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    expect(screen.getByText('Original.')).toBeTruthy();
    expect(b.set).not.toHaveBeenCalled();
  });

  it('Save and the "This connection only" box are not a blur away from the editor', async () => {
    const b = makeBackend({ family: true });
    render(<Stateful />);
    await userEvent.click(await screen.findByRole('button', { name: 'Add a note: shop.orders' }));
    await userEvent.type(screen.getByRole('textbox', { name: 'Note on shop.orders' }), 'Pick the box.');
    await userEvent.click(screen.getByRole('checkbox', { name: 'This connection only' }));

    // The click moved focus off the textarea; nothing was saved by that blur.
    expect(b.set).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Save' }));
    expect(b.set).toHaveBeenCalledTimes(1);
    expect(b.set.mock.calls[0]![0].owner).toEqual({ connectionId: CONN });
  });
});

describe('Note text is plain text', () => {
  it('renders markup and a URL literally, with no element made from them', async () => {
    const text = '<b>bold</b> see https://example.com/x [link](https://example.com)';
    const note = stored({ owner: { connectionId: CONN }, field: 'amount', text });
    makeBackend({ family: false, rows: [note] });
    render(<Stateful />);

    const cell = await within(row('amount')).findByText(text);
    expect(cell.querySelector('a')).toBeNull();
    expect(cell.querySelector('b')).toBeNull();
    expect(cell.children).toHaveLength(0);
    expect(region().querySelector('a')).toBeNull();
    expect(cell.title).toBe(text);
  });
});
