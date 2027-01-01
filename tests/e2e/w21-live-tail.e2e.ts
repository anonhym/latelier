import { test, expect } from '@playwright/test';
import { MongoClient } from 'mongodb';
import { MongoMemoryReplSet } from 'mongodb-memory-server';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { uriToHostPort } from '../helpers/mongo';
import { retryPortInUse } from '../helpers/startMongoMemoryServer';
import { WorkspacePage } from './pages';
import { seedActiveConnection } from './helpers/uiSeed';
import { expectConsoleClean } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

test('Live shows another client change the collection, and opens the document', async () => {
  const replSet = await retryPortInUse(() => MongoMemoryReplSet.create({ replSet: { count: 1 } }));
  const { host, port } = uriToHostPort(replSet.servers[0]!.getUri());
  const client = await new MongoClient(`mongodb://${host}:${port}/?directConnection=true`).connect();
  const orders = client.db('shop').collection('orders');
  const { insertedId } = await orders.insertOne({ customer: 'Léa Martin', total: 128.5, status: 'packed', holdReason: 'stock' });
  try {
    await withApp(async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expectConsoleClean(win, async () => {
        await seedActiveConnection(win, { ...baseConnInput(host, port), name: 'Shop' });
        const ws = new WorkspacePage(win);
        await ws.openCollectionFromNavigator('shop', 'orders');
        const tab = win.getByRole('tab', { name: /^Live/ });
        await tab.click();
        const live = win.getByTestId('live-view');
        await live.getByRole('button', { name: 'Start' }).click();
        await expect(live.getByText(/^Listening since/)).toBeVisible();
        await expect(win.getByRole('tab', { name: 'Live on' })).toBeVisible();

        await orders.updateOne({ _id: insertedId }, { $set: { status: 'shipped' }, $unset: { holdReason: '' } });
        await orders.insertOne({ customer: 'Noah Roy', total: 42, status: 'paid' });
        const rows = live.getByRole('listitem');
        await expect(rows).toHaveCount(2);
        await expect(rows.nth(0)).toContainText('Insert');
        await expect(rows.nth(0)).toContainText('{ customer: "Noah Roy", total: 42, status: "paid" }');
        await expect(rows.nth(1)).toContainText('set status · removed holdReason');

        // The feed goes on filling behind another view.
        await win.getByRole('tab', { name: 'Aggregation' }).click();
        await orders.deleteOne({ customer: 'Noah Roy' });
        await tab.click();
        await expect(rows).toHaveCount(3);

        await rows.nth(2).getByRole('button', { expanded: false }).click();
        if (process.env.LIVE_SHOT) await win.screenshot({ path: process.env.LIVE_SHOT });
        await live.getByRole('button', { name: 'Stop' }).click();
        await expect(live.getByText('Not listening · 3 changes')).toBeVisible();

        await live.getByRole('button', { name: 'Open in Documents' }).click();
        await expect(win.getByTestId('query-bar-input')).toHaveValue(`{"_id":{"$oid":"${insertedId.toHexString()}"}}`);
        await expect(win.getByTestId('h-result').getByText(/shipped/).first()).toBeVisible();
      });
    });
  } finally {
    await client.close();
    await replSet.stop();
  }
});

test('Live explains a standalone server instead of showing its error', async () => {
  const { host, port } = await startMemoryServer();
  const client = await new MongoClient(`mongodb://${host}:${port}`).connect();
  await client.db('shop').collection('orders').insertOne({ a: 1 });
  await client.close();
  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await seedActiveConnection(win, { ...baseConnInput(host, port), name: 'Alone' });
    const ws = new WorkspacePage(win);
    await ws.openCollectionFromNavigator('shop', 'orders');
    await win.getByRole('tab', { name: /^Live/ }).click();
    await win.getByTestId('live-view').getByRole('button', { name: 'Start' }).click();
    await expect(win.getByText("This server can't send live changes")).toBeVisible();
    await expect(win.getByRole('button', { name: 'Check again' })).toBeVisible();
  });
});
