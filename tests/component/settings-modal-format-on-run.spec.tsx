import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { SettingsModal } from '../../src/pages/SettingsModal';
import { HintsProvider } from '../../src/hints/HintsProvider';
import { applyFormatOnRun, formatOnRun } from '../../src/state/formatOnRun';

const KEY = 'ui.aggregation.formatOnRun';

afterEach(() => {
  uninstallAtelierMock();
  vi.restoreAllMocks();
  applyFormatOnRun(false);
});

async function mountSwitch(stored: boolean | null, set: (k: string, v: unknown) => Promise<unknown>) {
  const get = vi.fn(async (key: string) => (key === KEY ? stored : null));
  installAtelierMock({ prefs: { get, set } as never });
  render(
    <HintsProvider>
      <SettingsModal onClose={() => {}} />
    </HintsProvider>,
  );
  fireEvent.click(await screen.findByRole('tab', { name: 'Editor and startup' }));
  await waitFor(() => expect(get).toHaveBeenCalledWith(KEY));
  return (await screen.findByRole('switch', { name: 'Format stages on run' })) as HTMLInputElement;
}

describe('SettingsModal: format stages on run', () => {
  it('is off when the preference was never set', async () => {
    const sw = await mountSwitch(null, async (_k, v) => v);
    expect(sw.checked).toBe(false);
  });

  it('shows a stored on, and switching off saves it and reaches open tabs', async () => {
    const set = vi.fn(async (_k: string, v: unknown) => v);
    applyFormatOnRun(true);
    const sw = await mountSwitch(true, set);
    await waitFor(() => expect(sw.checked).toBe(true));
    fireEvent.click(sw);
    await waitFor(() => expect(set).toHaveBeenCalledWith(KEY, false));
    expect(formatOnRun()).toBe(false);
  });

  it('reverts when the save is rejected', async () => {
    const sw = await mountSwitch(null, async () => {
      throw new Error('disk full');
    });
    fireEvent.click(sw);
    await waitFor(() => expect(formatOnRun()).toBe(false));
    await waitFor(() => expect(sw.checked).toBe(false));
  });
});
