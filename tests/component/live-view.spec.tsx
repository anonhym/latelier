import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CollectionTab, LiveBatch, LiveChange, LiveStartInput } from '@shared/types';
import { DEFAULT_COLLECTION_TAB_STATE } from '@shared/defaults';
import { act, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { LiveView } from '../../src/pages/Workspace/Live/LiveView';
import { applyLiveCap, resetLiveFeeds, retainLiveFeeds } from '../../src/pages/Workspace/Live/liveFeedStore';
import { livePatch } from '../../src/pages/Workspace/collectionPatches';

let push: (batch: LiveBatch) => void;
let starts: LiveStartInput[];
let stops: string[];
let answer: () => Promise<void>;
const onShowDocument = vi.fn();

beforeEach(() => {
  starts = [];
  stops = [];
  answer = async () => undefined;
  installAtelierMock({
    live: {
      start: async (input: LiveStartInput) => {
        starts.push(input);
        await answer();
      },
      stop: async ({ streamId }: { streamId: string }) => void stops.push(streamId),
      onEvent: (cb: (b: LiveBatch) => void) => {
        push = (b) => act(() => cb(b));
        return () => {};
      },
    },
  } as never);
});
afterEach(() => {
  resetLiveFeeds();
  uninstallAtelierMock();
  onShowDocument.mockReset();
});

/** Holds the tab's state, so a patch comes back as props the way Workspace sends it. */
function Host({ id = 't1' }: { id?: string }) {
  const [state, setState] = React.useState<CollectionTab['state']>(DEFAULT_COLLECTION_TAB_STATE);
  const tab = { id, kind: 'collection', connectionId: 'c1', dbName: 'shop', collection: 'orders', state } as unknown as CollectionTab;
  return <LiveView tab={tab} onPatch={(p) => setState((s) => ({ ...s, ...livePatch(s, p) }))} onShowDocument={onShowDocument} />;
}

const button = (name: string) => screen.getByRole('button', { name });
const press = (name: string) => fireEvent.click(button(name));
const filterBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: 'Live filter' });
const rows = () => within(screen.getByRole('list', { name: 'Changes, newest first' })).getAllByRole('button', { expanded: false });
const status = () => screen.getByTestId('live-status').textContent;
const at = '2027-01-01T17:02:14.902Z';
const insert = (seq: number, doc: object = { total: { $numberInt: '42' } }): LiveChange => {
  const _id = { $oid: `6776f0c6c2d3e4f5a6b7${String(seq).padStart(4, '0')}` };
  return { seq, op: 'insert', at, idJson: JSON.stringify(_id), documentJson: JSON.stringify({ _id, ...doc }) };
};
const batch = (changes: LiveChange[], over: Partial<LiveBatch> = {}): LiveBatch => ({
  streamId: starts.at(-1)!.streamId,
  changes,
  skipped: 0,
  ...over,
});

async function startAndListen(): Promise<void> {
  press('Start');
  await screen.findByText(/^Listening since/);
}

