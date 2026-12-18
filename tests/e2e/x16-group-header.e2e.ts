import { test, expect } from '@playwright/test';
import {
  baseConnInput,
  startMemoryServer,
  stopAllMemoryServers,
  withApp,
} from '../helpers/e2eApp';
import { WorkspacePage } from './pages';

test.afterAll(stopAllMemoryServers);

/**
 * X16 §13.1 / §13.7 — every group of tabs has its Connection header, with one
 * Connection or two: closing one Connection's last tab removes that group's
 * header and leaves the other's.
 */
test('the Connection header stays for the one Connection left with tabs', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    const ws = new WorkspacePage(win);
    await ws.switcher.waitWelcome();
    await win.keyboard.press('Escape');

    await win.evaluate(async (input) => {
      const api = (window as unknown as {
        atelier: {
          conn: { create: (i: unknown) => Promise<{ id: string }> };
          tabs: {
            openCollection: (i: {
              connectionId: string;
              dbName: string;
              collection: string;
            }) => Promise<{ id: string }>;
          };
        };
      }).atelier;
      const a = await api.conn.create({ ...(input as object), name: 'Chip Alpha' });
      const b = await api.conn.create({ ...(input as object), name: 'Chip Beta' });
      await api.tabs.openCollection({ connectionId: a.id, dbName: 'db', collection: 'coll-a' });
      await api.tabs.openCollection({ connectionId: b.id, dbName: 'db', collection: 'coll-b' });
    }, baseConnInput(host, port));
    await win.reload();
    await win.waitForLoadState('domcontentloaded');

    const strip = win.getByRole('tablist', { name: 'Open tabs' });
    const header = (name: string) => ws.connectionHeader(name);
    await expect(win.getByRole('tab', { name: /coll-b/ })).toBeVisible({ timeout: 10_000 });
    await expect(strip.getByRole('tab')).toHaveCount(2);
    await expect(header('Chip Alpha')).toBeVisible();
    await expect(header('Chip Beta')).toBeVisible();

    await ws.closeTab('coll-a');

    await expect(strip.getByRole('tab')).toHaveCount(1);
    await expect(header('Chip Beta')).toBeVisible();
    await expect(header('Chip Alpha')).toHaveCount(0);
  });
});
