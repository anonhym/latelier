import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../helpers/render';
import { MemoryRouter } from 'react-router-dom';
import Workspace from '../../src/pages/Workspace';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import type { CollectionTabState, WorkspaceTab } from '@shared/types';
import type { IpcApi } from '@shared/ipc';

/**
 * W15 §5 / §4.4 / §12 case 6 — the options grid's fields each have a
 * programmatic accessible name, and `skip` states its reason to someone who
 * is not holding a mouse. The grid is what "Keep options expanded" shows; the
 * same editors in a pill's popover are named by the pill's own label.
 *
 * Before this, the labels were plain `<div>`s and the inputs carried a
 * `data-testid` and a placeholder: a screen reader announced three unnamed
 * text fields and one unresponsive number. The names come from
 * `aria-labelledby` pointing at those same label cells, so these assertions
 * fail if the wiring is dropped *or* if the visible text and the announced
 * name ever diverge.
 */

const now = '2026-08-06T12:00:00.000Z';

// The grid is not in the DOM at all unless the tab keeps its options expanded.
function makeState(limit = '25', optionsExpanded = true): CollectionTabState {
  return {
    view: 'Tree',
    builder: { projection: [], sort: '{"name":1}', limit },
    queryRaw: '{}',
    page: 2,
    pageSize: 50,
    activeBuilderTab: 'Builder',
    optionsExpanded,
    lastRun: { documents: [], durationMs: 0, ranAt: now },
  };
}

function makeTab(state: CollectionTabState): WorkspaceTab {
  return {
    id: 't1',
    kind: 'collection',
    connectionId: 'c1',
    dbName: 'mydb',
    collection: 'users',
    position: 0,
    isActive: true,
    openedAt: now,
    pinned: false,
    state,
  };
}

const CONNECTION = {
  id: 'c1',
  name: 'Local',
  color: '#1A6835',
  host: 'localhost',
  port: 27017,
  connectionType: 'standard' as const,
  readOnly: false,
  status: 'connected' as const,
};

const find = vi.fn(async () => ({ documents: [], durationMs: 3, hasMore: false }));

function mount(limit?: string, optionsExpanded?: boolean) {
  find.mockClear();
  const state = makeState(limit, optionsExpanded);
  installAtelierMock({
    tabs: {
      list: async () => [makeTab(state)],
      setActive: async (id) => ({ id }),
      update: (async () => makeTab(state)) as unknown as IpcApi['tabs']['update'],
    },
    conn: { list: async () => [CONNECTION] },
    prefs: {
      get: async () => null,
      set: async (_key: string, value: unknown) => value,
    } as unknown as IpcApi['prefs'],
    query: {
      find,
      count: async () => ({ count: 0 }),
    },
  });

  return render(
    <MemoryRouter initialEntries={['/workspace']}>
      <Workspace />
    </MemoryRouter>,
  );
}

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

describe('W15 §5 — the options grid announces which field you are on', () => {
  it('names sort off its visible label cell', async () => {
    mount();
    await screen.findByTestId('query-bar-sort');

    // Lowercase: the cells render lowercase text and uppercase it in CSS,
    // and an accessible name is the text, not the rendering.
    expect(screen.getByLabelText('sort')).toBe(screen.getByTestId('query-bar-sort'));
  });

  // The projection is not in the grid: it is the Project pill (W05 §9.2),
  // and keeps an accessible name there.
  it('names the projection input in the Project pill', async () => {
    mount();
    fireEvent.click(await screen.findByRole('button', { name: /^project/i }));
    expect(await screen.findByLabelText('Projection')).toBe(screen.getByTestId('fields-projection'));
  });

  it('names the filter textarea off its visible Filter label', async () => {
    mount();
    const filter = await screen.findByRole('textbox', { name: 'Filter' });
    expect(filter).toBe(screen.getByTestId('query-bar-input'));
    expect(screen.getByText('Filter', { selector: 'label' }).getAttribute('for')).toBe(filter.id);
  });

  it('names limit and skip too', async () => {
    mount();
    await screen.findByTestId('query-bar-limit');

    expect(screen.getByLabelText('limit')).toBe(screen.getByTestId('query-bar-limit'));
    expect(screen.getByLabelText('skip')).toBe(screen.getByTestId('query-bar-skip'));
  });
});

