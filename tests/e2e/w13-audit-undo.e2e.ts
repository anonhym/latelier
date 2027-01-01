import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test, expect, type Page } from '@playwright/test';
import { MongoClient } from 'mongodb';
import {
  baseConnInput,
  startMemoryServer,
  stopAllMemoryServers,
  withApp,
} from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs, withOpenOrders } from './helpers/uiSeed';
import { expectConsoleClean, expectStatusDot } from './helpers/uiAsserts';

test.afterAll(stopAllMemoryServers);

/**
 * X13 test case 26 — delete a document from the result view, use the
 * success toast's Undo action, and confirm the row is back.
 */
test('audit undo: deleting a document offers Undo on the toast, and Undo restores the row', async () => {
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');

    await expectConsoleClean(win, async () => {
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(host, port), name: 'Undo Target' },
        {
          dbName: 'shop',
          collection: 'orders',
          docs: [{ _id: 1, sku: 'undo-me', status: 'pending' }],
        },
      );
      await expectStatusDot(win, 'Undo Target', 'connected');

      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');

      await ws.queryBarRunButton.click();
      await expect(win.getByText('undo-me')).toBeVisible({ timeout: 8000 });

      // Per-row Delete, then confirm.
      await win.getByRole('button', { name: /^More actions for document/ }).first().click();
      await win.getByRole('menuitem', { name: 'Delete' }).click();
      await expect(win.getByText(/^Delete document from /)).toBeVisible({ timeout: 4000 });
      await win.getByRole('button', { name: 'Delete', exact: true }).click();

      await expect(win.getByText('undo-me')).not.toBeVisible({ timeout: 8000 });

      // Success toast carries an Undo action (offerUndo, Workspace/useDocumentDialogs.ts).
      await expect(win.getByText('Document deleted')).toBeVisible({ timeout: 4000 });
      await win.getByRole('button', { name: 'Undo', exact: true }).click();

      // Undo re-runs the tab's source; the row comes back.
      await expect(win.getByText('undo-me')).toBeVisible({ timeout: 8000 });
    });
  });
});

/**
 * The audit log opens outside the Workspace, so its Revert reaches the open
 * tabs only through the re-run the Workspace registers.
 */
test('audit log: Revert of a deleted document puts its row back in the open tab', async () => {
  await withOpenOrders('Revert Target', [{ _id: 1, sku: 'revert-me' }], 'revert-me', async (win) => {
    await win.getByRole('button', { name: /^More actions for document/ }).first().click();
    await win.getByRole('menuitem', { name: 'Delete' }).click();
    await win.getByRole('button', { name: 'Delete', exact: true }).click();
    await expect(win.getByText('Document deleted')).toBeVisible({ timeout: 8000 });
    await expect(win.getByText('revert-me')).toHaveCount(0, { timeout: 8000 });

    await win.keyboard.press('ControlOrMeta+K');
    await win.locator('input[aria-label="Search commands"]').fill('audit log');
    await win.getByRole('option', { name: /Open audit log/ }).click();
    const log = win.getByRole('dialog', { name: 'Audit log' });
    await log.getByRole('button', { name: 'Revert' }).click();
    await expect(log.getByText('Undone')).toBeVisible({ timeout: 8000 });
    await log.getByRole('button', { name: 'Close', exact: true }).last().click();

    await expect(win.getByText('revert-me')).toBeVisible({ timeout: 8000 });
  });
});

async function revertNewestFromAuditLog(win: Page) {
  await win.keyboard.press('ControlOrMeta+K');
  await win.locator('input[aria-label="Search commands"]').fill('audit log');
  await win.getByRole('option', { name: /Open audit log/ }).click();
  const log = win.getByRole('dialog', { name: 'Audit log' });
  await log.getByRole('button', { name: 'Revert' }).first().click();
  await expect(log.getByText('Undone')).toBeVisible({ timeout: 8000 });
  await log.getByRole('button', { name: 'Close', exact: true }).last().click();
  await expect(log).not.toBeVisible();
}

/**
 * Nothing on the Workspace hears of an Import or a Revert by itself: the
 * header's counts and `Undo last change` have to be told (#1087, #1091).
 */
test('the header counts follow an Import and a Revert, and a reverted delete is no longer on offer to undo', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-import-')), 'one.jsonl');
  fs.writeFileSync(file, '{"_id":2,"sku":"imported"}\n');
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
    }, file);

    await expectConsoleClean(win, async () => {
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(host, port), name: 'Counts Target' },
        { dbName: 'shop', collection: 'orders', docs: [{ _id: 1, sku: 'first' }] },
      );
      await expectStatusDot(win, 'Counts Target', 'connected');
      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');
      const figures = win.getByTestId('collection-figures');
      await expect(figures).toContainText('1 document ·', { timeout: 8000 });

      await ws.resultOverflowMenuButton.click();
      await win.getByRole('menuitem', { name: 'Import…' }).click();
      const importer = win.getByRole('dialog', { name: /^Import into/ });
      await importer.getByRole('button', { name: 'Choose file…' }).click();
      await expect(importer.getByRole('status')).toContainText('Imported 1 document', { timeout: 8000 });
      await expect(figures).toContainText('2 documents', { timeout: 8000 });
      await importer.getByRole('button', { name: 'Close', exact: true }).last().click();

      await win.getByRole('button', { name: /^More actions for document/ }).first().click();
      await win.getByRole('menuitem', { name: 'Delete' }).click();
      await win.getByRole('button', { name: 'Delete', exact: true }).click();
      await expect(figures).toContainText('1 document ·', { timeout: 8000 });

      await revertNewestFromAuditLog(win);
      await expect(figures).toContainText('2 documents', { timeout: 8000 });
      await ws.resultOverflowMenuButton.click();
      await expect(win.getByRole('menuitem', { name: 'Import…' })).toBeVisible();
      await expect(win.getByRole('menuitem', { name: /^Undo:/ })).toHaveCount(0);
    });
  });
});

