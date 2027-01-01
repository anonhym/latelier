import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { expectConsoleClean } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

/** W01 §14.7.1: a first run against a server with nothing on it ends with documents on screen. */
test('first run on an empty server: add the sample data, open orders', async () => {
  const { host, port } = await startMemoryServer();
  const uri = `mongodb://${host}:${port}/?directConnection=true`;

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      const ws = new WorkspacePage(win);
      await ws.switcher.welcomeField.fill(uri);
      await ws.switcher.welcomeField.press('Enter');

      await win.getByRole('button', { name: 'Add sample data…' }).click({ timeout: 15_000 });
      const dialog = win.getByRole('dialog', { name: /^Add sample data to / });
      await expect(dialog).toContainText(`${host}:${port}`);
      await dialog.getByRole('button', { name: 'Add sample data', exact: true }).click();

      const orders = win.getByRole('list', { name: 'Collections' }).getByRole('button', { name: /latelier_sample\.orders/ });
      await expect(orders).toBeVisible({ timeout: 10_000 });
      await expect(dialog).toBeHidden();
      await orders.click();
      await expect(ws.tabByName('orders')).toBeVisible({ timeout: 5000 });
    });
  });

  const client = await MongoClient.connect(uri);
  try {
    const db = client.db('latelier_sample');
    expect(await db.collection('orders').countDocuments()).toBe(500);
    expect(await db.collection('customers').countDocuments()).toBe(50);
    expect(await db.collection('products').countDocuments()).toBe(30);
  } finally {
    await client.close();
  }
});
