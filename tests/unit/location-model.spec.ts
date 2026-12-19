import { describe, expect, it } from 'vitest';
import { mostRecentlyConnected } from '../../src/pages/Workspace/locationModel';
import type { ConnectionSummary } from '@shared/types';

const conn = (id: string, over: Partial<ConnectionSummary> = {}): ConnectionSummary => ({
  id,
  name: id.toUpperCase(),
  color: '#000',
  host: 'localhost',
  port: 27017,
  connectionType: 'standard',
  status: 'connected',
  readOnly: false,
  ...over,
});

describe('mostRecentlyConnected', () => {
  it('is null when nothing is connected', () => {
    expect(mostRecentlyConnected([])).toBeNull();
    expect(mostRecentlyConnected([conn('a', { status: 'unknown' }), conn('b', { status: 'connecting' })])).toBeNull();
  });

  it('picks the latest connect time among the connected', () => {
    const list = [
      conn('a', { connectedAt: '2026-11-13T10:00:00.000Z' }),
      conn('b', { connectedAt: '2026-11-13T12:00:00.000Z' }),
      conn('c', { connectedAt: '2026-11-13T11:00:00.000Z' }),
      // Later, but no longer connected.
      conn('d', { status: 'error', connectedAt: '2026-11-13T13:00:00.000Z' }),
    ];
    expect(mostRecentlyConnected(list)?.id).toBe('b');
  });

  it('prefers a timed Connection over an untimed one, and the first on a tie', () => {
    expect(mostRecentlyConnected([conn('a'), conn('b', { connectedAt: '2026-11-13T10:00:00.000Z' })])?.id).toBe('b');
    expect(mostRecentlyConnected([conn('a', { connectedAt: '2026-11-13T10:00:00.000Z' }), conn('b')])?.id).toBe('a');
    expect(mostRecentlyConnected([conn('a'), conn('b')])?.id).toBe('a');
  });
});
