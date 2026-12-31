import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { IPC_CHANNELS } from '@shared/ipc';
import type { SavedQuery, ScriptTab, ScriptTabState, WorkspaceTab } from '@shared/types';
import { createRouter } from '../../electron/ipc/router';
import { registerSavedChannels } from '../../electron/ipc/handlers/saved';
import { registerTabsChannels } from '../../electron/ipc/handlers/tabs';
import { SavedQueryRepo } from '../../electron/db/repositories/SavedQueryRepo';
import { SavedQueryService } from '../../electron/services/SavedQueryService';
import { WorkspaceTabRepo } from '../../electron/db/repositories/WorkspaceTabRepo';
import { WorkspaceStateService } from '../../electron/services/WorkspaceStateService';
import { createTempDb, insertConnectionRow, type TempDb, createTempCipher } from '../helpers/db';
import { createIpcShim } from '../helpers/ipcShim';
import { testSenderCheck } from '../helpers/ipcSender';

/** Opening, listing and reopening tabs linked to a Saved Script (W20 §4, §5), through the real router and SQLite. */
const CONN = 'saved-script-conn';
const OTHER = 'saved-script-other';

describe('script tabs and Saved Scripts, via router', () => {
  let tmp: TempDb;
  let shim: ReturnType<typeof createIpcShim>;

  async function call<T>(channel: string, input?: unknown): Promise<T> {
    const env = await shim.invoke<T>(channel, input);
    if (!env.ok) throw new Error(`${channel} failed: ${env.error.code} ${env.error.message}`);
    return env.data;
  }
  const save = (over: Record<string, unknown> = {}) =>
    call<SavedQuery>(IPC_CHANNELS.savedCreate, {
      connectionId: CONN,
      kind: 'script',
      name: 'Nightly',
      payload: { kind: 'script', source: 'db.a.find()', dbName: 'shop', maxTimeMs: 15_000 },
      ...over,
    });
  const open = (savedId: string) => call<ScriptTab>(IPC_CHANNELS.tabsOpenScript, { connectionId: CONN, savedId });
  const reopen = (initialState: Partial<ScriptTabState>) =>
    call<ScriptTab>(IPC_CHANNELS.tabsOpenScript, { connectionId: CONN, initialState });
  const list = () => call<WorkspaceTab[]>(IPC_CHANNELS.tabsList);
  const stateOf = async (id: string) => (await list()).find((t) => t.id === id)!.state as ScriptTabState;

  beforeEach(() => {
    tmp = createTempDb();
    insertConnectionRow(tmp.db, CONN);
    insertConnectionRow(tmp.db, OTHER);
    shim = createIpcShim();
    const router = createRouter(shim.ipcMain, testSenderCheck);
    const savedSvc = new SavedQueryService(new SavedQueryRepo(tmp.db, createTempCipher()));
    registerSavedChannels(router, savedSvc);
    registerTabsChannels(router, new WorkspaceStateService(new WorkspaceTabRepo(tmp.db, createTempCipher()), savedSvc));
  });
  afterEach(() => tmp.cleanup());

  it('opens a tab holding the stored script, linked to it', async () => {
    const saved = await save();
    const tab = await open(saved.id);
    const content = { source: 'db.a.find()', dbName: 'shop', maxTimeMs: 15_000 };
    expect(tab).toMatchObject({ kind: 'script', isActive: true, connectionId: CONN });
    expect(tab.state).toMatchObject({
      ...content,
      title: 'Nightly',
      savedId: saved.id,
      stored: { name: 'Nightly', ...content },
    });
    expect(await stateOf(tab.id)).toEqual(tab.state);
  });

  it('focuses the tab already linked to it and leaves its unsaved changes alone', async () => {
    const saved = await save();
    const first = await open(saved.id);
    await call(IPC_CHANNELS.tabsUpdate, { id: first.id, patch: { state: { source: 'edited' } } });
    await call(IPC_CHANNELS.tabsOpenScript, { connectionId: CONN });

    const again = await open(saved.id);

    expect(again.id).toBe(first.id);
    expect(again.state.source).toBe('edited');
    const tabs = await list();
    expect(tabs).toHaveLength(2);
    expect(tabs.find((t) => t.isActive)?.id).toBe(first.id);
  });

  it.each([
    ['an unknown id', async () => 'no-such-row', 'NOT_FOUND'],
    [
      'another kind',
      async () =>
        (
          await save({
            kind: 'aggregation',
            dbName: 'shop',
            collection: 'orders',
            payload: { kind: 'aggregation', stages: [] },
          })
        ).id,
      'VALIDATION',
    ],
    ["another connection's script", async () => (await save({ connectionId: OTHER })).id, 'VALIDATION'],
    [
      'an unreadable payload',
      async () => {
        const { id } = await save();
        tmp.db.prepare('UPDATE saved_queries SET payload_json = ? WHERE id = ?').run('{"kind":"script"}', id);
        return id;
      },
      'VALIDATION',
    ],
  ])('refuses %s and opens no tab', async (_label, makeId, code) => {
    const env = await shim.invoke(IPC_CHANNELS.tabsOpenScript, { connectionId: CONN, savedId: await makeId() });
    expect(env).toMatchObject({ ok: false, error: { code } });
    expect(await list()).toEqual([]);
  });

  it('opens a script stored with a field this version does not know', async () => {
    const { id } = await save();
    tmp.db
      .prepare('UPDATE saved_queries SET payload_json = ? WHERE id = ?')
      .run('{"kind":"script","source":"1","later":true}', id);
    expect((await open(id)).state.stored).toEqual({ name: 'Nightly', source: '1' });
  });

  it('keeps the link a Save writes to a tab, and drops it when it is cleared', async () => {
    const saved = await save();
    const tab = await call<ScriptTab>(IPC_CHANNELS.tabsOpenScript, { connectionId: CONN });
    const update = (state: unknown) => shim.invoke(IPC_CHANNELS.tabsUpdate, { id: tab.id, patch: { state } });
    const link = { savedId: saved.id, stored: { name: 'Nightly', source: '1', maxTimeMs: 60_000 } };

    expect((await update({ ...link, title: 'Nightly' })).ok).toBe(true);
    expect(await stateOf(tab.id)).toMatchObject({ ...link, title: 'Nightly' });
    // Without its source there is nothing to compare the tab with.
    expect(await update({ stored: { name: 'Nightly' } })).toMatchObject({ ok: false, error: { code: 'VALIDATION' } });

    expect((await update({ savedId: undefined, stored: undefined })).ok).toBe(true);
    const state = await stateOf(tab.id);
    expect(state).not.toHaveProperty('savedId');
    expect(state).not.toHaveProperty('stored');
  });

  it('unlinks a listed tab whose script is gone, and keeps its text', async () => {
    const saved = await save();
    const tab = await open(saved.id);
    await call(IPC_CHANNELS.tabsUpdate, { id: tab.id, patch: { state: { source: 'edited' } } });
    await call(IPC_CHANNELS.savedDelete, { id: saved.id });

    const state = await stateOf(tab.id);

    expect(state).toMatchObject({ title: 'Nightly', source: 'edited', dbName: 'shop', maxTimeMs: 15_000 });
    expect(state).not.toHaveProperty('savedId');
    expect(state).not.toHaveProperty('stored');
  });

  describe('a closed tab coming back', () => {
    const closed = (savedId: string): Partial<ScriptTabState> => ({
      title: 'Nightly',
      source: 'edited',
      savedId,
      stored: { name: 'Nightly', source: 'as it was at the close' },
    });

    it('is linked again, its text kept and compared with what is stored now', async () => {
      const saved = await save();
      const tab = await reopen(closed(saved.id));
      expect(tab.state).toMatchObject({
        source: 'edited',
        savedId: saved.id,
        stored: { name: 'Nightly', source: 'db.a.find()', dbName: 'shop', maxTimeMs: 15_000 },
      });
    });

    it.each([
      ['was deleted', async () => 'gone'],
      ['belongs to another connection', async () => (await save({ connectionId: OTHER })).id],
      [
        'no longer decrypts',
        async () => {
          const { id } = await save();
          tmp.db.prepare('UPDATE saved_queries SET payload_json = ? WHERE id = ?').run(Buffer.alloc(64, 1), id);
          return id;
        },
      ],
      [
        'is open in another tab',
        async () => {
          const { id } = await save();
          await open(id);
          return id;
        },
      ],
    ])('keeps its text and drops the link when the script %s', async (_label, makeId) => {
      const tab = await reopen(closed(await makeId()));
      expect(tab.state).toMatchObject({ title: 'Nightly', source: 'edited' });
      expect(tab.state).not.toHaveProperty('savedId');
      expect(tab.state).not.toHaveProperty('stored');
    });
  });
});
