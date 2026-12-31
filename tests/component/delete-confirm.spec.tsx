import React from 'react';
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../helpers/render';
import { DeleteConfirm } from '../../src/pages/Workspace/DeleteConfirm';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { invalidateSampleSchemaCache } from '../../src/features/fieldSuggestions/sources/sampleSchemaSource';

// Mocked at the exact module DeleteConfirm imports; the rest stays real in
// case the dialog's tree reaches the suggestion sources through their barrel.
vi.mock('../../src/features/fieldSuggestions/sources/sampleSchemaSource', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/features/fieldSuggestions/sources/sampleSchemaSource')>()),
  invalidateSampleSchemaCache: vi.fn(),
}));

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
  vi.mocked(invalidateSampleSchemaCache).mockClear();
});

describe('DeleteConfirm — single document (regression)', () => {
  it('deletes via doc.deleteOne and never calls confirmDeleteMany', async () => {
    const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
    const confirmDeleteMany = vi.fn();
    installAtelierMock({ doc: { deleteOne, confirmDeleteMany } });

    const onClose = vi.fn();
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1', sku: 'a' }]}
        source="document"
        connectionName="Prod"
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    );

    expect(screen.getByText(/^Delete document from /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(deleteOne).toHaveBeenCalledTimes(1));
    expect(confirmDeleteMany).not.toHaveBeenCalled();
    expect(deleteOne).toHaveBeenCalledWith({
      connectionId: 'c1',
      dbName: 'app',
      collection: 'orders',
      filterJson: JSON.stringify({ _id: '1' }),
    });
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  // N0.1 — a row from a `find` with an `_id`-excluding projection carries no
  // `_id`. Deleting it must refuse (via `buildIdFilter` returning null)
  // rather than falling through to `JSON.stringify({ _id: undefined })` ===
  // "{}", which would silently delete an ARBITRARY document server-side.
  it('refuses to delete a document with no _id: surfaces an error and never calls doc.deleteOne', async () => {
    const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
    const confirmDeleteMany = vi.fn();
    installAtelierMock({ doc: { deleteOne, confirmDeleteMany } });

    const onClose = vi.fn();
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ sku: 'a' }]}
        source="document"
        connectionName="Prod"
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    );

    expect(screen.getByText(/^Delete document from /)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect(deleteOne).not.toHaveBeenCalled();
    expect(confirmDeleteMany).not.toHaveBeenCalled();
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  // #91 — the Delete button no longer goes real-`disabled` while `loading`
  // (only `data-disabled`/`aria-disabled` — a focused button that goes
  // real `disabled` gets blurred to `<body>` by Chromium, with nothing to
  // restore it on a failure). Two layers now stop a second click from
  // firing a second `doc.deleteOne`: `SubmitButton`'s own click-swallow
  // (the one actually reached here — this button is Mantine, not native),
  // and `handleDelete`'s own `loading` guard behind it. This test proves
  // the outcome, not which layer; removing `handleDelete`'s guard alone
  // does not go red, because `SubmitButton` already catches it first.
  it('a second click while a delete is in flight makes only one doc.deleteOne call', async () => {
    let resolveDeleteOne!: (v: { deletedCount: number }) => void;
    const deleteOne = vi.fn(
      () => new Promise<{ deletedCount: number }>((r) => (resolveDeleteOne = r)),
    );
    installAtelierMock({ doc: { deleteOne } });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1', sku: 'a' }]}
        source="document"
        connectionName="Prod"
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    const deleteBtn = screen.getByRole('button', { name: 'Delete' });
    fireEvent.click(deleteBtn);
    fireEvent.click(deleteBtn);

    expect(deleteOne).toHaveBeenCalledTimes(1);
    resolveDeleteOne({ deletedCount: 1 });
  });

  // read-only connections disable Delete outright rather than
  // letting the confirm flow run into a server-side rejection.
  it('disables Delete and never calls doc.deleteOne when readOnly is true, even on click, and shows the read-only alert', async () => {
    const deleteOne = vi.fn(async () => ({ deletedCount: 1 }));
    installAtelierMock({ doc: { deleteOne } });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1', sku: 'a' }]}
        source="document"
        connectionName="Prod"
        readOnly
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    const deleteBtn = screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(deleteBtn.disabled).toBe(true);

    fireEvent.click(deleteBtn);

    expect(deleteOne).not.toHaveBeenCalled();
    expect(
      screen.getByText('This connection is read-only. Deleting is disabled.'),
    ).toBeTruthy();
  });
});

describe('DeleteConfirm — delete-all-matching (filter-scoped)', () => {
  it('fetches the count exactly once on mount, even under StrictMode double-invocation', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 3, confirmToken: 'tok-1' }));
    installAtelierMock({ doc: { confirmDeleteMany } });

    render(
      <React.StrictMode>
        <DeleteConfirm
          connectionId="c1"
          dbName="app"
          collection="orders"
          docs={[]}
          source="filter"
          connectionName="Prod"
          filter='{"status":"pending"}'
          onClose={() => undefined}
          onDeleted={() => undefined}
        />
      </React.StrictMode>,
    );

    await waitFor(() => expect(confirmDeleteMany).toHaveBeenCalledTimes(1));
    expect(confirmDeleteMany).toHaveBeenCalledWith({
      connectionId: 'c1',
      dbName: 'app',
      collection: 'orders',
      filterJson: '{"status":"pending"}',
    });
  });

  it('shows the fetched count in the title once resolved', async () => {
    installAtelierMock({
      doc: { confirmDeleteMany: async () => ({ count: 42, confirmToken: 'tok-1' }) },
    });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    await waitFor(() => expect(screen.getByText(/42 matching document/)).toBeTruthy());
  });

  it('keeps Delete disabled until the collection name is typed and the count has resolved, then reuses the token from the count fetch (no second confirmDeleteMany call)', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 5, confirmToken: 'tok-xyz' }));
    const deleteMany = vi.fn(async () => ({ deletedCount: 5 }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });

    const onClose = vi.fn();
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={onClose}
        onDeleted={onDeleted}
      />,
    );

    const deleteBtn = () => screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;

    // Not yet typed the collection name, and count still resolving.
    expect(deleteBtn().disabled).toBe(true);

    // Type the collection name before the count resolves — still disabled.
    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });
    expect(deleteBtn().disabled).toBe(true);

    await waitFor(() => expect(confirmDeleteMany).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(deleteBtn().disabled).toBe(false));

    fireEvent.click(deleteBtn());

    await waitFor(() => expect(deleteMany).toHaveBeenCalledTimes(1));
    expect(deleteMany).toHaveBeenCalledWith({
      connectionId: 'c1',
      dbName: 'app',
      collection: 'orders',
      filterJson: '{"status":"pending"}',
      confirmToken: 'tok-xyz',
    });
    // No second confirmDeleteMany round trip on click.
    expect(confirmDeleteMany).toHaveBeenCalledTimes(1);
    expect(onDeleted).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps Delete disabled when the matched count resolves to 0, even after typing the collection name', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 0, confirmToken: 'tok-empty' }));
    const deleteMany = vi.fn();
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"nonexistent"}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    const deleteBtn = () => screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;

    await waitFor(() => expect(confirmDeleteMany).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });

    // Count resolved to 0 — even with the collection name typed correctly,
    // there is nothing to delete, so the button must stay disabled.
    expect(deleteBtn().disabled).toBe(true);
    fireEvent.click(deleteBtn());
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('states the pending delete is within the undo limit at 999 matches', async () => {
    installAtelierMock({
      doc: { confirmDeleteMany: async () => ({ count: 999, confirmToken: 'tok-1' }) },
    });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    await waitFor(() => expect(screen.getByText(/within the 1,000-document undo limit/i)).toBeTruthy());
    expect(screen.queryByText(/cannot be undone/)).toBeNull();
  });

  it('states the pending delete is beyond the undo limit at 1001 matches', async () => {
    installAtelierMock({
      doc: { confirmDeleteMany: async () => ({ count: 1001, confirmToken: 'tok-1' }) },
    });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    await waitFor(() => expect(screen.getByText(/cannot be undone/)).toBeTruthy());
  });

  it('surfaces a confirmDeleteMany rejection via the alert and leaves Delete disabled', async () => {
    installAtelierMock({
      doc: {
        confirmDeleteMany: async () => {
          throw new Error('boom');
        },
      },
    });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });

    await waitFor(() => expect(screen.getByRole('alert')).toBeTruthy());
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });

