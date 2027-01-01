import { afterEach, expect, it, vi } from 'vitest';

const env = window as unknown as { __atelierEnv__?: { platform: string } };
const before = env.__atelierEnv__;

afterEach(() => {
  env.__atelierEnv__ = before;
  vi.resetModules();
});

it.each([
  ['darwin', 'Run (⌘↵)'],
  ['win32', 'Run (Ctrl+Enter)'],
  ['linux', 'Run (Ctrl+Enter)'],
])('names the shortcut %s has (#1180)', async (platform, label) => {
  vi.resetModules();
  env.__atelierEnv__ = { platform };
  const { RUN_LABEL } = await import('../../src/pages/Workspace/runLabel');
  expect(RUN_LABEL).toBe(label);
});
