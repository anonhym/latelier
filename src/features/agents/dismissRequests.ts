import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';

/** What the one toast says when some of several dismissals failed. */
export function dismissFailureText(failed: number, total: number): string {
  return `Could not dismiss ${failed} of ${total} ${total === 1 ? 'request' : 'requests'}`;
}

/**
 * Dismisses Connection requests together (Not now, or Not now for all) and
 * settles them all before saying anything: one failure toast however many
 * failed, not one per request. A single request keeps main's own message.
 */
export async function dismissRequests(requests: ReadonlyArray<{ sessionId: string; connectionId: string }>): Promise<void> {
  const results = await Promise.allSettled(requests.map((r) => api.agentAccess.dismissRequest({ sessionId: r.sessionId, connectionId: r.connectionId })));
  const failed = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed.length === 0) return;
  notify.error(requests.length === 1 ? getErrorMessage(failed[0]!.reason, 'Could not dismiss the request.') : dismissFailureText(failed.length, requests.length));
}