// W14 §9 — `deleteMany` sends only the filter, so with a collation on the tab
// it would delete a different set than the one on screen.
describe('DeleteConfirm — a collation refuses a delete by filter', () => {
  it('disables Delete, says why, and asks for no count: a count by the filter alone would mislead', async () => {
    const deleteMany = vi.fn();
    const confirmDeleteMany = vi.fn(async () => ({ count: 3, confirmToken: 'tok-1' }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"name":"a"}'
        collation='{"locale":"en","strength":2}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    expect(
      screen.getByText('Clear the collation to delete by filter: it would change which documents match.'),
    ).toBeTruthy();
    expect(screen.getByRole('dialog', { name: /^Delete matching documents from / })).toBeTruthy();
    expect(screen.queryByText('Counting matching documents…')).toBeNull();
    await Promise.resolve();
    expect(confirmDeleteMany).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Type orders to confirm' }), {
      target: { value: 'orders' },
    });
    const del = screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    fireEvent.click(del);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('a blank collation, or a single-document delete, is not refused', async () => {
    installAtelierMock({ doc: { confirmDeleteMany: async () => ({ count: 3, confirmToken: 'tok-1' }) } });
    const { unmount } = render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"name":"a"}'
        collation="  "
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByText(/3 matching documents/)).toBeTruthy());
    fireEvent.change(screen.getByRole('textbox', { name: 'Type orders to confirm' }), {
      target: { value: 'orders' },
    });
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
    unmount();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1' }]}
        source="document"
        connectionName="Prod"
        collation='{"locale":"en"}'
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    expect(screen.queryByText(/Clear the collation/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

// W14 §9 — a hint can name a sparse index, so the documents on screen can be
// fewer than the filter matches, and `deleteMany` sends only the filter.
describe('DeleteConfirm — a hint refuses a delete by filter', () => {
  const HINT_TEXT = 'Clear the hint to delete by filter: a hinted sparse index can show fewer documents than the filter matches.';

  it('disables Delete, says why, and asks for no count', async () => {
    const deleteMany = vi.fn();
    const confirmDeleteMany = vi.fn(async () => ({ count: 3, confirmToken: 'tok-1' }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });
    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"name":"a"}'
        hint="name_1_sparse"
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );

    expect(screen.getByText(HINT_TEXT)).toBeTruthy();
    expect(screen.getByRole('dialog', { name: /^Delete matching documents from / })).toBeTruthy();
    expect(screen.queryByText('Counting matching documents…')).toBeNull();
    await Promise.resolve();
    expect(confirmDeleteMany).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole('textbox', { name: 'Type orders to confirm' }), {
      target: { value: 'orders' },
    });
    const del = screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;
    expect(del.disabled).toBe(true);
    fireEvent.click(del);
    expect(deleteMany).not.toHaveBeenCalled();
  });

  it('a blank hint, or a single-document delete, is not refused', async () => {
    installAtelierMock({ doc: { confirmDeleteMany: async () => ({ count: 3, confirmToken: 'tok-1' }) } });
    const { unmount } = render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"name":"a"}'
        hint="  "
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    await waitFor(() => expect(screen.getByText(/3 matching documents/)).toBeTruthy());
    fireEvent.change(screen.getByRole('textbox', { name: 'Type orders to confirm' }), {
      target: { value: 'orders' },
    });
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
    unmount();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1' }]}
        source="document"
        connectionName="Prod"
        hint="name_1_sparse"
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    expect(screen.queryByText(/Clear the hint/)).toBeNull();
    expect((screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('DeleteConfirm — Undo hand-off', () => {
  it('passes the Reversible entry id of a single-document delete to onDeleted', async () => {
    installAtelierMock({ doc: { deleteOne: async () => ({ deletedCount: 1, auditId: 'a1' }) } });
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1' }]}
        source="document"
        connectionName="Prod"
        onClose={() => {}}
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('a1', 'Document deleted'));
  });

  it('says nothing was deleted, rather than claiming a delete, when deleteOne matched nothing', async () => {
    installAtelierMock({ doc: { deleteOne: async () => ({ deletedCount: 0 }) } });
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[{ _id: '1' }]}
        source="document"
        connectionName="Prod"
        onClose={() => {}}
        onDeleted={onDeleted}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() =>
      expect(onDeleted).toHaveBeenCalledWith(undefined, 'Nothing was deleted: the document was already gone'),
    );
  });

  it('passes the Reversible entry id of a delete-all-matching to onDeleted', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 5, confirmToken: 'tok-xyz' }));
    const deleteMany = vi.fn(async () => ({ deletedCount: 5, auditId: 'a2' }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => {}}
        onDeleted={onDeleted}
      />,
    );

    await waitFor(() => expect(confirmDeleteMany).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith('a2', '5 documents deleted'));
  });

  it('uses the singular for a delete-all that matched exactly one document', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 1, confirmToken: 'tok-xyz' }));
    const deleteMany = vi.fn(async () => ({ deletedCount: 1 }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });
    const onDeleted = vi.fn();

    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => {}}
        onDeleted={onDeleted}
      />,
    );

    await waitFor(() => expect(confirmDeleteMany).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledWith(undefined, '1 document deleted'));
  });
});
});

