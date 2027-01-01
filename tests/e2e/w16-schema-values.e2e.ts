import { test, expect } from '@playwright/test';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';
import { expectConsoleClean, expectStatusDot } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

/** W16 §17: open a schema field, filter by one of its values, see the matches. */
test('open a schema field -> filter by a value -> the matching documents', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      const statuses = ['paid', 'paid', 'paid', 'pending', 'pending', 'shipped', 'refunded', 'cancelled', 'draft'];
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(host, port), name: 'Schema Values' },
        {
          dbName: 'shop',
          collection: 'orders',
          docs: statuses.map((status, i) => ({ sku: `sku-${i}`, status, password: `hunter${i}` })),
        },
      );
      await expectStatusDot(win, 'Schema Values', 'connected');

      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');
      await expect(win.getByText('sku-8')).toBeVisible({ timeout: 8000 });
      await win.getByRole('tab', { name: /Schema & indexes/ }).click();

      const schema = win.getByRole('region', { name: 'Schema', exact: true });
      await schema.getByRole('button', { name: 'Values of status' }).click();
      await expect(schema.getByText('Most common, share of sampled values')).toBeVisible();
      await expect(schema.getByText('1 more value')).toBeVisible();
      await schema.getByRole('button', { name: 'Values of password' }).click();
      await expect(schema.getByText('Values are hidden because this field is named like a secret.')).toBeVisible();
      await expect(schema.getByText(/hunter/)).toHaveCount(0);

      if (process.env.SCHEMA_VALUES_SHOT) {
        await schema.getByRole('button', { name: 'Values of sku' }).click();
        await schema.evaluate((el) => el.scrollIntoView({ block: 'start' }));
        await win.screenshot({ path: process.env.SCHEMA_VALUES_SHOT });
      }

      await schema.getByRole('button', { name: 'Filter by status = "pending"' }).click();
      await expect(win.getByRole('tab', { name: /Documents/ })).toHaveAttribute('aria-selected', 'true');
      // The same prompt Filter by this field raises while the filter drawer is open.
      const confirm = win.getByRole('dialog', { name: 'Add to filter?' });
      await confirm.getByRole('button', { name: 'Add' }).click();
      await expect(confirm).toHaveCount(0);
      await ws.queryBarRunButton.click();
      await expect(win.getByTestId('result-count-slot')).toContainText('2 documents', { timeout: 8000 });
      await expect(win.getByText('sku-3')).toBeVisible();
      await expect(win.getByText('sku-0')).toHaveCount(0);
    });
  });
});
