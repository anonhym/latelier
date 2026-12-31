// X01 §9: the one store behind every shown date, and the Settings control that sets it.
import { describe, it, expect, afterEach, vi } from 'vitest';
import userEvent from '@testing-library/user-event';
import { act, fireEvent, render, screen, waitFor } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { notifications } from '@mantine/notifications';
import { resetTimeZoneStore, setTimeZone, useTimeZone } from '../../src/state/timeZone';
import { SettingsModal } from '../../src/pages/SettingsModal';
import { HintsProvider } from '../../src/hints/HintsProvider';

afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  vi.restoreAllMocks();
});

function deferred<T>() {
  let resolve!: (v: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const flush = () => act(async () => {});

function mock(opts: { stored?: unknown; get?: () => Promise<unknown>; set?: (key: string, value: unknown) => Promise<unknown> } = {}) {
  const get = vi.fn(async (key: string) => (key === 'ui.timeZone' ? (opts.get ? opts.get() : (opts.stored ?? null)) : null));
  const set = vi.fn(opts.set ?? (async (_key: string, value: unknown) => value));
  const log = vi.fn(async () => undefined);
  installAtelierMock({ prefs: { get, set } as never, app: { log } as never });
  const reads = () => get.mock.calls.filter(([key]) => key === 'ui.timeZone').length;
  return { reads, set, log };
}

function Probe({ id = 'zone' }: { id?: string }) {
  return <output data-testid={id}>{useTimeZone() ?? 'machine'}</output>;
}
const shown = (id = 'zone') => screen.getByTestId(id).textContent;

describe('the time zone store', () => {
  it('starts on the machine zone and takes the stored one, read once for every reader', async () => {
    const m = mock({ stored: 'Asia/Tokyo' });
    render(<><Probe id="a" /><Probe id="b" /></>);
    expect(shown('a')).toBe('machine');
    await waitFor(() => expect(shown('a')).toBe('Asia/Tokyo'));
    expect(shown('b')).toBe('Asia/Tokyo');
    expect(m.reads()).toBe(1);
  });

  it.each([null, undefined, 'local'])('reads a stored %j as the machine zone, with nothing logged', async (stored) => {
    const m = mock({ stored });
    render(<Probe />);
    await flush();
    expect(shown()).toBe('machine');
    expect(m.log).not.toHaveBeenCalled();
  });

  it.each(['Mars/Olympus', 5])('reads a stored %j, which is no zone, as the machine zone and logs it', async (stored) => {
    const m = mock({ stored });
    render(<Probe />);
    await waitFor(() => expect(m.log).toHaveBeenCalled());
    expect(shown()).toBe('machine');
    expect(JSON.stringify(m.log.mock.calls)).toContain('loading the time zone');
  });

  it('shows a pick in every reader at once and stores it; the machine zone is stored as "local"', async () => {
    const m = mock();
    render(<><Probe id="a" /><Probe id="b" /></>);
    await flush();
    await act(() => setTimeZone('Asia/Tokyo'));
    expect([shown('a'), shown('b')]).toEqual(['Asia/Tokyo', 'Asia/Tokyo']);
    expect(m.set).toHaveBeenLastCalledWith('ui.timeZone', 'Asia/Tokyo');
    await act(() => setTimeZone(undefined));
    expect(shown('a')).toBe('machine');
    expect(m.set).toHaveBeenLastCalledWith('ui.timeZone', 'local');
  });

  it('a stored value that arrives after a pick does not replace it', async () => {
    const read = deferred<unknown>();
    mock({ get: () => read.promise });
    render(<Probe />);
    await act(() => setTimeZone('Asia/Tokyo'));
    await act(async () => read.resolve('Europe/Paris'));
    expect(shown()).toBe('Asia/Tokyo');
  });

  it('a read still out when the store is reset changes nothing', async () => {
    const read = deferred<unknown>();
    mock({ get: () => read.promise });
    const { unmount } = render(<Probe />);
    unmount();
    resetTimeZoneStore();
    await act(async () => read.resolve('Europe/Paris'));
    mock();
    render(<Probe />);
    await flush();
    expect(shown()).toBe('machine');
  });

  it('a failed save puts the previous zone back and rejects', async () => {
    mock({ stored: 'Europe/Paris', set: async () => { throw new Error('disk full'); } });
    render(<Probe />);
    await waitFor(() => expect(shown()).toBe('Europe/Paris'));
    await act(() => expect(setTimeZone('Asia/Tokyo')).rejects.toThrow('disk full'));
    expect(shown()).toBe('Europe/Paris');
  });

  it('two picks that both fail go back to the stored zone, not to the first pick', async () => {
    const first = deferred<unknown>();
    const second = deferred<unknown>();
    const set = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    mock({ stored: 'UTC', set });
    render(<Probe />);
    await waitFor(() => expect(shown()).toBe('UTC'));
    let picks!: Promise<unknown>;
    act(() => {
      picks = Promise.allSettled([setTimeZone('Asia/Tokyo'), setTimeZone('Europe/Paris')]);
    });
    await act(async () => {
      first.reject(new Error('disk full'));
      second.reject(new Error('disk full'));
      await picks;
    });
    expect(shown()).toBe('UTC');
  });

  it('a failed save leaves a newer pick alone', async () => {
    const first = deferred<unknown>();
    const set = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue(null);
    mock({ set });
    render(<Probe />);
    await flush();
    let failed!: Promise<void>;
    act(() => {
      failed = setTimeZone('Asia/Tokyo');
    });
    failed.catch(() => {});
    await act(() => setTimeZone('Europe/Paris'));
    await act(async () => {
      first.reject(new Error('disk full'));
      await expect(failed).rejects.toThrow('disk full');
    });
    expect(shown()).toBe('Europe/Paris');
  });
});

describe('Settings → Appearance → Time zone', () => {
  const mountSettings = async (opts: Parameters<typeof mock>[0] = {}) => {
    const m = mock(opts);
    render(
      <HintsProvider>
        <Probe />
        <SettingsModal onClose={() => {}} />
      </HintsProvider>,
    );
    const input = (await screen.findByRole('combobox', { name: 'Time zone' })) as HTMLInputElement;
    return { ...m, input };
  };

  it('shows Local (current) by default, then lists UTC and the IANA zones', async () => {
    const { input } = await mountSettings();
    expect(input.value).toBe('Local (current)');
    await userEvent.click(input);
    const options = (await screen.findAllByRole('option')).map((o) => o.textContent);
    expect(options.slice(0, 2)).toEqual(['Local (current)', 'UTC']);
    expect(options).toContain('America/New_York');
    expect(options.length).toBeGreaterThan(300);
  });

  it('finds a zone by typing, shows dates in it at once and stores it; Local goes back', async () => {
    const { input, set } = await mountSettings();
    await userEvent.click(input);
    fireEvent.change(input, { target: { value: 'tokyo' } });
    await userEvent.click(await screen.findByRole('option', { name: 'Asia/Tokyo' }));
    expect(shown()).toBe('Asia/Tokyo');
    expect(input.value).toBe('Asia/Tokyo');
    expect(set).toHaveBeenCalledWith('ui.timeZone', 'Asia/Tokyo');

    await userEvent.click(input);
    fireEvent.change(input, { target: { value: 'local' } });
    await userEvent.click(await screen.findByRole('option', { name: 'Local (current)' }));
    expect(shown()).toBe('machine');
    expect(set).toHaveBeenLastCalledWith('ui.timeZone', 'local');
  });

  it('shows the stored zone', async () => {
    const { input } = await mountSettings({ stored: 'Europe/Paris' });
    await waitFor(() => expect(input.value).toBe('Europe/Paris'));
  });

  it('a save that fails puts the control back and says so', async () => {
    const { input } = await mountSettings({ stored: 'Europe/Paris', set: async () => { throw new Error('disk full'); } });
    await waitFor(() => expect(input.value).toBe('Europe/Paris'));
    await userEvent.click(input);
    fireEvent.change(input, { target: { value: 'tokyo' } });
    await userEvent.click(await screen.findByRole('option', { name: 'Asia/Tokyo' }));
    expect(await screen.findByText(/disk full/)).toBeTruthy();
    await waitFor(() => expect(input.value).toBe('Europe/Paris'));
  });
});
