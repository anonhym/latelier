import { describe, it, expect, afterEach, vi } from 'vitest';
import { render, waitFor } from '../helpers/render';
import { ReferenceDrawer } from '../../src/features/references/ReferenceDrawer';
import type { IpcApi } from '@shared/ipc';
import type { ReferenceRule } from '@shared/types';
import { installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { Long, ObjectId } from 'bson';
import { ejsonParse } from '../../src/utils/ejson';

afterEach(() => uninstallAtelierMock());

const BASE: ReferenceRule = {
  id: 'r1',
  owner: { familyId: 'fam-1' },
  sourceDb: 'app',
  sourceCollection: 'orders',
  sourceField: 'userId',
  targetDb: 'app',
  targetCollection: 'users',
  targetField: '_id',
  projection: [],
  enabled: true,
  createdAt: '2026-04-01T00:00:00Z',
  updatedAt: '2026-04-01T00:00:00Z',
};

function mount(rule: ReferenceRule, resolve: IpcApi['refs']['resolve'], frameConnectionId?: string, value: unknown = 'u1') {
  installAtelierMock({ refs: { resolve } });
  render(
    <ReferenceDrawer
      stack={[{ id: 'f1', rule, value, label: 'userId', connectionId: frameConnectionId }]}
      connectionId="tab-conn"
      pinned={false}
      onPush={vi.fn()}
      onPop={vi.fn()}
      onClose={vi.fn()}
      onTogglePin={vi.fn()}
      width={320}
    />,
  );
}

describe('ReferenceDrawer — resolving a frame', () => {
  it('reads a shared rule through the tab\'s Connection', async () => {
    const resolve = vi.fn<IpcApi['refs']['resolve']>(async () => ({ ruleId: 'r1', found: false, documents: [], durationMs: 0 }));
    mount(BASE, resolve);
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    expect(resolve.mock.calls[0]![0].connectionId).toBe('tab-conn');
  });

  // A restored frame holds BSON objects, a fresh one the EJSON the results carry (#1123).
  it.each([
    ['an ObjectId', new ObjectId('64a7f0e1b1d4e8f2c3a45678'), '{"$oid":"64a7f0e1b1d4e8f2c3a45678"}'],
    ['a date', new Date(5), '{"$date":{"$numberLong":"5"}}'],
    ['a long', Long.fromString('9007199254740993'), '{"$numberLong":"9007199254740993"}'],
    ['several ObjectIds', [new ObjectId('64a7f0e1b1d4e8f2c3a45678')], '[{"$oid":"64a7f0e1b1d4e8f2c3a45678"}]'],
  ])('looks up %s by its own type, restored or fresh', async (_, restored, ejson) => {
    for (const value of [restored, JSON.parse(ejson), ejsonParse(ejson)]) {
      const resolve = vi.fn<IpcApi['refs']['resolve']>(async () => ({ ruleId: 'r1', found: false, documents: [], durationMs: 0 }));
      mount(BASE, resolve, undefined, value);
      await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
      expect(JSON.parse(resolve.mock.calls[0]![0].valueEjson)).toEqual(JSON.parse(ejson));
    }
  });

  it('reads a Connection-owned rule through its owner', async () => {
    const resolve = vi.fn<IpcApi['refs']['resolve']>(async () => ({ ruleId: 'r1', found: false, documents: [], durationMs: 0 }));
    mount({ ...BASE, owner: { connectionId: 'owner-conn' } }, resolve);
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    expect(resolve.mock.calls[0]![0].connectionId).toBe('owner-conn');
  });

  it('keeps a shared rule on the Connection its frame was opened on after the tab moves to another', async () => {
    const resolve = vi.fn<IpcApi['refs']['resolve']>(async () => ({ ruleId: 'r1', found: false, documents: [], durationMs: 0 }));
    mount(BASE, resolve, 'opened-on-conn');
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    expect(resolve.mock.calls[0]![0].connectionId).toBe('opened-on-conn');
  });

  it('reads a Connection-owned rule through its owner even when the frame names another Connection', async () => {
    const resolve = vi.fn<IpcApi['refs']['resolve']>(async () => ({ ruleId: 'r1', found: false, documents: [], durationMs: 0 }));
    mount({ ...BASE, owner: { connectionId: 'owner-conn' } }, resolve, 'opened-on-conn');
    await waitFor(() => expect(resolve).toHaveBeenCalledOnce());
    expect(resolve.mock.calls[0]![0].connectionId).toBe('owner-conn');
  });
});
