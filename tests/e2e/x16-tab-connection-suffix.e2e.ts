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
 * The strip has no Connection header: a collection open on two Connections
 * names the Connection after its label, and drops it once one of them closes.
 */
test('a collection open on two Connections names each Connection, until one tab closes', async () => {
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
      const a = await api.conn.create({ ...(input as object), name: 'Suffix Alpha' });
      const b = await api.conn.create({ ...(input as object), name: 'Suffix Beta' });
      await api.tabs.openCollection({ connectionId: a.id, dbName: 'db', collection: 'accounts' });
      await api.tabs.openCollection({ connectionId: b.id, dbName: 'db', collection: 'accounts' });
    }, baseConnInput(host, port));
    await win.reload();
    await win.waitForLoadState('domcontentloaded');

    const strip = win.getByRole('tablist', { name: 'Open tabs' });
    await expect(strip.getByRole('tab')).toHaveCount(2, { timeout: 10_000 });
    await expect(strip.getByRole('tab', { name: /Suffix Alpha/ })).toContainText('accounts · Suffix Alpha');
    await expect(strip.getByRole('tab', { name: /Suffix Beta/ })).toContainText('accounts · Suffix Beta');
    await expect(strip.getByRole('button', { name: 'Suffix Alpha' })).toHaveCount(0);

    await strip.getByRole('tab', { name: /Suffix Alpha/ }).getByRole('button', { name: /^Close/ }).click();

    await expect(strip.getByRole('tab')).toHaveCount(1);
    await expect(strip.getByTestId('tab-conn-suffix')).toHaveCount(0);
  });
});