// The sample behind field suggestions is cached per collection. The dialog
// names the collection it deleted from with its own props: when it completes,
// the Focused Tab may be a different collection or none, so the caller can't.
describe('DeleteConfirm — field-suggestion sample', () => {
  const invalidate = vi.mocked(invalidateSampleSchemaCache);
  const renderSingle = (onDeleted = vi.fn(), docs: unknown[] = [{ _id: '1', sku: 'a' }]) =>
    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={docs}
        source="document"
        connectionName="Prod"
        onClose={() => {}}
        onDeleted={onDeleted}
      />,
    );
  const renderMany = (onDeleted = vi.fn()) =>
    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="app"
        collection="orders"
        docs={[]}
        source="filter"
        connectionName="Prod"
        filter='{"status":"pending"}'
        onClose={() => {}}
        onDeleted={onDeleted}
      />,
    );
  const confirmMany = async (confirmDeleteMany: ReturnType<typeof vi.fn>) => {
    await waitFor(() => expect(confirmDeleteMany).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  };

  it('is dropped for this collection once a single-document delete lands', async () => {
    installAtelierMock({ doc: { deleteOne: vi.fn(async () => ({ deletedCount: 1 })) } });
    const onDeleted = vi.fn();
    renderSingle(onDeleted);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'app', 'orders');
  });

  it('is dropped for this collection once a delete-all-matching lands', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 5, confirmToken: 'tok' }));
    installAtelierMock({
      doc: { confirmDeleteMany, deleteMany: vi.fn(async () => ({ deletedCount: 5, auditId: 'a2' })) },
    });
    const onDeleted = vi.fn();
    renderMany(onDeleted);

    await confirmMany(confirmDeleteMany);

    await waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'app', 'orders');
  });

  it('is dropped when a delete-all-matching fails, since deleteMany can stop part-way', async () => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 5, confirmToken: 'tok' }));
    const deleteMany = vi.fn(async () => {
      throw { code: 'MONGO_OP', message: 'connection lost' };
    });
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });
    const onDeleted = vi.fn();
    renderMany(onDeleted);

    await confirmMany(confirmDeleteMany);

    expect((await screen.findByRole('alert')).textContent).toMatch(/connection lost/);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledExactlyOnceWith('c1', 'app', 'orders');
  });

  it('is kept when no delete was sent: a document with no _id', async () => {
    installAtelierMock({ doc: { deleteOne: vi.fn() } });
    renderSingle(vi.fn(), [{ sku: 'a' }]);

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    await screen.findByRole('alert');
    expect(invalidate).not.toHaveBeenCalled();
  });
});

