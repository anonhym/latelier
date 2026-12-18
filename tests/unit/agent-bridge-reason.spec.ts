import { describe, expect, it } from 'vitest';
import { bridgeFailureReason } from '../../electron/agent/bridgeReason';

describe('bridgeFailureReason', () => {
  it('says the build lacks the bridge, whatever code came with it', () => {
    expect(bridgeFailureReason('missing-source', undefined)).toBe("this build of L'Atelier does not include it");
    expect(bridgeFailureReason('missing-source', 'EACCES')).toBe("this build of L'Atelier does not include it");
  });

  it.each([
    ['EACCES', 'the system refused to write it (permission denied)'],
    ['EPERM', 'the system refused to write it (permission denied)'],
    ['ENOSPC', 'the disk is full'],
    ['EROFS', 'its folder is read-only'],
    ['EBUSY', 'the existing file is in use'],
    ['ETXTBSY', 'the existing file is in use'],
  ])('reads a failed copy with code %s', (code, reason) => {
    expect(bridgeFailureReason('failed', code)).toBe(reason);
  });

  it('falls back to a plain phrase for a code it does not know, or none', () => {
    expect(bridgeFailureReason('failed', 'EWHATEVER')).toBe('the copy failed');
    expect(bridgeFailureReason('failed', undefined)).toBe('the copy failed');
  });
});
