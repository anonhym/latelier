import { test, expect } from '@playwright/test';
import { Long, MongoClient } from 'mongodb';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnection } from './helpers/uiSeed';
import { expectConsoleClean } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

/**
 * MongoDB stores dates JavaScript cannot hold. One of them used to take the
 * whole app down, and the restored tab did it again after a reload (#1098).
 */
test('a date outside the JavaScript range shows as such in every view and opens in the editor', async () => {
  const { host, port } = await startMemoryServer();
  const client = await new MongoClient(`mongodb://${host}:${port}`).connect();
  const src = client.db('shop').collection('src');
  await src.insertOne({ name: 'far' });
  // The driver cannot write such a Date, the server can.
  await src
    .aggregate([{ $addFields: { at: { $toDate: Long.fromString('9000000000000000') } } }, { $out: 'orders' }])
    .toArray();
  await client.close();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await expectConsoleClean(win, async () => {
      await seedActiveConnection(win, { ...baseConnInput(host, port), name: 'Far Dates' });
      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');
      const results = win.getByTestId('h-result');
      await ws.viewTreeButton.click();
      await results.getByRole('button', { name: /^Expand document/ }).click();
      await expect(results.getByText('Date out of range').first()).toBeVisible();
      await ws.viewJsonButton.click();
      await expect(results.getByText(/ISODate\("out of range"\)|\$numberLong/).first()).toBeVisible();
      await ws.viewTableButton.click();
      await expect(results.getByText('Date out of range').first()).toBeVisible();

      // The copy holds the stored number.
      await win.locator('#table-row-0').click({ button: 'right' });
      await win.getByRole('menuitem', { name: 'Copy document' }).click();
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toContain('"$numberLong": "9000000000000000"');

      await win.locator('#table-row-0').hover();
      await results.getByRole('button', { name: /^Edit document/ }).click();
      await expect(win.getByRole('dialog').getByText('"NaN"', { exact: false })).toBeVisible();
    });
  });
});
