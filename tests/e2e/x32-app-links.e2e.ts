import { test, expect, type ElectronApplication, type Page } from '@playwright/test';
import { freshUserData, startMemoryServer, stopAllMemoryServers, withAppOnUserData } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import fs from 'node:fs';

test.afterAll(stopAllMemoryServers);

/**
 * X32, end to end: a `latelier://` link reaches the app the three ways an OS
 * hands one over (the launch command line, a second instance's argv on
 * Windows and Linux, `open-url` on macOS), and only navigates. The OS-level
 * registration is not exercised here: a test instance never registers the
 * scheme, so the human checklist in X32's acceptance criteria covers it.
 */

const NOWHERE = "This L'Atelier link does not point to anything here.";

interface BridgeApi {
  conn: { create: (i: unknown) => Promise<{ id: string; name: string }> };
  mongo: { status: (id: string) => Promise<{ status: string }> };
  tabs: { list: () => Promise<Array<{ kind: string; connectionId: string; isActive: boolean }>> };
}

async function createConnection(win: Page, host: string, port: number, name: string): Promise<string> {
  return win.evaluate(
    async ({ host, port, name }) => {
      const api = (window as unknown as { atelier: BridgeApi }).atelier;
      const conn = await api.conn.create({
        name,
        color: '#1A6835',
        connectionType: 'standard',
        host,
        port,
        authMech: 'none',
        tls: { enabled: false, verify: true },
        advanced: {
          connectTimeoutMs: 3000,
          socketTimeoutMs: 3000,
          serverSelectionTimeoutMs: 3000,
          readPreference: 'primary',
          maxPoolSize: 5,
          directConnection: true,
        },
      });
      return conn.id;
    },
    { host, port, name },
  );
}

/** The active tab, as main stores it. */
const activeTab = (win: Page) =>
  win.evaluate(async () => {
    const tabs = await (window as unknown as { atelier: BridgeApi }).atelier.tabs.list();
    const active = tabs.find((t) => t.isActive);
    return active ? { kind: active.kind, connectionId: active.connectionId } : null;
  });

const statusOf = (win: Page, id: string) =>
  win.evaluate(async (id) => (await (window as unknown as { atelier: BridgeApi }).atelier.mongo.status(id)).status, id);

/** A link delivered as Windows and Linux deliver it to the running app: in a second instance's argv. */
const sendBySecondInstance = (app: ElectronApplication, link: string) =>
  app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit('second-instance', { preventDefault() {} }, ['electron', '.', link], '/');
  }, link);

/** A link delivered as macOS delivers it. */
const sendByOpenUrl = (app: ElectronApplication, link: string) =>
  app.evaluate(({ app: electronApp }, link) => {
    electronApp.emit('open-url', { preventDefault() {} }, link);
  }, link);

test('a link reveals a closed Connection without connecting it, from a cold start and from the running app; a bad link says so', async () => {
  const { host, port } = await startMemoryServer();
  const userDataDir = freshUserData();
  try {
    const ids = await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      return {
        first: await createConnection(win, host, port, 'Link First'),
        second: await createConnection(win, host, port, 'Link Second'),
      };
    });

    await withAppOnUserData(
      userDataDir,
      async (app) => {
        const win = await app.firstWindow();
        const ws = new WorkspacePage(win);
        // Cold start: the link on the launch command line.
        await expect(ws.navigatorConnection(ids.first)).toHaveAttribute('aria-expanded', 'true', { timeout: 15_000 });
        // A Saved Connection has a dimmed root of its own; the landing also opens its server overview tab, checked once on screen, where a lazy connect would start.
        await expect.poll(() => activeTab(win)).toEqual({ kind: 'server', connectionId: ids.first });
        await expect(win.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab', { selected: true })).toBeVisible();
        expect(await statusOf(win, ids.first)).toBe('disconnected');

        // The running app, as Windows and Linux hand it over.
        await sendBySecondInstance(app, 'latelier://connection/not-an-id');
        await expect(win.getByText(NOWHERE)).toBeVisible();

        // The running app, as macOS hands it over.
        await sendByOpenUrl(app, `latelier://connection/${ids.second}`);
        await expect(ws.navigatorConnection(ids.second)).toHaveAttribute('aria-expanded', 'true');
        await expect.poll(() => activeTab(win)).toEqual({ kind: 'server', connectionId: ids.second });
        await expect(win.getByRole('tablist', { name: 'Open tabs' }).getByRole('tab', { selected: true })).toBeVisible();
        expect(await statusOf(win, ids.second)).toBe('disconnected');
        expect(await statusOf(win, ids.first)).toBe('disconnected');
      },
      { extraArgs: [`latelier://connection/${ids.first}`] },
    );
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
