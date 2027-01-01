import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { HintsProvider } from '../../src/hints/HintsProvider';
import { SettingsModal } from '../../src/pages/SettingsModal';
import { DEFAULT_LIVE_CAP } from '../../src/pages/Workspace/Live/liveFeed';
import { applyLiveCap } from '../../src/pages/Workspace/Live/liveFeedStore';

afterEach(() => {
  act(() => applyLiveCap(DEFAULT_LIVE_CAP));
  uninstallAtelierMock();
});

function mount(set: (k: string, v: unknown) => Promise<unknown>) {
  installAtelierMock({ prefs: { get: async () => null, set } as never });
  render(
    <HintsProvider>
      <SettingsModal initialSection="results" onClose={() => {}} />
    </HintsProvider>,
  );
}

const select = () => screen.getByRole('combobox', { name: 'Live changes kept' }) as HTMLInputElement;

describe('SettingsModal: Live changes kept (W21 §2.2)', () => {
  it('starts at 1,000 and saves the picked number', async () => {
    const set = vi.fn(async (_k: string, v: unknown) => v);
    mount(set);
    expect(select().value).toBe('1,000');
    fireEvent.click(select());
    fireEvent.click(await screen.findByRole('option', { name: '5,000' }));
    await waitFor(() => expect(set).toHaveBeenCalledWith('ui.live.maxChanges', 5000));
    expect(select().value).toBe('5,000');
  });

  it('goes back when the save is rejected', async () => {
    mount(async () => {
      throw new Error('disk full');
    });
    fireEvent.click(select());
    fireEvent.click(await screen.findByRole('option', { name: '200' }));
    await waitFor(() => expect(select().value).toBe('1,000'));
  });
});
