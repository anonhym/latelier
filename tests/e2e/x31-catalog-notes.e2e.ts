import { test, expect } from '@playwright/test';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';
import { expectConsoleClean } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

const DOCS_ORDERS = [{ _id: 'o1', amount: 10, status: 'paid' }];
const COLLECTION_NOTE = 'One row per order.';
const NOTE_TEXT = 'Gross amount in cents, before tax.';

/**
 * X31 — two Connections to two servers that hold the same `shop.orders` join a
 * Family. The user notes `orders.amount` on one member; the Note shows in
 * Structure on the other, then in that member's table header tooltip. The
 * Collection Note is checked on the navigator row's tooltip.
 */
test('a Note written on one member of a Family shows in Structure on a second member', async () => {
  const serverA = await startMemoryServer();
  const serverB = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(serverA.host, serverA.port), name: 'Client A' },
        { dbName: 'shop', collection: 'orders', docs: DOCS_ORDERS },
      );
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(serverB.host, serverB.port), name: 'Client B' },
        { dbName: 'shop', collection: 'orders', docs: DOCS_ORDERS },
      );
      const ws = new WorkspacePage(win);
      const switcher = ws.switcher;

      // --- both Connections join a new Family ---------------------------------
      await switcher.openExpandedTable();
      const table = switcher.expandedTableDialog;
      await table.getByRole('checkbox', { name: 'Check all shown connections' }).check();
      await table.getByRole('button', { name: 'Add to family…' }).click();
      const add = win.getByRole('dialog', { name: /Add 2 connections to a family/ });
      await add.getByRole('combobox', { name: 'Family' }).selectOption({ label: 'New family…' });
      await add.getByLabel('New family name').fill('Acme');
      await add.getByRole('button', { name: 'Create family' }).click();
      await expect(add).toBeHidden();
      await win.keyboard.press('Escape');
      await expect(table).toBeHidden();

      // --- the user notes orders.amount in Structure on A ---------------------
      await ws.openCollectionFromNavigator('shop', 'orders');
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await win.getByRole('button', { name: 'Add note: amount' }).click();
      await win.getByRole('textbox', { name: 'Note on amount' }).fill(NOTE_TEXT);
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(win.getByText(NOTE_TEXT)).toBeVisible({ timeout: 5000 });

      // --- B shows the same Note, written by nobody on B ----------------------
      // Both roots list a `shop`; collapse A's so the navigator's row names address B's.
      await win.getByRole('treeitem', { name: /^Client A\./ }).click();
      await win.getByRole('treeitem', { name: /^Client B\./ }).click();
      await ws.openCollectionFromNavigator('shop', 'orders');
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await expect(win.getByText(NOTE_TEXT)).toBeVisible({ timeout: 10_000 });

      // --- the same Note is B's table header tooltip --------------------------
      await ws.tablist.getByRole('tab', { name: /Documents/ }).click();
      await ws.viewTableButton.click();
      await expect(ws.tableHeader('amount')).toHaveAttribute('title', new RegExp(`Note: ${NOTE_TEXT}`), { timeout: 10_000 });

      // --- a Collection Note is the navigator row's tooltip -------------------
      await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
      await win.getByRole('button', { name: 'Add a note: shop.orders' }).click();
      await win.getByRole('textbox', { name: 'Note on shop.orders' }).fill(COLLECTION_NOTE);
      await win.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(ws.collectionRow('shop', 'orders')).toHaveAttribute('title', COLLECTION_NOTE, { timeout: 10_000 });
    });
  });
});