// W08 §10: three tiers, by how the documents were chosen.
// The server may have deleted before the connection dropped, so the caller
// refreshes and drops the older undo; any other failure is a refusal.
describe('DeleteConfirm — a lost connection', () => {
  const lost = (code: string) =>
    vi.fn(async () => {
      throw { code, message: 'delete failed' };
    });
  function mount(props: Pick<React.ComponentProps<typeof DeleteConfirm>, 'docs' | 'source' | 'filter'>) {
    const spies = { onClose: vi.fn(), onDeleted: vi.fn(), onMaybeWritten: vi.fn() };
    render(<DeleteConfirm connectionId="c1" dbName="app" collection="orders" connectionName="Prod" {...props} {...spies} />);
    return spies;
  }

  it.each([
    ['NETWORK', 1],
    ['UNAUTHORIZED', 0],
  ])('a single delete failing with %s reports a possible write %i time(s) and stays open', async (code, times) => {
    installAtelierMock({ doc: { deleteOne: lost(code) } });
    const { onClose, onDeleted, onMaybeWritten } = mount({ docs: [{ _id: '1' }], source: 'document' });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/delete failed/);
    expect(onMaybeWritten).toHaveBeenCalledTimes(times);
    expect(onDeleted).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    ['NETWORK', 1],
    ['UNAUTHORIZED', 0],
  ])('a delete by filter failing with %s reports a possible write %i time(s)', async (code, times) => {
    const confirmDeleteMany = vi.fn(async () => ({ count: 5, confirmToken: 'tok' }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany: lost(code) } });
    const { onMaybeWritten } = mount({ docs: [], source: 'filter', filter: '{"status":"pending"}' });
    await screen.findByText(/Delete 5 matching documents/);
    fireEvent.change(screen.getByPlaceholderText('orders'), { target: { value: 'orders' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));

    expect((await screen.findByRole('alert')).textContent).toMatch(/delete failed/);
    expect(onMaybeWritten).toHaveBeenCalledTimes(times);
  });

  it('a connection lost while counting reports nothing: no delete was sent', async () => {
    installAtelierMock({ doc: { confirmDeleteMany: lost('NETWORK') } });
    const { onMaybeWritten } = mount({ docs: [], source: 'filter', filter: '{"status":"pending"}' });

    await screen.findByRole('alert');
    expect(onMaybeWritten).not.toHaveBeenCalled();
  });
});

