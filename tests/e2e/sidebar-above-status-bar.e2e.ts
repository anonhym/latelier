import { test, expect, type Page } from '@playwright/test';
import { baseConnInput, startMemoryServer, stopAllMemoryServers, withApp } from '../helpers/e2eApp';

test.afterAll(stopAllMemoryServers);

/**
 * The window's chrome geometry (W01 §16.7). The navigator runs the window's
 * full height, title-bar row included; the tab strip header and the status bar
 * take only the main column, starting where the navigator ends. Nothing in the
 * navigator runs past its bottom, and nothing in the main column runs over the
 * status bar. jsdom has no layout, so only a real window shows it.
 *
 * A box that scrolls or clips its overflow is checked, but not what it holds:
 * that content is meant to run longer than the box.
 */
async function boxesPast(win: Page, rootSelector: string, limit: number): Promise<string[]> {
  return win.evaluate(
    ({ selector, limit: max }) => {
      const over: string[] = [];
      const name = (el: Element): string => {
        const id = el.getAttribute('data-testid') ?? el.getAttribute('aria-label') ?? el.getAttribute('role');
        return `${el.tagName.toLowerCase()}${id ? `[${id}]` : ''}${el.className && typeof el.className === 'string' ? `.${el.className.split(' ')[0]}` : ''}`;
      };
      const walk = (el: Element, path: string): void => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.position === 'fixed') return;
        const box = el.getBoundingClientRect();
        const here = `${path} > ${name(el)}`;
        if (box.height > 0 && box.bottom > max + 0.5) over.push(`${here} ends at ${Math.round(box.bottom)}, limit ${Math.round(max)}`);
        if (/auto|scroll|hidden|clip/.test(style.overflowY)) return;
        for (const child of el.children) walk(child, here);
      };
      for (const root of document.querySelectorAll(selector)) {
        for (const child of root.children) walk(child, name(root));
      }
      return over;
    },
    { selector: rootSelector, limit },
  );
}

const box = async (win: Page, selector: string) => {
  const b = await win.locator(selector).first().boundingBox();
  if (!b) throw new Error(`${selector} has no box`);
  return b;
};

async function checkExpanded(win: Page): Promise<void> {
  const height = await win.evaluate(() => window.innerHeight);
  const nav = await box(win, '.mantine-AppShell-navbar');
  const header = await box(win, '.mantine-AppShell-header');
  const status = await box(win, '[data-testid="status-bar"]');

  // The navigator spans the window, from the very top.
  expect(nav.y).toBe(0);
  expect(Math.round(nav.height)).toBe(height);
  // The strip header and the status bar start where the navigator ends.
  expect(Math.round(header.x)).toBe(Math.round(nav.x + nav.width));
  expect(Math.round(status.x)).toBe(Math.round(nav.x + nav.width));
  expect(header.y).toBe(0);
  // The two top rows are level.
  const navTop = await box(win, '[data-testid="nav-top-row"]');
  expect(Math.round(navTop.height)).toBe(Math.round(header.height));

  expect(await boxesPast(win, '.mantine-AppShell-navbar', nav.y + nav.height)).toEqual([]);
  expect(await boxesPast(win, '.mantine-AppShell-main', status.y)).toEqual([]);
}

test('the navigator spans the window and the strip and status bar sit beside it, in Databases and Agents mode', async () => {
  const mongo = await startMemoryServer();
  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.evaluate(
      async ({ input }) => {
        const api = (window as unknown as {
          atelier: { conn: { create: (i: unknown) => Promise<{ id: string }> }; mongo: { connect: (id: string) => Promise<unknown> } };
        }).atelier;
        const created = await api.conn.create(input);
        await api.mongo.connect(created.id);
      },
      { input: baseConnInput(mongo.host, mongo.port) },
    );
    await win.reload();

    await expect(win.getByLabel('Database navigator')).toBeVisible();
    await expect(win.getByTestId('status-bar')).toBeVisible();
    await checkExpanded(win);

    await win.getByRole('tablist', { name: 'Sidebar mode' }).getByRole('tab', { name: /Agents/ }).click();
    await expect(win.getByTestId('agents-sidebar')).toBeVisible();
    await checkExpanded(win);

    // Collapsed: the strip header and the status bar take the whole width.
    await win.getByRole('button', { name: 'Toggle sidebar', exact: true }).click();
    await expect(win.getByRole('button', { name: 'Toggle sidebar', exact: true })).toHaveAttribute('aria-pressed', 'false');
    const header = await box(win, '.mantine-AppShell-header');
    const status = await box(win, '[data-testid="status-bar"]');
    expect(header.x).toBe(0);
    expect(status.x).toBe(0);
    expect(await boxesPast(win, '.mantine-AppShell-main', status.y)).toEqual([]);
  });
});

test('at the narrowest window the top row fits the inset, the toggle and the mode switch', async () => {
  const mongo = await startMemoryServer();
  await withApp(async (app) => {
    const win = await app.firstWindow();
    await win.waitForLoadState('domcontentloaded');
    await win.evaluate(
      async ({ input }) => {
        const api = (window as unknown as { atelier: { conn: { create: (i: unknown) => Promise<unknown> } } }).atelier;
        await api.conn.create(input);
      },
      { input: baseConnInput(mongo.host, mongo.port) },
    );
    // The window's 900px floor and the navigator's 160px floor.
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setSize(900, 700);
    });
    await win.evaluate(async () => {
      const api = (window as unknown as { atelier: { prefs: { set: (k: string, v: unknown) => Promise<unknown> } } }).atelier;
      await api.prefs.set('ui.workspace.leftWidth', 160);
    });
    await win.reload();

    const row = win.getByTestId('nav-top-row');
    await expect(row).toBeVisible();
    const rowBox = await box(win, '[data-testid="nav-top-row"]');
    expect(Math.round(rowBox.width)).toBeLessThanOrEqual(160);
    const children = await win.evaluate(() =>
      Array.from(document.querySelector('[data-testid="nav-top-row"]')!.children).map((c) => {
        const b = c.getBoundingClientRect();
        return { left: b.left, right: b.right, top: b.top, bottom: b.bottom };
      }),
    );
    const rowRight = rowBox.x + rowBox.width;
    for (const c of children) {
      // Nothing runs past the row's right edge or out of its 44px height: no wrapping, no clipping.
      expect(c.right).toBeLessThanOrEqual(rowRight + 0.5);
      expect(c.top).toBeGreaterThanOrEqual(rowBox.y - 0.5);
      expect(c.bottom).toBeLessThanOrEqual(rowBox.y + rowBox.height + 0.5);
    }
    // The toggle and the switch share one line.
    const toggle = await box(win, '[data-testid="nav-top-row"] [aria-label="Toggle sidebar"]');
    const modes = await box(win, '[data-testid="sidebar-mode-switch"]');
    expect(modes.x).toBeGreaterThanOrEqual(toggle.x + toggle.width - 0.5);
    expect(Math.abs(modes.y + modes.height / 2 - (toggle.y + toggle.height / 2))).toBeLessThan(2);
  });
});
