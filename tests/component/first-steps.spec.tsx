import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MantineProvider } from '@mantine/core';
import type { ConnectionSummary, FeatureHintId, FirstStepId, FirstStepsState } from '../../shared/types';
import { installAtelierMock } from '../helpers/atelierMock';
import { HintsProvider } from '../../src/hints/HintsProvider';
import { useFeatureHint } from '../../src/hints/useFeatureHint';
import { useHints } from '../../src/hints/HintsContext';
import { FirstStepsProvider } from '../../src/features/firstSteps/FirstStepsProvider';
import { FirstStepsSection } from '../../src/features/firstSteps/FirstStepsSection';
import { useFirstSteps } from '../../src/features/firstSteps/FirstStepsContext';

const KEY = 'ui.firstSteps';
const ALL: FirstStepId[] = ['open-collection', 'run-query', 'preview-stage', 'follow-reference', 'find-action'];

function Probe({ id, available }: { id: FeatureHintId; available?: boolean }) {
  const hint = useFeatureHint(id, true, available);
  const { request } = useHints();
  return (
    <>
      <output data-testid={id}>{hint.visible ? 'shown' : 'not shown'}</output>
      <button onClick={() => request(id)}>ask {id}</button>
      <button onClick={hint.dismiss}>dismiss {id}</button>
    </>
  );
}

function Controls() {
  const { complete, restart } = useFirstSteps();
  return (
    <>
      {ALL.map((id) => (
        <button key={id} onClick={() => complete(id)}>{`do ${id}`}</button>
      ))}
      <button onClick={restart}>restart</button>
    </>
  );
}

function mount(opts: {
  stored?: FirstStepsState;
  saved?: number;
  getFails?: boolean;
  onStep?: (id: FirstStepId) => string | null;
  available?: boolean;
} = {}) {
  const store = new Map<string, unknown>(opts.stored ? [[KEY, opts.stored]] : []);
  const set = vi.fn(async (key: string, value: unknown) => {
    store.set(key, value);
  });
  installAtelierMock({
    conn: { list: async () => Array.from({ length: opts.saved ?? 0 }, () => ({}) as ConnectionSummary) },
    prefs: {
      get: (async (key: string) => {
        if (opts.getFails && key === KEY) throw new Error('disk');
        return store.get(key) ?? null;
      }) as never,
      set: set as never,
    },
  });
  const tree = (available?: boolean, probe = true) => (
    <MantineProvider>
      <HintsProvider>
        <FirstStepsProvider>
          <FirstStepsSection onStep={opts.onStep ?? (() => null)} />
          <Controls />
          {probe && <Probe id="run.execute" available={available} />}
          <Probe id="tabs.pin" />
        </FirstStepsProvider>
      </HintsProvider>
    </MantineProvider>
  );
  const view = render(tree(opts.available));
  return { store, set, setAvailable: (a: boolean) => view.rerender(tree(a)), setProbe: (on: boolean) => view.rerender(tree(undefined, on)) };
}

const list = () => screen.findByRole('region', { name: 'First steps' });
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole('button', { name }));
const pastSettle = () => act(() => new Promise((r) => setTimeout(r, 1600)));

afterEach(cleanup);

