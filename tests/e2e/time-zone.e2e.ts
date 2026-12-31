import fs from 'node:fs';
import { test, expect } from '@playwright/test';
import { baseConnInput, freshUserData, startMemoryServer, stopAllMemoryServers, withAppOnUserData } from '../helpers/e2eApp';
import { WorkspacePage } from './pages';
import { seedActiveConnectionWithDocs } from './helpers/uiSeed';

test.afterAll(stopAllMemoryServers);

const docs = [
  { _id: 'a', placedAt: { $date: '2026-11-18T03:01:24.000Z' } },
  { _id: 'b', placedAt: { $date: '2026-07-18T13:01:24.120Z' } },
];

/**
 * X01 §9 — a zone picked in Settings rewrites the dates already in the results
 * without a reload or a new run, leaves the filter and a copy in UTC, and is
 * still the zone after a relaunch.
 */
test('the time zone picked in Settings rewrites shown dates at once and survives a relaunch', async () => {
  const { host, port } = await startMemoryServer();
  const userDataDir = freshUserData();
  try {
    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await seedActiveConnectionWithDocs(win, { ...baseConnInput(host, port), name: 'Zones' }, { dbName: 'shop', collection: 'orders', docs });
      const ws = new WorkspacePage(win);
      await ws.openCollectionFromNavigator('shop', 'orders');
      await ws.viewTableButton.click();
      await expect(win.getByRole('row').filter({ hasText: '2026-' }).first()).toBeVisible({ timeout: 8000 });

      const pick = async (zone: string) => {
        await win.getByRole('button', { name: 'Open settings' }).click();
        const control = win.getByRole('combobox', { name: 'Time zone' });
        await control.click();
        await control.fill(zone);
        await win.getByRole('option', { name: zone, exact: true }).click();
        await expect(control).toHaveValue(zone);
        await win.keyboard.press('Escape');
        await expect(win.getByRole('dialog')).toHaveCount(0);
      };

      await pick('America/New_York');
      await expect(win.getByText('2026-11-17 22:01:24 EST')).toBeVisible();
      await expect(win.getByText('2026-07-18 09:01:24.120 EDT')).toBeVisible();

      await pick('Asia/Tokyo');
      await expect(win.getByText('2026-11-18 12:01:24 GMT+9')).toBeVisible();
      await expect(win.getByText('2026-07-18 22:01:24.120 GMT+9')).toBeVisible();

      await win.getByText('2026-11-18 12:01:24 GMT+9').click({ button: 'right' });
      await win.getByRole('menuitem', { name: 'Copy value' }).click();
      await expect.poll(() => app.evaluate(({ clipboard }) => clipboard.readText())).toBe('2026-11-18T03:01:24.000Z');
    });

    await withAppOnUserData(userDataDir, async (app) => {
      const win = await app.firstWindow();
      await win.waitForLoadState('domcontentloaded');
      await win.getByRole('button', { name: 'Open settings' }).click();
      await expect(win.getByRole('combobox', { name: 'Time zone' })).toHaveValue('Asia/Tokyo');
    });
  } finally {
    fs.rmSync(userDataDir, { recursive: true, force: true });
  }
});
