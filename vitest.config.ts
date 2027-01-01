import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vitest/config';

// Same constant vite.config.ts bakes into the renderer bundle; component tests
// import code that reads it.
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
  test: {
    // jsdom is noisy at the 300ms default; flag only genuinely slow tests.
    slowTestThreshold: 1_000,
    // Off unless asked for (`npm test -- --coverage`); CI sends the lcov
    // reports to SonarCloud. `include` lists the app's own code so a file no
    // test loads reports as uncovered rather than not at all.
    coverage: {
      provider: 'v8',
      reporter: ['lcovonly'],
      include: ['{electron,src,shared}/**/*.{ts,tsx}'],
    },
    projects: [
      {
        extends: true,
        test: {
          name: 'unit',
          environment: 'node',
          include: ['tests/unit/**/*.spec.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'integration',
          environment: 'node',
          include: ['tests/integration/**/*.spec.ts'],
          globalSetup: ['tests/helpers/mongoGlobalSetup.ts'],
          testTimeout: 30_000,
          hookTimeout: 30_000,
        },
      },
      {
        extends: true,
        test: {
          name: 'component',
          environment: 'jsdom',
          include: ['tests/component/**/*.spec.{ts,tsx}'],
          setupFiles: ['tests/helpers/jsdomSetup.ts'],
          // A hang detector, not a performance budget: `slowTestThreshold` above
          // reports slow tests. A full Workspace journey takes 1.5 s idle and
          // over 6 s on a loaded machine or under --coverage (#550, #751, #292).
          testTimeout: 20_000,
        },
      },
    ],
  },
});