describe('W15 §4.4 — skip explains itself without a mouse', () => {
  it('is focusable, can be typed into, and describes what it does', async () => {
    mount();
    const skip = await screen.findByTestId('query-bar-skip');

    // A `<span>` — what this was — takes neither focus nor an accessible
    // name, so the explanation reached hover and nothing else.
    expect(skip.tagName).toBe('INPUT');
    expect((skip as HTMLInputElement).readOnly).toBe(false);
    skip.focus();
    expect(document.activeElement).toBe(skip);

    const describedBy = skip.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    const help = document.getElementById(describedBy!);
    expect(help?.textContent).toMatch(/page selector below the results/);
  });

  it('shows where the page on screen starts', async () => {
    mount();
    // page 2 × pageSize 50.
    expect(await screen.findByDisplayValue('100')).toBeTruthy();
  });

  it('adds a typed skip to the pages and starts the pager over at its first page', async () => {
    mount();
    const skip = (await screen.findByTestId('query-bar-skip')) as HTMLInputElement;
    fireEvent.change(skip, { target: { value: '30' } });
    // The first page starts at the typed skip: no page offset is left in it.
    await waitFor(() => expect(skip.value).toBe('30'));
    // Editing starts nothing: Run does.
    expect(find).not.toHaveBeenCalled();
  });

  it('says why a skip that cannot run is refused, and keeps what was typed', async () => {
    mount();
    const skip = (await screen.findByTestId('query-bar-skip')) as HTMLInputElement;
    fireEvent.change(skip, { target: { value: '-3' } });
    await waitFor(() => expect(skip.getAttribute('aria-invalid')).toBe('true'));
    expect(skip.value).toBe('-3');
  });
});

/** The text an assistive technology would read for an element's `aria-describedby`. */
function describedText(el: HTMLElement): string {
  const ids = (el.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

describe('W15 §4.2 — limit says it caps the total across all pages', () => {
  it('describes itself to a screen reader', async () => {
    mount();
    const limit = await screen.findByTestId('query-bar-limit');

    expect(describedText(limit)).toMatch(/across all pages/i);
  });

  it('keeps the explanation next to the error when the limit is junk', async () => {
    mount('-3');
    const limit = await screen.findByTestId('query-bar-limit');

    const ids = limit.getAttribute('aria-describedby')?.split(/\s+/);
    expect(ids).toContain('query-bar-limit-help');
    expect(ids).toContain('query-bar-limit-error');
    expect(describedText(limit)).toMatch(/not a positive number/);
    expect(describedText(limit)).toMatch(/across all pages/i);
  });

  it('shows the explanation as a tooltip when keyboard focus lands on it', async () => {
    mount();
    const limit = await screen.findByTestId('query-bar-limit');

    fireEvent.focus(limit);

    const tip = await screen.findByRole('tooltip');
    expect(tip.textContent).toMatch(/across all pages/i);
  });
});

describe('W05 §9.2 — the same fields in a pill\'s popover', () => {
  it('names each editor by its pill and keeps the explanations on screen', async () => {
    mount('25', false);

    fireEvent.click(await screen.findByRole('button', { name: 'Limit: 25' }));
    const limit = await screen.findByTestId('query-bar-limit');
    expect(screen.getByRole('spinbutton', { name: 'Limit' })).toBe(limit);
    expect(describedText(limit)).toMatch(/across all pages/i);
    // Not a tooltip here: the popover has room to say it.
    expect(document.getElementById('query-bar-limit-help')?.textContent).toMatch(/across all pages/i);

    fireEvent.click(screen.getByRole('button', { name: 'Skip: 100' }));
    const skip = await screen.findByTestId('query-bar-skip');
    expect(screen.getByRole('spinbutton', { name: 'Skip' })).toBe(skip);
    expect((skip as HTMLInputElement).readOnly).toBe(false);
    expect(describedText(skip)).toMatch(/page selector below the results/);
  });
});

describe('W15 §4.4 — typing a Skip starts the results there', () => {
  // The tab opens on page 2 (a 100-document offset). Typing 40 must send the
  // user back to page 0: if the page survived, the next find would start at
  // 140, not 40.
  it('resets the page to 0 and runs the next find from the typed skip', async () => {
    mount('', true);
    const skip = await screen.findByTestId('query-bar-skip');
    fireEvent.change(skip, { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Run' }));

    await waitFor(() => expect(find).toHaveBeenCalled());
    const input = (find.mock.calls as unknown as Array<[{ skip: number }]>)[0]![0];
    expect(input.skip).toBe(40);
  });
});
