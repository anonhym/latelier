import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';

const notifyError = vi.fn();
vi.mock('../../src/theme/notifications', async (orig) => {
  const mod = await orig<typeof import('../../src/theme/notifications')>();
  return { ...mod, notify: { ...mod.notify, error: notifyError } };
});

const KEY = 'logging.verbose';

afterEach(() => {
  uninstallAtelierMock();
  notifyError.mockReset();
  vi.resetModules();
});

async function mount(stored: boolean | null, set: (key: string, value: unknown) => Promise<unknown> = async (_k, v) => v) {
  const { SettingsProvider } = await import('../../src/pages/SettingsContext');
  const { VerboseLoggingBadge } = await import('../../src/components/VerboseLoggingBadge');
  const { HintsProvider } = await import('../../src/hints/HintsProvider');
  const { loadVerboseLogging } = await import('../../src/state/verboseLogging');
  const prefs = { get: vi.fn(async (k: string) => (k === KEY ? stored : null)), set: vi.fn(set) };
  installAtelierMock({ prefs: prefs as never });
  render(
    <HintsProvider>
      <SettingsProvider>
        <VerboseLoggingBadge />
      </SettingsProvider>
    </HintsProvider>,
  );
  await loadVerboseLogging();
  return prefs;
}

const badge = () => screen.queryByRole('button', { name: 'Verbose logging on. Open its setting' });

describe('verbose logging', () => {
  it('shows nothing when the preference was never set', async () => {
    await mount(null);
    expect(badge()).toBeNull();
  });

  it('shows a sign while on, which opens the setting; turning it off removes the sign', async () => {
    const prefs = await mount(true);
    fireEvent.click(await screen.findByRole('button', { name: 'Verbose logging on. Open its setting' }));
    const sw = (await screen.findByRole('switch', { name: 'Verbose logging' })) as HTMLInputElement;
    expect(sw.checked).toBe(true);
    expect(screen.getByText(/document contents, filters and shell/)).toBeTruthy();
    fireEvent.click(sw);
    await waitFor(() => expect(badge()).toBeNull());
    expect(prefs.set).toHaveBeenCalledWith(KEY, false);
  });

  it('takes the switch back and says why when it cannot be saved', async () => {
    await mount(true, async () => {
      throw new Error('disk full');
    });
    fireEvent.click(await screen.findByRole('button', { name: 'Verbose logging on. Open its setting' }));
    const sw = (await screen.findByRole('switch', { name: 'Verbose logging' })) as HTMLInputElement;
    fireEvent.click(sw);
    await waitFor(() => expect(notifyError).toHaveBeenCalledWith('disk full'));
    expect(sw.checked).toBe(true);
  });
});
