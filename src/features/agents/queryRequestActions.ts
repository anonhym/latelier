import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { logFailure } from '../../utils/rendererLog';
import { queryRequestSeed, type QuerySeed } from './activityRow';
import type { QueryRequestItem } from './needsYou';

/**
 * Open on a Query request (X30 §20.2): main hands back the query and keeps
 * the request, the tab is filled as Open as query fills one (never run), and
 * only then is the request taken. A tab that could not be filled therefore
 * leaves the request waiting for another try. One that is no longer waiting
 * says so in main's own words.
 */
export async function openQueryRequest(item: QueryRequestItem, onOpenQuery: (seed: QuerySeed) => void | Promise<boolean | void>): Promise<void> {
  let answer;
  try {
    answer = await api.agentAccess.openQueryRequest({ id: item.request.id, keep: true });
  } catch (err) {
    notify.error(getErrorMessage(err, 'Could not open the query.'));
    return;
  }
  const seed = queryRequestSeed(answer);
  if (seed === null) {
    // Main checked the query's filter and stages when the Agent sent it; one that still does not parse here is a defect in L'Atelier, not the Agent's doing, and the request stays so the user can decline it.
    logFailure('opening an Agent Query request', new Error('the query did not parse into a tab'));
    notify.error('Could not open the query: L\'Atelier could not read it.');
    return;
  }
  // The opener reports its own failure to the user; false means the tab was not filled.
  if ((await onOpenQuery(seed)) === false) return;
  try {
    await api.agentAccess.openQueryRequest({ id: item.request.id });
  } catch (err) {
    // The tab is open already; a request that went in the meantime (its session ended) needs nothing more.
    logFailure('taking an opened Agent Query request', err);
  }
}

/** Decline on a Query request: it goes, and that Agent cannot show the same query again until the app restarts. */
export async function declineQueryRequest(item: QueryRequestItem): Promise<void> {
  try {
    await api.agentAccess.declineQueryRequest({ id: item.request.id });
  } catch (err) {
    notify.error(getErrorMessage(err, 'Could not decline the query.'));
  }
}
