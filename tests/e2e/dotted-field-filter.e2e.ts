import { test, expect } from '@playwright/test';
import type { Locator, Page } from 'playwright';
import { stopAllMemoryServers } from '../helpers/e2eApp';
import type { WorkspacePage } from './pages';
import { withOpenOrders } from './helpers/uiSeed';

test.afterAll(stopAllMemoryServers);

const WHEN = { $date: '2026-01-31T00:00:00.000Z' };
const DOCS = [
  { tag: 'doc-both', 'a.b': WHEN, a: { b: 2 } },
  { tag: 'doc-literal', 'a.b': WHEN },
  { tag: 'doc-nested', a: { b: WHEN } },
];

/**
 * #111 — a query path reads every dot as nesting, so a filter written as
 * `{ "a.b": … }` finds the nested a → b and never the field literally named
 * "a.b". Each way of filtering from a result has to find the field it was used
 * on. A date, so the value also crosses the real EJSON path.
 */
async function runAndExpectLiteralDocs(win: Page, ws: WorkspacePage): Promise<void> {
  await expect(ws.queryBarTextarea).toHaveValue(/"\$getField":"a\.b"/);
  await ws.queryBarRunButton.click();
  await expect(win.getByText('doc-nested')).toHaveCount(0, { timeout: 8000 });
  // An expanded tree row shows the tag twice, in its summary and in its field.
  await expect(win.getByText('doc-both').first()).toBeVisible();
  await expect(win.getByText('doc-literal').first()).toBeVisible();
}

async function addToFilterFromMenu(
  win: Page,
  target: Locator = win.getByTitle(/Drag to add "a\.b \$eq/).first(),
): Promise<void> {
  await target.click({ button: 'right' });
  await win.getByRole('menuitem', { name: 'Add to filter' }).click();
  await win.getByRole('dialog').getByRole('button', { name: 'Add', exact: true }).click();
  await expect(win.getByRole('dialog')).toHaveCount(0);
}

test('Add to filter on a field named "a.b" finds that field, from the tree', async () => {
  await withOpenOrders('Dotted Tree', DOCS, 'doc-nested', async (win, ws) => {
    await win.getByRole('button', { name: /^Expand document/ }).first().click();
    await addToFilterFromMenu(win);
    await runAndExpectLiteralDocs(win, ws);
  });
});

test('Add to filter on a field named "a.b" finds that field, from a table cell', async () => {
  await withOpenOrders('Dotted Table', DOCS, 'doc-nested', async (win, ws) => {
    await ws.viewTableButton.click();
    await addToFilterFromMenu(win);
    await runAndExpectLiteralDocs(win, ws);
  });
});

test('Add to filter on a field named "a.b" finds that field, from its column header', async () => {
  await withOpenOrders('Dotted Header', DOCS, 'doc-nested', async (win, ws) => {
    await ws.viewTableButton.click();
    await addToFilterFromMenu(win, win.getByTestId('table-header-a.b'));
    await runAndExpectLiteralDocs(win, ws);
  });
});

test('dragging a field named "a.b" into the builder finds that field', async () => {
  await withOpenOrders('Dotted Drag', DOCS, 'doc-nested', async (win, ws) => {
    await win.getByRole('button', { name: /^Expand document/ }).first().click();
    await ws.openBuilder();
    await win.getByTitle(/Drag to add "a\.b \$eq/).first().dragTo(win.getByLabel('Drop a field here to add a condition'));
    await runAndExpectLiteralDocs(win, ws);
  });
});

test('Filter by this field in the schema finds a field named "a.b"', async () => {
  // No nested a → b here, so the row stands for the literal field alone.
  const docs = [{ tag: 'doc-literal', 'a.b': 1 }, { tag: 'doc-without' }];
  await withOpenOrders('Dotted Schema', docs, 'doc-without', async (win, ws) => {
    await ws.tablist.getByRole('tab', { name: /Schema & indexes/ }).click();
    await win.getByRole('button', { name: 'Actions for a.b' }).click();
    await win.getByRole('menuitem', { name: 'Filter by this field' }).click();
    const add = win.getByRole('dialog').getByRole('button', { name: 'Add', exact: true });
    await add.click();
    await expect(ws.queryBarTextarea).toHaveValue(/"\$getField":"a\.b"/);
    await ws.queryBarRunButton.click();
    await expect(win.getByText('doc-without')).toHaveCount(0, { timeout: 8000 });
    await expect(win.getByText('doc-literal')).toBeVisible();
  });
});
