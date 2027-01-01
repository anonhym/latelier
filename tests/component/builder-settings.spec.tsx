// The two kind-change settings (W04 §11): what each one changes in a row when
// off, and the Settings controls that store them. The "on" behaviour is the
// default `cond-kind-change` and `cond-mixed-type` cover.
import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '../helpers/render';
import { mountBuilder } from '../helpers/builderMount';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { invalidateSampleSchemaCache } from '../../src/features/fieldSuggestions/sources/sampleSchemaSource';
import { resetBuilderPrefs } from '../../src/state/builderPrefs';
import type { IpcApi } from '@shared/ipc';

afterEach(() => {
  uninstallAtelierMock();
  invalidateSampleSchemaCache();
  resetBuilderPrefs();
  vi.restoreAllMocks();
});

const prefsWith = (values: Record<string, unknown>) => ({
  get: (async (key: string) =>
    key === 'ui.workspace.builderCollapsed' ? false : (values[key] ?? null)) as IpcApi['prefs']['get'],
});

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe('convert values when a field changes, off', () => {
  it('leaves the value as typed and offers the sampled type', async () => {
    await mountBuilder('{"name":"3"}', {
      docs: Array(10).fill({ qty: 3, name: 'a' }),
      prefs: prefsWith({ 'ui.builder.autoConvert': false }),
    });
    const field = await waitFor(() => screen.getByPlaceholderText('field'));
    await waitFor(() => expect(window.atelier!.meta.sampleSchema).toHaveBeenCalled());
    await settle();

    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: 'qty' } });
    await settle();
    fireEvent.blur(field);

    expect(await screen.findByRole('button', { name: 'Use number' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.getByRole('button', { name: /^Value type: string/ })).toBeTruthy();
  });
});

describe('offer Match either, off', () => {
  it('keeps the hint and drops the action', async () => {
    const docs = [...Array(6).fill({ zip: '75001' }), ...Array(4).fill({ zip: 75001 })];
    await mountBuilder('{"zip":"75001"}', { docs, prefs: prefsWith({ 'ui.builder.matchEither': false }) });

    expect(await screen.findByText(/^Skips the 40%/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Match either' })).toBeNull();
  });
});

describe('SettingsModal: Query Builder', () => {
  async function mountSettings(get: (key: string) => Promise<unknown>, set: (k: string, v: unknown) => Promise<unknown>) {
    const { SettingsModal } = await import('../../src/pages/SettingsModal');
    const { HintsProvider } = await import('../../src/hints/HintsProvider');
    installAtelierMock({ prefs: { get, set } as never });
    render(
      <HintsProvider>
        <SettingsModal initialSection="builder" onClose={() => {}} />
      </HintsProvider>,
    );
  }

  const control = (name: string) => screen.getByRole('switch', { name }) as HTMLInputElement;

  it.each([
    ['Convert values when a field changes', 'ui.builder.autoConvert'],
    ['Offer Match either on mixed fields', 'ui.builder.matchEither'],
    ['Rank operators by use', 'ui.builder.rankOperators'],
  ])('%s starts on and saves off', async (name, key) => {
    const set = vi.fn(async (_k: string, v: unknown) => v);
    await mountSettings(async () => null, set);
    await settle();
    expect(control(name).checked).toBe(true);

    fireEvent.click(control(name));

    await waitFor(() => expect(set).toHaveBeenCalledWith(key, false));
    expect(control(name).checked).toBe(false);
  });

  it('shows a stored off, and reverts when the save is rejected', async () => {
    const name = 'Offer Match either on mixed fields';
    await mountSettings(
      async (key) => (key === 'ui.builder.matchEither' ? false : null),
      async () => {
        throw new Error('disk full');
      },
    );
    await waitFor(() => expect(control(name).checked).toBe(false));

    fireEvent.click(control(name));

    await waitFor(() => expect(control(name).checked).toBe(false));
  });
});
