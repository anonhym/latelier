import { test, expect, type Page } from '@playwright/test';
import fs from 'node:fs';
import {
  baseConnInput,
  freshUserData,
  startMemoryServer,
  stopAllMemoryServers,
  withAppOnUserData,
} from '../helpers/e2eApp';
import { WorkspacePage } from './pages';

test.afterAll(stopAllMemoryServers);

type Api = {
  conn: { create: (i: unknown) => Promise<{ id: string }>; list: () => Promise<Array<{ status: string }>> };
  mongo: { connect: (id: string) => Promise<unknown> };
  doc: { insert: (i: unknown) => Promise<unknown> };
  tabs: { openCollection: (i: unknown) => Promise<{ id: string }> };
  prefs: { set: (key: string, value: unknown) => Promise<unknown> };
};

/** The pool's own answer for the one saved Connection, not what the window draws. */
const poolStatus = (win: Page) =>
  win.evaluate(async () => (await (window as unknown as { atelier: Api }).atelier.conn.list())[0]!.status);

/** Saves one Connection with one tab, quits, and hands over the relaunched app. */
async function afterRelaunch(prefs: Record<string, unknown>, run: (win: Page) => Promise<void>) {
  const { host, port } = await startMemoryServer();
  const userDataDir = freshUserData();
  try {
    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await win.evaluate(
        async ({ input, stored }) => {
          const api = (window as unknown as { atelier: Api }).atelier;
          const c = await api.conn.create(input);
          await api.mongo.connect(c.id);
          await api.doc.insert({ connectionId: c.id, dbName: 'db', collection: 'items', docJson: '{"marker":"launch-row"}' });
          await api.tabs.openCollection({ connectionId: c.id, dbName: 'db', collection: 'items' });
          for (const [key, value] of Object.entries(stored)) await api.prefs.set(key, value);
        },
        { input: baseConnInput(host, port), stored: prefs },
      );
    });
    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await run(win);
    });
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
}

// The launch connect and its first listings are still settling when the user
// disconnects: none of them may bring the Connection back (#901).
test('a Connection disconnected right after launch stays disconnected', async () => {
  await afterRelaunch({}, async (win) => {
    const ws = new WorkspacePage(win);
    const root = ws.navigatorTree.getByRole('treeitem', { name: /^E2E Target\. Connected/ });
    await expect(root).toBeVisible({ timeout: 10_000 });
    await root.click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'Disconnect', exact: true }).click();
    await win.getByRole('alertdialog').getByRole('button', { name: 'Disconnect', exact: true }).click();
    await expect.poll(() => poolStatus(win)).toBe('unknown');

    await win.waitForTimeout(1_500);
    expect(await poolStatus(win)).toBe('unknown');
  });
});

test('with "Connect on launch" off, the restored tab waits for Connect', async () => {
  await afterRelaunch({ 'ui.workspace.connectOnLaunch': false }, async (win) => {
    await expect(win.getByRole('tab', { name: /items/ })).toBeVisible({ timeout: 10_000 });
    const connect = win.getByRole('main').getByRole('button', { name: 'Connect', exact: true });
    await expect(connect).toBeVisible();
    await win.waitForTimeout(1_500);
    expect(await poolStatus(win)).toBe('unknown');

    await connect.click();
    await expect(win.getByText('launch-row')).toBeVisible({ timeout: 10_000 });
  });
});
