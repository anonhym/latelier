import { IPC_CHANNELS } from '@shared/ipc';

/**
 * Channels whose payload carries a plaintext secret. The verbose log records
 * only their shape, never their values: a password under a key the redaction
 * list doesn't name would reach the file. The same list as
 * `scripts/ipc-secret-allowlist.txt`, which a test keeps it equal to.
 */
export const SECRET_PAYLOAD_CHANNELS: ReadonlySet<string> = new Set([
  IPC_CHANNELS.connCreate,
  IPC_CHANNELS.connUpdate,
  IPC_CHANNELS.connTest,
  IPC_CHANNELS.connParseUri,
  IPC_CHANNELS.userCreate,
  IPC_CHANNELS.userUpdate,
  IPC_CHANNELS.connExport,
  IPC_CHANNELS.connImportCommit,
  IPC_CHANNELS.connImportUris,
]);
