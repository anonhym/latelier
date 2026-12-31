import { test, expect } from '@playwright/test';
import type { Page } from 'playwright';
import { stopAllMemoryServers } from '../helpers/e2eApp';
import { withOpenOrders } from './helpers/uiSeed';

test.afterAll(stopAllMemoryServers);

const SORT_REASON = "MongoDB can't sort by this field: it reads the dot in the name as nesting.";

/** The menu takes focus just after it shows; Escape before that goes to the page. */
async function closeMenu(win: Page): Promise<void> {
  await expect(win.locator('[role=menu]:focus, [role=menu] :focus')).toHaveCount(1);
  await win.keyboard.press('Escape');
  await expect(win.getByRole('menu')).toHaveCount(0);
}

/**
 * #1055 — a sort key and an index key read every dot as nesting, so for a field
 * literally named "a.b" these actions would act on the nested a → b. They are
 * refused, and say why.
 */
test('a field named "a.b" cannot be sorted by or hidden from its header, its menu or a drag', async () => {
  const docs = [{ tag: 'doc-both', 'a.b': 3, a: { b: 1 } }, { tag: 'doc-literal', 'a.b': 1 }];
  await withOpenOrders('Dotted Sort', docs, 'doc-literal', async (win, ws) => {
    await win.setViewportSize({ width: 2200, height: 900 });
    await ws.viewTableButton.click();
    const header = win.getByTestId('table-header-a.b');
    await expect(header).toHaveAttribute('title', SORT_REASON);
    await header.getByText('a.b').click();
    await expect(ws.optionPill('sort')).toHaveText('Sort');

    await header.click({ button: 'right' });
    for (const name of ['Sort ascending', 'Sort descending']) {
      await expect(win.getByRole('menuitem', { name })).toBeDisabled();
    }
    // An exclusion would drop the nested a → b and keep this column (#1060).
    await expect(win.getByRole('menuitem', { name: 'Hide column' })).toBeDisabled();
    await closeMenu(win);

    await win.getByTitle(/Drag to add "a\.b \$eq/).first().dragTo(win.getByTestId('query-bar-sort-drop'));
    await expect(win.getByText(`Sort not changed. ${SORT_REASON}`)).toBeVisible();
    await expect(ws.optionPill('sort')).toHaveText('Sort');
  });
});

test('the schema offers no index on a field named "a.b", and still does on a plain one', async () => {
  await withOpenOrders('Dotted Index', [{ tag: 'doc-literal', 'a.b': 1 }], 'doc-literal', async (win, ws) => {
    await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
    await win.getByRole('button', { name: 'Actions for a.b' }).click();
    await expect(win.getByRole('menuitem', { name: 'Create index on this field' })).toBeDisabled();
    await closeMenu(win);
    await win.getByRole('button', { name: 'Actions for tag' }).click();
    await expect(win.getByRole('menuitem', { name: 'Create index on this field' })).toBeEnabled();
  });
});
