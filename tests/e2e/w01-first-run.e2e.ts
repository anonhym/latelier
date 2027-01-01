import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import fs from 'node:fs';
import { freshUserData, startMemoryServer, stopAllMemoryServers, withApp, withAppOnUserData } from '../helpers/e2eApp';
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

/** X06 §9: the whole list, ticked by doing each step, and gone for good after the fifth. */
test('first steps: a new profile does all five, and a relaunch shows none of it', async () => {
  const { host, port } = await startMemoryServer();
  const uri = `mongodb://${host}:${port}/?directConnection=true`;
  const userData = freshUserData();

  try {
    await withAppOnUserData(userData, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      const ws = new WorkspacePage(win);
      await ws.switcher.welcomeField.fill(uri);
      await ws.switcher.welcomeField.press('Enter');
      const steps = win.getByRole('region', { name: 'First steps' });
      const done = (n: number) => expect(steps).toContainText(`${n} of 5`, { timeout: 10_000 });
      await done(0);

      await win.getByRole('button', { name: 'Add sample data…' }).click({ timeout: 15_000 });
      await win.getByRole('dialog').getByRole('button', { name: 'Add sample data', exact: true }).click();
      await expect(win.getByRole('dialog')).toHaveCount(0);
      await win.evaluate(async () => {
        const { conn, refs } = (
          window as unknown as {
            atelier: { conn: { list: () => Promise<{ id: string }[]> }; refs: { create: (i: unknown) => Promise<unknown> } };
          }
        ).atelier;
        await refs.create({
          owner: { connectionId: (await conn.list())[0]!.id },
          sourceDb: 'latelier_sample',
          sourceCollection: 'orders',
          sourceField: 'customerId',
          targetDb: 'latelier_sample',
          targetCollection: 'customers',
        });
      });

      // A step that needs a collection leads to the navigator while none is open.
      await steps.getByRole('button', { name: 'Follow a reference' }).click();
      await expect(win.getByRole('tree', { name: 'Databases and collections' })).toBeFocused();

      await win
        .getByRole('list', { name: 'Collections' })
        .getByRole('button', { name: /latelier_sample\.orders/ })
        .click();
      await done(1);

      // The tab ran by itself; only a Run of the user's own counts.
      await expect(win.getByTestId('query-run-btn')).toBeEnabled();
      await done(1);
      await steps.getByRole('button', { name: /^Run a query/ }).click();
      const hint = win.getByRole('dialog', { name: 'Press Run to see your results' });
      await expect(hint).toBeVisible();
      await win.getByTestId('query-run-btn').click();
      await done(2);
      await expect(hint).toBeHidden();

      await ws.viewTableButton.click();
      await win.getByRole('button', { name: 'Open reference to customers' }).first().click();
      await done(3);

      await steps.getByRole('button', { name: 'Preview a pipeline stage' }).click();
      await win.getByRole('button', { name: 'Open Aggregation' }).click();
      await win.getByRole('button', { name: '$match', exact: true }).click();
      await win.getByRole('button', { name: 'Run to here' }).click();
      await done(4);

      await steps.getByRole('button', { name: /^Find any action/ }).click();
      await expect(steps).toContainText('You have tried them all.');
      await done(5);
    });

    await withAppOnUserData(userData, async (app) => {
      const win = await app.firstWindow();
      await expect(win.getByRole('tree', { name: 'Databases and collections' })).toBeVisible({ timeout: 15_000 });
      await expect(win.getByRole('region', { name: 'First steps' })).toHaveCount(0);
    });
  } finally {
    fs.rmSync(userData, { recursive: true, force: true });
  }
});
