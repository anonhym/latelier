import { test, expect } from '@playwright/test';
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