describe('First steps list (#38)', () => {
  it('shows to a profile with no saved Connection and remembers the decision', async () => {
    const { store } = mount();
    expect(within(await list()).getByText('0 of 5')).toBeTruthy();
    expect(store.get(KEY)).toEqual({ done: [], collapsed: false, hidden: false });
  });

  it('never shows to a profile that already has a Connection', async () => {
    const { store } = mount({ saved: 2 });
    await waitFor(() => expect(store.get(KEY)).toEqual({ done: [], collapsed: false, hidden: true }));
    expect(screen.queryByRole('region', { name: 'First steps' })).toBeNull();
  });

  it('draws nothing and stores nothing when the preference cannot be read', async () => {
    const { set } = mount({ getFails: true });
    await pastSettle();
    expect(screen.queryByRole('region', { name: 'First steps' })).toBeNull();
    expect(set).not.toHaveBeenCalledWith(KEY, expect.anything());
    expect(screen.getByTestId('run.execute').textContent).toBe('shown');
  });

  it('ticks a step, saves it, and says it is done to a screen reader', async () => {
    const { store } = mount();
    const section = within(await list());
    click('do run-query');
    expect(section.getByText('1 of 5')).toBeTruthy();
    expect(section.getByRole('button', { name: /^Run a query.*done/ })).toBeTruthy();
    expect(store.get(KEY)).toEqual({ done: ['run-query'], collapsed: false, hidden: false });
  });

  it('counts a step done before the preference was read', async () => {
    mount();
    click('do find-action');
    expect(within(await list()).getByText('1 of 5')).toBeTruthy();
  });

  it('collapses, and stays so in the stored state', async () => {
    const { store } = mount();
    const section = within(await list());
    fireEvent.click(section.getByRole('button', { name: /^First steps/ }));
    expect(section.getByRole('button', { name: /^First steps/ }).getAttribute('aria-expanded')).toBe('false');
    expect(section.queryByRole('button', { name: /Run a query/ })).toBeNull();
    expect(store.get(KEY)).toEqual({ done: [], collapsed: true, hidden: false });
  });

  it('says so once after the fifth step, then is gone', async () => {
    const { store } = mount({ stored: { done: ALL.slice(0, 4), collapsed: false, hidden: false } });
    const section = within(await list());
    click('do find-action');
    expect(section.getByText(/You have tried them all/)).toBeTruthy();
    expect(store.get(KEY)).toMatchObject({ hidden: true });
    fireEvent.click(section.getByRole('button', { name: 'Hide first steps' }));
    expect(screen.queryByRole('region', { name: 'First steps' })).toBeNull();
    cleanup();
    mount({ stored: store.get(KEY) as FirstStepsState });
    await act(async () => {});
    expect(screen.queryByText(/You have tried them all/)).toBeNull();
  });

  it('comes back unticked when restarted', async () => {
    const { store } = mount({ stored: { done: ALL, collapsed: true, hidden: true } });
    await act(async () => {});
    click('restart');
    expect(within(await list()).getByText('0 of 5')).toBeTruthy();
    expect(store.get(KEY)).toEqual({ done: [], collapsed: false, hidden: false });
  });

  it('passes a click to the caller and speaks its answer', async () => {
    const onStep = vi.fn(() => 'Open a collection first.');
    mount({ onStep });
    const section = within(await list());
    fireEvent.click(section.getByRole('button', { name: /Follow a reference/ }));
    expect(onStep).toHaveBeenCalledWith('follow-reference');
    expect(await section.findByText('Open a collection first.')).toBeTruthy();
  });
});

describe('First steps and the hints it covers (#38)', () => {
  it('holds a covered hint back while the list shows, and lets others through', async () => {
    mount();
    await list();
    await pastSettle();
    expect(screen.getByTestId('run.execute').textContent).toBe('not shown');
    expect(screen.getByTestId('tabs.pin').textContent).toBe('shown');
  });

  it('gives the hint back when the list is hidden early', async () => {
    mount();
    await list();
    await pastSettle();
    click('Hide first steps');
    expect(screen.getByTestId('run.execute').textContent).toBe('shown');
  });

  it('dismisses the hint of a step that was done', async () => {
    mount();
    await list();
    await pastSettle();
    click('do run-query');
    click('Hide first steps');
    expect(screen.getByTestId('run.execute').textContent).toBe('not shown');
  });

  it('shows a hint that is asked for, alone, until it is dismissed', async () => {
    mount();
    await list();
    await pastSettle();
    click('ask run.execute');
    expect(screen.getByTestId('run.execute').textContent).toBe('shown');
    expect(screen.getByTestId('tabs.pin').textContent).toBe('not shown');
    click('dismiss run.execute');
    expect(screen.getByTestId('run.execute').textContent).toBe('not shown');
    expect(screen.getByTestId('tabs.pin').textContent).toBe('shown');
    click('ask run.execute');
    expect(screen.getByTestId('run.execute').textContent).toBe('shown');
  });

  it('drops a request when the screen that shows it goes away', async () => {
    const { setProbe } = mount();
    await list();
    await pastSettle();
    click('ask run.execute');
    expect(screen.getByTestId('tabs.pin').textContent).toBe('not shown');
    setProbe(false);
    expect(screen.getByTestId('tabs.pin').textContent).toBe('shown');
    setProbe(true);
    expect(screen.getByTestId('run.execute').textContent).toBe('not shown');
  });

  it('drops a request once its anchor leaves the screen', async () => {
    const { setAvailable } = mount();
    await list();
    click('ask run.execute');
    expect(screen.getByTestId('run.execute').textContent).toBe('shown');
    setAvailable(false);
    expect(screen.getByTestId('run.execute').textContent).toBe('not shown');
    setAvailable(true);
    expect(screen.getByTestId('run.execute').textContent).toBe('not shown');
  });
});
