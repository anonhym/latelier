import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import react from '@vitejs/plugin-react';
import { createServer, loadConfigFromFile } from 'vite';
import { withApp } from '../helpers/e2eApp';

/**
 * The development Content-Security-Policy (X17 §1), which the other renderer
 * hardening checks never see: they load the build over `file://`. Here the app
 * loads from a Vite dev server, as `npm run electron:dev` does.
 *
 * The server runs inside the test process, so an interrupted run takes it down
 * too and leaves no Vite behind.
 */
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('the dev server policy lets the app boot and hot-reload without a violation', async () => {
  const loaded = await loadConfigFromFile({ command: 'serve', mode: 'development' }, undefined, ROOT);
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'latelier-vite-'));
  const server = await createServer({
    ...loaded!.config,
    // The repo's config without its Electron plugin, which would build main and
    // launch a second app.
    plugins: [react()],
    configFile: false,
    root: ROOT,
    // Its own cache, so a developer's running dev server is left alone.
    cacheDir,
    server: { host: 'localhost', port: 0 },
    logLevel: 'error',
  });
  try {
    await server.listen();
    const url = server.resolvedUrls!.local[0]!;

    await withApp(
      async (app) => {
        const win = await app.firstWindow();
        const messages: string[] = [];
        win.on('console', (msg) => messages.push(msg.text()));
        // Load again with the listener attached: the first boot started before it.
        await win.reload();

        const welcome = win.getByRole('textbox', { name: 'Connection string', exact: true });
        await expect(welcome).toBeVisible({ timeout: 30_000 });
        expect(win.url().startsWith(url)).toBe(true);

        // HMR's websocket is what `connect-src` is loosened for.
        await expect.poll(() => messages.filter((m) => m.includes('[vite] connected')).length).toBeGreaterThan(0);
        // One update round trip, without writing to any source file.
        server.watcher.emit('change', path.join(ROOT, 'src/index.css'));
        await expect.poll(() => messages.some((m) => /\[vite\].*(hot updated|hmr update)/.test(m))).toBe(true);

        expect(messages.filter((m) => /Content Security Policy|Refused to/i.test(m))).toEqual([]);
      },
      { env: { VITE_DEV_SERVER_URL: url } },
    );
  } finally {
    await server.close();
    fs.rmSync(cacheDir, { recursive: true, force: true });
  }
});
