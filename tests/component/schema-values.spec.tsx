import { describe, it, expect, afterEach, vi } from 'vitest';
import React from 'react';
import userEvent from '@testing-library/user-event';
import { act, render, screen, within } from '../helpers/render';
import { SchemaView } from '../../src/pages/Workspace/SchemaView';
import { resetSchemaValues } from '../../src/pages/Workspace/schemaValueStore';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { DEFAULT_SCHEMA_TAB_STATE } from '@shared/defaults';
import type { SchemaTabState } from '@shared/types';

afterEach(() => {
  resetSchemaValues();
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

const DOCS = [
  { status: 'paid', ref: 'r-1', password: 'hunter2', tags: ['new'], meta: { n: 'x' } },
  { status: 'paid', ref: 'r-2', password: 'hunter3', tags: ['new'], meta: { n: 'x' } },
  ...['a', 'b', 'c', 'd', 'e'].map((s, i) => ({ status: s, ref: `r-${i + 3}` })),
];

function mock() {
  const sampleSchema = vi.fn(async () => ({ docs: DOCS }));
  installAtelierMock({ meta: { sampleSchema } });
  return sampleSchema;
}

function Stateful({
  initial = DEFAULT_SCHEMA_TAB_STATE,
  patches,
  onFilterValue,
  shown = true,
  tabId = 't1',
}: {
  initial?: SchemaTabState;
  patches?: Partial<SchemaTabState>[];
  onFilterValue?: React.ComponentProps<typeof SchemaView>['onFilterValue'];
  shown?: boolean;
  tabId?: string;
}) {
  const [state, setState] = React.useState<SchemaTabState>(initial);
  const onPatch = React.useCallback(
    (patch: Partial<SchemaTabState>) => {
      patches?.push(patch);
      setState((s) => ({ ...s, ...patch }));
    },
    [patches],
  );
  if (!shown) return null;
  return (
    <SchemaView
      tabId={tabId}
      connectionId="c1"
      dbName="shop"
      collection="orders"
      state={state}
      onPatch={onPatch}
      onFilterValue={onFilterValue}
    />
  );
}

const toggle = (path: string) => screen.findByRole('button', { name: `Values of ${path}` });

describe('SchemaView — values of a field', () => {
  it('starts closed, opens and closes by mouse and keyboard, and sends no request', async () => {
    const sampleSchema = mock();
    render(<Stateful />);
    const button = await toggle('status');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/share of sampled values/)).toBeNull();

    await userEvent.click(button);
    const common = screen.getByRole('region', { name: 'Most common, share of sampled values' });
    expect(within(common).getByText('"paid"')).toBeTruthy();
    expect(within(common).getByText('29%')).toBeTruthy();
    expect(within(common).getByText('1 more value')).toBeTruthy();
    expect(within(screen.getByRole('region', { name: 'Samples' })).getByText('"e"')).toBeTruthy();

    button.focus();
    await userEvent.keyboard('{Enter}');
    expect(screen.queryByText(/share of sampled values/)).toBeNull();
    await userEvent.keyboard(' ');
    expect(screen.getByText(/share of sampled values/)).toBeTruthy();
    expect(sampleSchema).toHaveBeenCalledTimes(1);
  });

  it('says so when every value is different', async () => {
    mock();
    render(<Stateful />);
    await userEvent.click(await toggle('ref'));
    expect(screen.getByText('Every value is different')).toBeTruthy();
    expect(screen.queryByText(/share of sampled values/)).toBeNull();
    expect(within(screen.getByRole('region', { name: 'Samples' })).getAllByRole('listitem')).toHaveLength(5);
  });

  it('heads a list with "Most common elements" and opens no object row', async () => {
    mock();
    render(<Stateful />);
    await userEvent.click(await toggle('tags'));
    expect(screen.getByRole('region', { name: 'Most common elements, share of sampled values' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Values of meta' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Values of meta.n' })).toBeTruthy();
  });

  it('opens a list that holds scalars beside documents', async () => {
    installAtelierMock({ meta: { sampleSchema: async () => ({ docs: [{ a: [{ q: 'x' }, 'loose'] }] }) } });
    render(<Stateful />);
    await userEvent.click(await toggle('a'));
    expect(screen.getByText('"loose"')).toBeTruthy();
  });

  it('patches the tab that was sampled', async () => {
    mock();
    const tabs: (string | undefined)[] = [];
    render(
      <SchemaView
        tabId="t9"
        connectionId="c1"
        dbName="shop"
        collection="orders"
        state={DEFAULT_SCHEMA_TAB_STATE}
        onPatch={(_, tabId) => tabs.push(tabId)}
      />,
    );
    await vi.waitFor(() => expect(tabs).toEqual(['t9']));
  });

  it('ignores the answer of a sample a newer one replaced', async () => {
    const answers: ((docs: unknown[]) => void)[] = [];
    installAtelierMock({
      meta: { sampleSchema: () => new Promise<{ docs: unknown[] }>((resolve) => answers.push((docs) => resolve({ docs }))) },
    });
    const patches: Partial<SchemaTabState>[] = [];
    const first = render(<Stateful patches={patches} />);
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    first.unmount();
    render(<Stateful patches={patches} />);
    await vi.waitFor(() => expect(answers).toHaveLength(2));

    await act(async () => answers[1]!([{ a: 'new' }]));
    await act(async () => answers[0]!([{ a: 'old' }]));

    expect(patches).toHaveLength(1);
    await userEvent.click(await toggle('a'));
    expect(screen.getByText('"new"')).toBeTruthy();
  });

  it('never renders a value of a secret-named field', async () => {
    mock();
    const { container } = render(<Stateful />);
    await userEvent.click(await toggle('password'));
    expect(screen.getByText('Values are hidden because this field is named like a secret.')).toBeTruthy();
    expect(container.innerHTML).not.toContain('hunter');
  });

  it('puts no value into the tab state', async () => {
    mock();
    const patches: Partial<SchemaTabState>[] = [];
    render(<Stateful patches={patches} />);
    await userEvent.click(await toggle('status'));
    expect(patches).toHaveLength(1);
    const saved = JSON.stringify(patches);
    for (const value of ['paid', 'r-1', 'hunter2', '"x"']) expect(saved).not.toContain(value);
  });

  it('keeps the values across an unmount of the view', async () => {
    const sampleSchema = mock();
    const patches: Partial<SchemaTabState>[] = [];
    const first = render(<Stateful patches={patches} />);
    await toggle('status');
    first.unmount();

    render(<Stateful initial={{ ...DEFAULT_SCHEMA_TAB_STATE, ...patches[0] }} />);
    await userEvent.click(await toggle('status'));
    expect(screen.getByText('"paid"')).toBeTruthy();
    expect(sampleSchema).toHaveBeenCalledTimes(1);
  });

  it('offers Resample on a restored tab', async () => {
    const sampleSchema = mock();
    render(
      <Stateful
        initial={{
          sampleSize: 100,
          ranAt: '2026-01-01T00:00:00.000Z',
          entries: [{ path: 'status', frequency: 1, types: { string: 7 } }],
        }}
      />,
    );
    await userEvent.click(await toggle('status'));
    expect(screen.getByText('Values are not saved with the tab.')).toBeTruthy();
    expect(sampleSchema).not.toHaveBeenCalled();

    const [, inRow] = screen.getAllByRole('button', { name: 'Resample' });
    await userEvent.click(inRow!);
    expect(await screen.findByText('"paid"')).toBeTruthy();
  });

  it('hands the whole value to Filter by this value', async () => {
    mock();
    const onFilterValue = vi.fn();
    render(<Stateful onFilterValue={onFilterValue} />);
    await userEvent.click(await toggle('status'));
    await userEvent.click(screen.getByRole('button', { name: 'Filter by status = "paid"' }));
    expect(onFilterValue).toHaveBeenCalledWith({ kind: 'raw', json: '{"status":"paid"}' });
  });

  it('shows no filter button without a handler', async () => {
    mock();
    render(<Stateful />);
    await userEvent.click(await toggle('status'));
    expect(screen.queryByRole('button', { name: /^Filter by/ })).toBeNull();
  });
});
