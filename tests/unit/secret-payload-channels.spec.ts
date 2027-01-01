import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SECRET_PAYLOAD_CHANNELS } from '../../electron/ipc/secretChannels';

describe('SECRET_PAYLOAD_CHANNELS', () => {
  it('is the audit allowlist of channels that take a secret', () => {
    const listed = readFileSync('scripts/ipc-secret-allowlist.txt', 'utf8')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '' && !line.startsWith('#'));
    const byName = (a: string, b: string) => a.localeCompare(b);
    expect([...SECRET_PAYLOAD_CHANNELS].sort(byName)).toEqual(listed.sort(byName));
  });
});
