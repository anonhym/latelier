import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import electron from 'vite-plugin-electron/simple';

// The running version, baked into the renderer bundle for the What's new window
// (X22 §6.1). Read from package.json so a version bump needs no second edit.
const appVersion = (
  JSON.parse(fs.readFileSync(path.resolve(import.meta.dirname, 'package.json'), 'utf8')) as {
    version: string;
  }
).version;

export default defineConfig({
  define: { __APP_VERSION__: JSON.stringify(appVersion) },
  resolve: {
    alias: {
      '@shared': path.resolve(import.meta.dirname, 'shared'),
      '@': path.resolve(import.meta.dirname, 'src'),
    },
  },
  plugins: [
    react(),
    electron({
      main: {
        entry: 'electron/main.ts',
        vite: {
          resolve: {
            alias: {
              '@shared': path.resolve(import.meta.dirname, 'shared'),
            },
          },
          build: {
            // Vite 8 bundles with Rolldown, so this is `rolldownOptions`, not
            // `rollupOptions`. The old key is silently ignored — which bundles
            // better-sqlite3 into the ESM main chunk and blows up at boot with
            // "__filename is not defined".
            rolldownOptions: {
              // electron-updater is CommonJS and lazy-requires its platform
              // updaters; bundling it breaks that.
              external: [
                'better-sqlite3',
                'mongodb',
                'bson',
                'zod',
                'electron-updater',
                // ESM-only with a `./stdio` subpath: both ids stay out of the bundle.
                '@modelcontextprotocol/server',
                '@modelcontextprotocol/server/stdio',
              ],
            },
          },
        },
      },
      // An array: each item is its own build. The second emits the script
      // runner that ScriptService forks as an Electron utilityProcess. It must
      // be `.cjs` (utilityProcess loads it with require), and it resolves
      // `mongodb` and `bson` from node_modules at run time, like main does.
      preload: [
        {
          input: path.join(import.meta.dirname, 'electron/preload.ts'),
          vite: {
            resolve: {
              alias: {
                '@shared': path.resolve(import.meta.dirname, 'shared'),
              },
            },
            build: {
              rolldownOptions: {
                output: {
                  format: 'cjs',
                  entryFileNames: '[name].cjs',
                },
              },
            },
          },
        },
        {
          input: { 'script-runner': path.join(import.meta.dirname, 'electron/script-runner/runner.ts') },
          // Nothing in the renderer depends on the runner; skip the page reload.
          onstart() {},
          vite: {
            resolve: {
              alias: {
                '@shared': path.resolve(import.meta.dirname, 'shared'),
              },
            },
            build: {
              // A child-process script, so size does not matter: minifying it
              // renamed the shell's own helpers (a bare `db` printed
              // `[Function (anonymous)]`) and garbled the stack trace of any
              // error a user's script raised.
              minify: false,
              rolldownOptions: {
                external: ['mongodb', 'bson', '@mongosh/async-rewriter2'],
                output: {
                  format: 'cjs',
                  entryFileNames: '[name].cjs',
                },
              },
            },
          },
        },
      ],
    }),
  ],
});