describe('DeleteConfirm — a confirmation sized to what it deletes', () => {
  const ids = (n: number) => Array.from({ length: n }, (_, i) => ({ _id: i + 1 }));
  const inFilter = (n: number) => JSON.stringify({ _id: { $in: ids(n).map((d) => d._id) } });
  function mount(props: { docs: unknown[]; filter: string; source: 'selection' | 'filter'; nameConnection?: boolean }, count: number) {
    const confirmDeleteMany = vi.fn(async () => ({ count, confirmToken: 'tok' }));
    const deleteMany = vi.fn(async () => ({ deletedCount: count }));
    installAtelierMock({ doc: { confirmDeleteMany, deleteMany } });
    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="shop"
        collection="orders"
        connectionName="Prod"
        onClose={() => undefined}
        onDeleted={() => undefined}
        {...props}
      />,
    );
    return { deleteMany };
  }
  const deleteButton = () => screen.getByRole('button', { name: 'Delete' }) as HTMLButtonElement;

  it('3 selected: no typing, the ids listed, Cancel holds focus so Enter on open deletes nothing', async () => {
    const { deleteMany } = mount({ docs: ids(3), filter: inFilter(3), source: 'selection' }, 3);
    const dialog = await screen.findByRole('dialog', { name: 'Delete 3 selected documents from shop.orders?' });
    expect(screen.queryByRole('textbox')).toBeNull();
    const list = screen.getByRole('list', { name: 'Documents to delete' });
    expect([...list.querySelectorAll('li')].map((li) => li.textContent)).toEqual(['1', '2', '3']);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Cancel' })));
    expect(document.activeElement).not.toBe(deleteButton());
    fireEvent.keyDown(dialog, { key: 'Enter' });
    expect(deleteMany).not.toHaveBeenCalled();
    await waitFor(() => expect(deleteButton().disabled).toBe(false));
    fireEvent.click(deleteButton());
    await waitFor(() => expect(deleteMany).toHaveBeenCalledWith(expect.objectContaining({ filterJson: inFilter(3) })));
  });

  it('21 selected asks for the collection name, and still says "selected"', async () => {
    mount({ docs: ids(21), filter: inFilter(21), source: 'selection' }, 21);
    expect(await screen.findByRole('dialog', { name: 'Delete 21 selected documents from shop.orders?' })).toBeTruthy();
    expect(screen.getByRole('textbox', { name: 'Type orders to confirm' })).toBeTruthy();
    expect(screen.queryByRole('list', { name: 'Documents to delete' })).toBeNull();
  });

  it('a non-empty filter asks for the collection name and shows the filter that will run', async () => {
    mount({ docs: [], filter: '{"status":"paid"}', source: 'filter' }, 7);
    expect(await screen.findByRole('dialog', { name: 'Delete 7 matching documents from shop.orders?' })).toBeTruthy();
    expect(screen.getByTestId('delete-filter').textContent).toBe('{"status":"paid"}');
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Type orders to confirm' })));
    expect(screen.queryByTestId('delete-all-band')).toBeNull();
  });

  it('{} puts the total and the Connection under a red band, and asks for the collection name', async () => {
    mount({ docs: [], filter: '{}', source: 'filter' }, 6382);
    await waitFor(() =>
      expect(screen.getByTestId('delete-all-band').textContent).toBe(
        'No filter — this deletes all 6,382 documents in shop.orders on Prod',
      ),
    );
    expect(screen.getByRole('textbox', { name: 'Type orders to confirm' })).toBeTruthy();
  });

  it('names the Connection in the title when more than one is open', async () => {
    mount({ docs: ids(2), filter: inFilter(2), source: 'selection', nameConnection: true }, 2);
    expect(await screen.findByRole('dialog', { name: 'Delete 2 selected documents from shop.orders on Prod?' })).toBeTruthy();
  });

  it('keeps naming the Connection when the other one closes under the dialog (#1117)', () => {
    installAtelierMock();
    const dialog = (nameConnection: boolean) => (
      <DeleteConfirm
        connectionId="c1"
        dbName="shop"
        collection="orders"
        docs={[{ _id: 1 }]}
        source="document"
        connectionName="Prod"
        nameConnection={nameConnection}
        onClose={() => undefined}
        onDeleted={() => undefined}
      />
    );
    const { rerender } = render(dialog(true));
    rerender(dialog(false));
    expect(screen.getByRole('dialog', { name: 'Delete document from shop.orders on Prod?' })).toBeTruthy();
  });

  it('a single document keeps its plain confirm, with the namespace', () => {
    installAtelierMock();
    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="shop"
        collection="orders"
        docs={[{ _id: 1 }]}
        source="document"
        connectionName="Prod"
        onClose={() => undefined}
        onDeleted={() => undefined}
      />,
    );
    expect(screen.getByRole('dialog', { name: 'Delete document from shop.orders?' })).toBeTruthy();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('no dialog calls a selection "matching", while counting or after', async () => {
    mount({ docs: ids(25), filter: inFilter(25), source: 'selection' }, 25);
    await screen.findByRole('dialog');
    expect(document.body.textContent).not.toMatch(/matching/);
    await waitFor(() => expect(screen.queryByText(/Checking the selected documents/)).toBeNull());
    expect(document.body.textContent).not.toMatch(/matching/);
  });
});
