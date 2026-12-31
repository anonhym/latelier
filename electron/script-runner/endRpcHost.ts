import type { MongoClient } from 'mongodb';
import type { RpcHost } from './rpcHost.ts';

/**
 * How long the end of a run or session waits for its cursors to close on the
 * server. Closing one needs a connection, and a slow call can hold them all.
 */
const CURSOR_CLOSE_GRACE_MS = 1_000;

/**
 * Release everything a script run or shell session holds on the server. The
 * cursors go first, while there is a connection to close them on. Then the
 * abort, then the client: closing it destroys the sockets still in use, which
 * is what ends the calls that take no abort signal (an index build, a drop).
 *
 * Never rejects, and nobody waits for it: the caller has already been told.
 */
export async function endRpcHost(opts: {
  host: RpcHost;
  ctrl: AbortController;
  client: MongoClient;
  onCloseError: (err: unknown) => void;
}): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const grace = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, CURSOR_CLOSE_GRACE_MS);
  });
  await Promise.race([opts.host.close(), grace]);
  clearTimeout(timer);
  opts.ctrl.abort();
  await opts.client.close().catch(opts.onCloseError);
}