describe('the Live view (W21 §2)', () => {
  it('starts nothing by itself, then lists changes newest first', async () => {
    render(<Host />);
    expect(screen.getByText('Watch this collection change')).toBeTruthy();
    expect(status()).toBe('Not listening');
    expect(starts).toEqual([]);

    await startAndListen();
    expect(starts).toEqual([{ streamId: expect.any(String), connectionId: 'c1', dbName: 'shop', collection: 'orders', filter: '' }]);
    push(batch([insert(1, { customer: 'Noah' }), { seq: 2, op: 'delete', at, idJson: '"gone"' }]));
    const [newest, oldest] = rows();
    expect(newest!.textContent).toMatch(/Delete.*gone.*The document is gone\. Only its _id is sent\./);
    expect(oldest!.textContent).toMatch(/Insert.*{ customer: "Noah" }/);
    expect(oldest!.textContent).toContain('14.902');
    expect(status()).toMatch(/· 2 changes$/);
  });

  it('opens an update on what it set, removed and shortened, and filters Documents to it', async () => {
    render(<Host />);
    await startAndListen();
    push(
      batch([
        {
          ...insert(1, { status: 'shipped', far: { $date: { $numberLong: 'NaN' } } }),
          op: 'update',
          setJson: '{"status":"shipped"}',
          removed: ['holdReason'],
          truncated: [{ field: 'tags', newSize: 2 }],
        },
      ]),
    );
    const row = rows()[0]!;
    expect(row.textContent).toContain('set status · removed holdReason · shortened tags');
    fireEvent.click(row);
    const detail = within(screen.getByTestId('live-change-detail'));
    expect(row.getAttribute('aria-expanded')).toBe('true');
    expect(detail.getByText('Fields set').nextSibling?.textContent).toContain('"shipped"');
    expect(detail.getByText('Fields removed').nextSibling?.textContent).toBe('holdReason');
    expect(detail.getByText('Arrays shortened').nextSibling?.textContent).toBe('tags (now 2 long)');
    expect(detail.getByText('Document after the change')).toBeTruthy();
    fireEvent.click(detail.getByRole('button', { name: 'Open in Documents' }));
    expect(onShowDocument).toHaveBeenCalledWith('{"_id":{"$oid":"6776f0c6c2d3e4f5a6b70001"}}');
  });

  it('copies a change with its types, and offers no document for a delete', async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator) as Navigator, { clipboard: { writeText } }));
    render(<Host />);
    await startAndListen();
    push(batch([{ seq: 1, op: 'delete', at, idJson: '{"$numberLong":"9007199254740993"}' }]));
    fireEvent.click(rows()[0]!);
    expect(screen.queryByRole('button', { name: 'Open in Documents' })).toBeNull();
    press('Copy change');
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const copied = JSON.parse(writeText.mock.calls[0]![0]) as Record<string, unknown>;
    expect(copied).toMatchObject({ operationType: 'delete', _id: { $numberLong: '9007199254740993' } });
    vi.unstubAllGlobals();
  });

  it('pauses, counts what waits, and brings it in on Resume', async () => {
    render(<Host />);
    await startAndListen();
    push(batch([insert(1)]));
    press('Pause');
    push(batch([insert(2), insert(3)]));
    expect(rows()).toHaveLength(1);
    expect(status()).toBe('Paused · 2 new changes waiting');
    press('Resume');
    expect(rows()).toHaveLength(3);
    press('Stop');
    expect(stops).toEqual([starts[0]!.streamId]);
    expect(rows()).toHaveLength(3);
    expect(button('Start')).toBeTruthy();
  });

  it('applies a Shell Syntax filter on Enter, replacing the stream and keeping the feed', async () => {
    render(<Host />);
    await startAndListen();
    push(batch([insert(1)]));
    fireEvent.change(filterBox(), { target: { value: "{status: 'paid'}" } });
    expect(screen.getByText('Press Enter to apply')).toBeTruthy();
    fireEvent.keyDown(filterBox(), { key: 'Enter' });
    await waitFor(() => expect(status()).toMatch(/^Listening/));
    expect(JSON.parse(starts[1]!.filter)).toEqual({ status: 'paid' });
    expect(stops).toEqual([starts[0]!.streamId]);
    expect(screen.queryByText('Press Enter to apply')).toBeNull();
    expect(screen.getByText(/deletes are left out/)).toBeTruthy();
    expect(rows()).toHaveLength(1);
  });

  it('starts nothing on a filter it cannot read', () => {
    render(<Host />);
    fireEvent.change(filterBox(), { target: { value: '{a: foo(1)}' } });
    press('Start');
    expect(within(screen.getByTestId('live-view')).getByRole('alert').textContent).not.toBe('');
    expect(starts).toEqual([]);
  });

  it('hides a kind without losing it, and always leaves one on', async () => {
    render(<Host />);
    await startAndListen();
    push(batch([insert(1)]));
    press('Insert');
    expect(button('Insert').getAttribute('aria-pressed')).toBe('false');
    expect(screen.getByText('No change of the kinds shown')).toBeTruthy();
    for (const kind of ['Update', 'Replace', 'Delete']) press(kind);
    expect(button('Delete').getAttribute('aria-pressed')).toBe('true');
    press('Insert');
    expect(rows()).toHaveLength(1);
  });

  it('clears the feed and goes on listening', async () => {
    render(<Host />);
    await startAndListen();
    push(batch([insert(1)], { skipped: 7 }));
    expect(screen.getByText(/^7 changes came too fast/)).toBeTruthy();
    press('Clear');
    expect(screen.getByText('No changes yet')).toBeTruthy();
    expect(screen.queryByText(/came too fast/)).toBeNull();
    expect(stops).toEqual([]);
  });

  it('says so when the stream ends by itself', async () => {
    render(<Host />);
    await startAndListen();
    push(batch([insert(1)], { end: { reason: 'dropped' } }));
    expect(screen.getByText(/^The collection was dropped at/).closest('[role="status"]')).toBeTruthy();
    expect(button('Start')).toBeTruthy();
    expect(rows()).toHaveLength(1);
  });

  it.each([
    ['standalone', { code: 'MONGO_ERROR', details: { live: 'standalone' } }, "This server can't send live changes", 'Check again'],
    ['a view', { code: 'MONGO_ERROR', details: { live: 'not-a-collection' } }, 'Live works on ordinary collections only', null],
    ['no permission', { code: 'UNAUTHORIZED' }, /needs the find and changeStream actions/, 'Try again'],
    ['anything else', { code: 'NETWORK' }, 'Live could not start', 'Try again'],
  ])('explains %s', async (_name, error, title, retry) => {
    answer = async () => {
      throw Object.assign(new Error('raw server text'), error);
    };
    render(<Host />);
    press('Start');
    expect(await screen.findByText(title)).toBeTruthy();
    if (retry === null) return;
    answer = async () => undefined;
    press(retry);
    expect(await screen.findByText(/^Listening since/)).toBeTruthy();
  });

  it('draws 200 changes at a time, and never more than the setting keeps', async () => {
    render(<Host />);
    await startAndListen();
    push(batch(Array.from({ length: 450 }, (_, i) => insert(i + 1))));
    expect(rows()).toHaveLength(200);
    press('Show older changes');
    press('Show older changes');
    expect(rows()).toHaveLength(450);
    act(() => applyLiveCap(200));
    expect(rows()).toHaveLength(200);
    expect(screen.queryByRole('button', { name: 'Show older changes' })).toBeNull();
  });

  it('keeps filling while the view is not on screen, and ends with its tab', async () => {
    const view = render(<Host />);
    await startAndListen();
    view.unmount();
    push(batch([insert(1)]));
    render(<Host />);
    expect(rows()).toHaveLength(1);
    act(() => retainLiveFeeds(['t1']));
    expect(stops).toEqual([]);
    act(() => retainLiveFeeds(['other']));
    expect(stops).toEqual([starts[0]!.streamId]);
  });
});