/** #1090: the navigator and the open tab go back to the name the Revert restored. */
test('audit log: Revert of a rename brings the old name back to the navigator and the open tab', async () => {
  await withOpenOrders('Rename Target', [{ _id: 1, sku: 'keep-me' }], 'keep-me', async (win, ws) => {
    await ws.collectionRow('shop', 'orders').click({ button: 'right' });
    await win.getByRole('menuitem', { name: 'Rename collection' }).click();
    const rename = win.getByRole('dialog', { name: /Rename "orders"/ });
    await rename.getByLabel('New name').fill('orders_new');
    await rename.getByRole('button', { name: 'Rename' }).click();
    await expect(ws.collectionRow('shop', 'orders_new')).toBeVisible({ timeout: 8000 });
    await expect(win.getByRole('tab', { name: /^orders_new/ })).toBeVisible();

    await revertNewestFromAuditLog(win);

    await expect(ws.collectionRow('shop', 'orders')).toBeVisible({ timeout: 8000 });
    await expect(ws.collectionRow('shop', 'orders_new')).toHaveCount(0);
    await expect(win.getByRole('tab', { name: /^orders_new/ })).toHaveCount(0);
    await expect(win.getByRole('tab', { name: /^orders/ })).toBeVisible();
    await expect(win.getByText('keep-me')).toBeVisible({ timeout: 8000 });
  });
});

/** #1092: one document of a bulk delete is refused on the way back; the others are restored and must show. */
test('audit log: a Revert that restores only some documents re-runs the open tab', async () => {
  const { host, port } = await startMemoryServer();
  const client = await MongoClient.connect(`mongodb://${host}:${port}/`);
  try {
    await withApp(async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await expectConsoleClean(win, async () => {
        await seedActiveConnectionWithDocs(
          win,
          { ...baseConnInput(host, port), name: 'Partial Target' },
          { dbName: 'shop', collection: 'orders', docs: [{ _id: 1, sku: 'comes-back', v: 1 }, { _id: 2, sku: 'refused', v: 0 }] },
        );
        await expectStatusDot(win, 'Partial Target', 'connected');
        const ws = new WorkspacePage(win);
        await ws.openCollectionFromNavigator('shop', 'orders');
        await expect(win.getByText('comes-back')).toBeVisible({ timeout: 8000 });

        await win.getByRole('button', { name: 'More actions', exact: true }).click();
        await win.getByRole('menuitem', { name: 'Delete matching…' }).click();
        const confirm = win.getByRole('dialog', { name: /matching document/ });
        await confirm.getByPlaceholder('orders').fill('orders');
        await confirm.getByRole('button', { name: 'Delete', exact: true }).click();
        await expect(win.getByText('comes-back')).toHaveCount(0, { timeout: 8000 });

        await client.db('shop').command({ collMod: 'orders', validator: { v: { $ne: 0 } }, validationLevel: 'strict' });

        await win.keyboard.press('ControlOrMeta+K');
        await win.locator('input[aria-label="Search commands"]').fill('audit log');
        await win.getByRole('option', { name: /Open audit log/ }).click();
        const log = win.getByRole('dialog', { name: 'Audit log' });
        await log.getByRole('button', { name: 'Revert' }).first().click();
        await expect(log.getByRole('alert')).toContainText(/validation/i, { timeout: 8000 });
        await log.getByRole('button', { name: 'Close', exact: true }).last().click();

        await expect(win.getByText('comes-back')).toBeVisible({ timeout: 8000 });
        await expect(win.getByText('refused')).toHaveCount(0);
        await expect(win.getByTestId('collection-figures')).toContainText('1 document ·');
      });
    });
  } finally {
    await client.close();
  }
});

/** #1170: the navigator's own Import dialog has no tab in hand, so it asks for the re-run by collection. */
test('an Import from the navigator puts the new rows in the open tab', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'atelier-import-')), 'one.jsonl');
  fs.writeFileSync(file, '{"_id":2,"sku":"from-navigator"}\n');
  const { host, port } = await startMemoryServer();

  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await app.evaluate(({ dialog }, picked) => {
      dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [picked] })) as typeof dialog.showOpenDialog;
    }, file);

    await expectConsoleClean(win, async () => {
      await seedActiveConnectionWithDocs(
        win,
        { ...baseConnInput(host, port), name: 'Navigator Import' },
        { dbName: 'shop', collection: 'orders', docs: [{ _id: 1, sku: 'first' }] },
      );
      await expectStatusDot(win, 'Navigator Import', 'connected');
      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');
      await expect(win.getByText('"first"')).toBeVisible({ timeout: 8000 });

      await ws.collectionRow('shop', 'orders').click({ button: 'right' });
      await win.getByRole('menuitem', { name: /^Import/ }).click();
      const importer = win.getByRole('dialog', { name: /^Import into/ });
      await importer.getByRole('button', { name: 'Choose file…' }).click();
      await expect(importer.getByRole('status')).toContainText('Imported 1 document', { timeout: 8000 });
      await importer.getByRole('button', { name: 'Close', exact: true }).last().click();

      await expect(win.getByText('from-navigator')).toBeVisible({ timeout: 8000 });
    });
  });
});
