import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import { useLatest } from '../../commands/useLatest';
import type { AgentSessionRow, AgentSessionSort } from '@shared/types';
import { dropVanished, mergeSessions, sessionCursor } from './sessionList';

export const SESSIONS_PAGE = 20;

/** What the Agent page asks of `list-sessions`; a change in any of it starts again at the first page. */
export interface SessionsQuery {
  sort: AgentSessionSort;
  hideEmpty: boolean;
  hasProblems: boolean;
  /** Already trimmed; empty means no folder filter. */
  folder: string;
}

interface ListState {
  key: string;
  rows: AgentSessionRow[];
  /** The last row of the last page read, which is not always the last row shown: a merged live row can move. */
  cursor: { key: string | number; id: string } | null;
  exhausted: boolean;
  loading: boolean;
  failed: boolean;
}

const fresh = (key: string): ListState => ({ key, rows: [], cursor: null, exhausted: false, loading: true, failed: false });

const request = (tokenId: string, q: SessionsQuery) => ({
  tokenId,
  includeEnded: true as const,
  sort: q.sort,
  hideEmpty: q.hideEmpty,
  hasProblems: q.hasProblems,
  ...(q.folder === '' ? {} : { folder: q.folder }),
  limit: SESSIONS_PAGE,
});

/**
 * An Agent's stored sessions, a page at a time, for one query (X30 §19.3).
 * Show more reads the page after the last one read; only an empty page ends
 * the list. A session starting or ending (`liveKey` changing) reads the first
 * page again and merges it by id into what is loaded: the loaded pages, and
 * so the scroll position, stay. A failed first read says so and `reload`
 * tries again.
 */
export function useAgentSessions(tokenId: string, liveKey: string, query: SessionsQuery) {
  const key = JSON.stringify([tokenId, query.sort, query.hideEmpty, query.hasProblems, query.folder]);
  const [state, setState] = React.useState<ListState>(() => fresh(key));
  const [nonce, setNonce] = React.useState(0);
  const [moreLoading, setMoreLoading] = React.useState(false);
  const latest = useLatest({ query, liveKey, key });

  React.useEffect(() => {
    let live = true;
    api.agentAccess.listSessions(request(tokenId, query)).then(
      (page) => {
        if (!live) return;
        const last = page[page.length - 1];
        setState({ key, rows: page, cursor: last ? sessionCursor(last, query.sort) : null, exhausted: page.length === 0, loading: false, failed: false });
      },
      (err: unknown) => {
        logFailure("listing an Agent's sessions", err);
        if (live) setState({ ...fresh(key), loading: false, failed: true });
      },
    );
    return () => {
      live = false;
    };
    // `query` is read through its key: the effect runs once per change of it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tokenId, nonce]);

  // A live set that changed reads the head and merges it; the first value is the page's own read.
  const seenLive = React.useRef(liveKey);
  React.useEffect(() => {
    if (seenLive.current === liveKey) return;
    const idsOf = (k: string) => (k === '' ? [] : k.split(','));
    const liveIds = new Set(idsOf(liveKey));
    // Sessions that were live and are not now: one the head read does not reach is read by id.
    const left = idsOf(seenLive.current).filter((id) => !liveIds.has(id));
    seenLive.current = liveKey;
    let live = true;
    const q = latest.current.query;
    // An answer is for the query it was asked for, not the one on screen when it lands.
    const askedKey = latest.current.key;
    void (async () => {
      let head: AgentSessionRow[];
      try {
        head = await api.agentAccess.listSessions(request(tokenId, q));
      } catch (err) {
        logFailure("refreshing an Agent's sessions", err);
        return;
      }
      const reached = new Set(head.map((r) => r.id));
      const outside = left.filter((id) => !reached.has(id));
      // `null`: gone from the log, so no row. A failed read keeps the row as it was.
      const fetched = new Map<string, AgentSessionRow | null>();
      await Promise.all(
        outside.map(async (id) => {
          try {
            fetched.set(id, (await api.agentAccess.getSession({ id }))?.session ?? null);
          } catch (err) {
            logFailure('reading an Agent session that ended', err);
          }
        }),
      );
      if (!live) return;
      setState((s) => {
        if (s.key !== askedKey) return s;
        const kept = dropVanished(s.rows, head, q.sort, SESSIONS_PAGE, (id) => liveIds.has(id)).filter((r) => fetched.get(r.id) !== null);
        const last = head[head.length - 1];
        return {
          ...s,
          rows: mergeSessions(kept, [...head, ...[...fetched.values()].filter((r): r is AgentSessionRow => r !== null)], q.sort, q),
          // Pages were read before: only a list that had none takes the head's cursor.
          cursor: s.cursor ?? (last ? sessionCursor(last, q.sort) : null),
          loading: false,
          failed: false,
        };
      });
    })();
    return () => {
      live = false;
    };
  }, [liveKey, tokenId, latest]);

  const current = state.key === key ? state : fresh(key);
  const showMore = () => {
    const cursor = current.cursor;
    if (!cursor || moreLoading || current.exhausted) return;
    setMoreLoading(true);
    api.agentAccess
      .listSessions({ ...request(tokenId, query), before: cursor })
      .then(
        (page) =>
          setState((s) => {
            if (s.key !== key) return s;
            if (page.length === 0) return { ...s, exhausted: true };
            return {
              ...s,
              rows: mergeSessions(s.rows, page, query.sort, query),
              cursor: sessionCursor(page[page.length - 1]!, query.sort),
            };
          }),
        (err: unknown) => logFailure("listing an Agent's older sessions", err),
      )
      .finally(() => setMoreLoading(false));
  };
  const reload = () => {
    setState(fresh(key));
    setNonce((n) => n + 1);
  };
  return { rows: current.rows, loading: current.loading, failed: current.failed, exhausted: current.exhausted, hasCursor: current.cursor !== null, showMore, moreLoading, reload };
}
