import { describe, expect, it } from 'vitest';
import { navigatorRoots } from '../../src/pages/Workspace/navigatorRoots';
import type { ConnectionSummary } from '../../shared/types';

const conn = (id: string, status: ConnectionSummary['status'] = 'unknown'): ConnectionSummary => ({
  id,
  name: id,
  color: '#1A6835',
  host: 'localhost',
  port: 27017,
  connectionType: 'standard',
  readOnly: false,
  status,
});

const ids = (list: ConnectionSummary[]) => list.map((c) => c.id);
const none = new Set<string>();

describe('navigatorRoots', () => {
  it('keeps connected, connecting and failed as open, in the order given, whatever tabs or pins they have', () => {
    const all = [conn('b', 'error'), conn('a', 'connected'), conn('c', 'connecting')];
    expect(ids(navigatorRoots(all, none, none).open)).toEqual(['b', 'a', 'c']);
    expect(navigatorRoots(all, new Set(['a']), new Set(['b'])).closed).toEqual([]);
  });

  it('leaves out a closed Connection with no tab and no pin', () => {
    expect(navigatorRoots([conn('a'), conn('b', 'disconnected')], none, none)).toEqual({ open: [], closed: [] });
  });

  it('lists closed ones with tabs before pinned ones, each in the order given, and one that is both only once', () => {
    const all = ['pin1', 'tab1', 'both', 'neither', 'tab2', 'pin2'].map((id) => conn(id));
    const { closed } = navigatorRoots(all, new Set(['tab1', 'tab2', 'both']), new Set(['pin1', 'pin2', 'both']));
    expect(ids(closed)).toEqual(['tab1', 'both', 'tab2', 'pin1', 'pin2']);
  });
});
