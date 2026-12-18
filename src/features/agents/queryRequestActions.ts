import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { logFailure } from '../../utils/rendererLog';
import { queryRequestSeed, type QuerySeed } from './activityRow';
import type { QueryRequestItem } from './needsYou';

/**
 * Open on a Query request (X30 §20.2): main hands back the query and drops
 * the request, then the tab is filled as Open as query fills one, never run.
 * One that is no longer waiting says so in main's own words.
 */
export async function openQueryRequest(item: QueryRequestItem, onOpenQuery: (seed: QuerySeed) => void): Promise<void> {
  let answer;
  try {
    answer = await api.agentAccess.openQueryRequest({ id: item.request.id });
  } catch (err) {
    notify.error(getErrorMessage(err, 'Could not open the query.'));
    return;
  }
  const seed = queryRequestSeed(answer);
  if (seed === null) {
    // Main checked the query's shape when the Agent sent it: one that does not parse here is a defect, not the Agent's doing.
    logFailure('opening an Agent Query request', new Error('the query did not parse into a tab'));
    notify.error('Could not open the query: L\'Atelier could not read it.');
    return;
  }
  onOpenQuery(seed);
}

/** Decline on a Query request: it goes, and its session cannot show the same query again. */
export async function declineQueryRequest(item: QueryRequestItem): Promise<void> {
  try {
    await api.agentAccess.declineQueryRequest({ id: item.request.id });
  } catch (err) {
    notify.error(getErrorMessage(err, 'Could not decline the query.'));
  }
}
