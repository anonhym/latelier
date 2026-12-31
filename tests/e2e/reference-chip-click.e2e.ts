import { test, expect } from '@playwright/test';
import { ObjectId } from 'bson';
import { MongoClient } from 'mongodb';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnection } from './helpers/uiSeed';

test.afterAll(stopAllMemoryServers);

/**
 * An ObjectId fills its column, so its chip sits at the right end of the cell,
 * where the edit and expand buttons appear on hover (#1125). And the drawer
 * finds the same document after a trip to another tab (#1123).
 */
test('the reference chip of an ObjectId opens its document by mouse, and keeps it across a tab switch', async () => {
  const { host, port } = await startMemoryServer();
  const client = await new MongoClient(`mongodb://${host}:${port}`).connect();
  const person = new ObjectId();
  await client.db('shop').collection('people').insertOne({ _id: person, name: 'Ann' });
  await client.db('shop').collection('orders').insertOne({ person, count: 12_345_678_901_234 });
  await client.close();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    const { id } = await seedActiveConnection(win, { ...baseConnInput(host, port), name: 'Chip Target' });
    await win.evaluate(async (connectionId) => {
      const { refs } = (window as unknown as { atelier: { refs: { create: (i: unknown) => Promise<unknown> } } }).atelier;
      await refs.create({
        owner: { connectionId },
        sourceDb: 'shop',
        sourceCollection: 'orders',
        sourceField: 'person',
        targetDb: 'shop',
        targetCollection: 'people',
      });
    }, id);

    const ws = new WorkspacePage(win);
    await ws.openCollectionFromNavigator('shop', 'people');
    await ws.collectionRow('shop', 'orders').dblclick();
    await ws.viewTableButton.click();

    const chip = win.getByRole('button', { name: 'Open reference to people' });
    await chip.click();
    const drawer = win.getByRole('complementary', { name: 'Reference drawer' });
    await expect(drawer).toContainText('Ann');

    // The other hover buttons stay reachable beside the chip.
    const cell = win.locator('[data-cell-key="0:person"]');
    await cell.hover();
    const [chipBox, editBox] = [await chip.boundingBox(), await cell.getByRole('button', { name: 'Edit cell value' }).boundingBox()];
    expect(chipBox!.x + chipBox!.width).toBeLessThanOrEqual(editBox!.x);

    await win.keyboard.press('ControlOrMeta+1');
    await expect(drawer).toHaveCount(0);
    await win.keyboard.press('ControlOrMeta+2');
    await expect(drawer).toContainText('Ann');
  });
});
