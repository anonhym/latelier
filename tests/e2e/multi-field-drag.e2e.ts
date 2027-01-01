import { test, expect, type Page } from '@playwright/test';
import { stopAllMemoryServers } from '../helpers/e2eApp';
import { withOpenOrders } from './helpers/uiSeed';

test.afterAll(stopAllMemoryServers);

/** Scoped to the document's own tree: the navigator's rows are treeitems too. */
const selectedFields = (win: Page) =>
  win.locator('[data-expanded-doc-section="true"] [role="treeitem"][aria-selected="true"]');

/**
 * #158, W06 §8.18 — real modifier clicks and one real drag. jsdom carries no
 * real `dataTransfer` between a drag's start and its drop, so only this shows
 * that what the field tree puts in is what the Query Builder takes out.
 */
test('fields selected together and dragged once make one OR group', async () => {
  await withOpenOrders('Multi Field Drag', [{ sku: 'apple-001', status: 'paid', qty: 3, city: 'Paris' }], 'apple-001', async (win, ws) => {
    await win.setViewportSize({ width: 1600, height: 1000 });
    await ws.viewTreeButton.click();
    await win.getByRole('button', { name: 'Expand document' }).click();
    await ws.openBuilder();
    const field = (name: string) => win.locator(`[role="treeitem"][id$="::${name}"]`);

    await field('sku').click({ modifiers: ['ControlOrMeta'] });
    await field('qty').click({ modifiers: ['ControlOrMeta'] });
    await field('city').click({ modifiers: ['Shift'] });
    await expect(selectedFields(win)).toHaveCount(3);
    await expect(field('status')).toHaveAttribute('aria-selected', 'false');

    await field('qty').dragTo(win.getByLabel('Drop a field here to add a condition'));
    const any = '{"$or":[{"sku":{"$eq":"apple-001"}},{"qty":{"$eq":3}},{"city":{"$eq":"Paris"}}]}';
    await expect(ws.queryBarTextarea).toHaveValue(any);
    await expect(win.locator('[data-group-path="0"] [data-row-path="0.2"]')).toBeVisible();

    // One unselected field still drags alone, and joins the OR group it lands on.
    await field('status').dragTo(win.locator('[data-group-path="0"]').getByText('Drop a field here', { exact: true }));
    await expect(ws.queryBarTextarea).toHaveValue(any.replace(']}', ',{"status":{"$eq":"paid"}}]}'));
  });
});

test('the keyboard selects fields and adds the same OR group', async () => {
  await withOpenOrders('Multi Field Keys', [{ sku: 'apple-001', status: 'paid', qty: 3 }], 'apple-001', async (win, ws) => {
    await ws.viewTreeButton.click();
    await win.getByRole('button', { name: 'Expand document' }).click();
    const tree = win.locator('[data-expanded-doc-section="true"]');
    await tree.focus();
    await win.keyboard.press('ArrowDown');
    await win.keyboard.press('Shift+ArrowDown');
    await win.keyboard.press('Shift+F10');
    await win.getByRole('menuitem', { name: 'Add 2 fields to filter as OR group' }).click();
    await win.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(ws.queryBarTextarea).toHaveValue('{"$or":[{"sku":{"$eq":"apple-001"}},{"status":{"$eq":"paid"}}]}');
  });
});

// A held key sends moves faster than the list may settle, which once crashed
// the workspace for the plain arrows (see `useRovingFocus`'s `navigate`).
test('holding Shift+Down through a long document selects every field', async () => {
  const doc = Object.fromEntries(Array.from({ length: 150 }, (_, i) => [`f${i}`, i]));
  await withOpenOrders('Multi Field Hold', [{ ...doc, sku: 'apple-001' }], 'f0', async (win, ws) => {
    await ws.viewTreeButton.click();
    await win.getByRole('button', { name: 'Expand document' }).click();
    const tree = win.locator('[data-expanded-doc-section="true"]');
    await tree.focus();
    // From inside the page: a press sent over the driver is slower than a held key.
    await win.evaluate(async () => {
      const el = document.activeElement!;
      for (let i = 0; i < 200; i++) {
        await new Promise((r) => setTimeout(r, 0));
        el.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true }));
      }
    });
    // _id, the 150 numbered fields and sku.
    await expect(selectedFields(win)).toHaveCount(152);
    await expect(tree).toHaveAttribute('aria-activedescendant', /::sku$/);
  });
});
