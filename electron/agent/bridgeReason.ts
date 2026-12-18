import { BRIDGE_NOT_BUNDLED_REASON } from '@shared/ipc';
import type { BridgeCopyOutcome } from './bridgeInstall.ts';

/**
 * Why the Agent Bridge copy is not there, as a short phrase the Setup page
 * completes into "The Agent Bridge is not installed: {reason}." Chosen from a
 * fixed list by the outcome and the OS error's code: never a path, never the
 * OS's own message, so nothing the renderer shows came from outside.
 */
export function bridgeFailureReason(outcome: Exclude<BridgeCopyOutcome, 'copied' | 'unchanged'>, errCode: string | undefined): string {
  if (outcome === 'missing-source') return BRIDGE_NOT_BUNDLED_REASON;
  switch (errCode) {
    case 'EACCES':
    case 'EPERM':
      return 'the system refused to write it (permission denied)';
    case 'ENOSPC':
      return 'the disk is full';
    case 'EROFS':
      return 'its folder is read-only';
    case 'EBUSY':
    case 'ETXTBSY':
      return 'the existing file is in use';
    default:
      return 'the copy failed';
  }
}
