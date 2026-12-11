import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import { useLatest } from '../../commands/useLatest';
import type { AgentSessionInfo, AgentSessionRow, AgentSessionSort } from '@shared/types';
import { compareCodeUnits } from '../../utils/codeUnitOrder';
import { climbingLiveIds, compareSessions, dropVanished, mergeSessions, overlayLive, sessionCursor } from './sessionList';

export const SESSIONS_PAGE = 20;
/** A live session that climbs into the loaded rows is read for once this long after the last change, not on each call. */
export const CLIMB_REFRESH_MS = 400;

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
  /** An older page is being read. Part of the keyed state so a query change cannot leave Show more disabled. */
  moreLoading: boolean;
  /** The last older page could not be read: Show more is offered again as a retry. */
  moreFailed: boolean;
}

const fresh = (key: string): ListState => ({
  key,
  rows: [],
  cursor: null,
  exhausted: false,
  loading: true,
  failed: false,
  moreLoading: false,
  moreFailed: false,
});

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
 * so the scroll position, stay. A live session that is not loaded and now
 * belongs among the loaded rows (it climbed under Calls or Last call, or
 * gained a problem under Only with problems) reads the head too, once the
 * calls have settled. A
 * failed first read says so and `reload` tries again; a failed older page
 * says so and `showMore` tries it again.
 */
export function useAgentSessions(tokenId: string, liveSessions: readonly AgentSessionInfo[], query: SessionsQuery) {
  const key = JSON.stringify([tokenId, query.sort, query.hideEmpty, query.hasProblems, query.folder]);
  const [state, setState] = React.useState<ListState>(() => fresh(key));
  const [nonce, setNonce] = React.useState(0);
  const liveKey = liveSessions
    .map((l) => l.id)
    .sort(compareCodeUnits)
    .join(',');
  const latest = useLatest({ query, liveKey, key });
  const current = state.key === key ? state : fresh(key);
  // Live sessions that belong among the loaded rows and are not in them; a live session's counts move with each call.
  const climbing = current.loading ? '' : climbingLiveIds(overlayLive(current.rows, new Map(liveSessions.map((l) => [l.id, l])), query.sort), liveSessions, query.sort, query).join(',');
  // A session newly climbing asks for a read once calls have settled. The ids wait in `pendingClimb` until the window ends, whatever
  // happens to the set meanwhile (one of two that stops climbing must not cancel the other), and in `wantedClimb` until a read commits.
  const [climbTick, setClimbTick] = React.useState(0);
  const seenClimbing = React.useRef(new Set<string>(climbing === '' ? [] : climbing.split(',')));
  const pendingClimb = React.useRef(new Set<string>());
  const wantedClimb = React.useRef(new Set<string>());
  const climbTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const climbingNow = useLatest(climbing);
  React.useEffect(() => {
    const ids = climbing === '' ? [] : climbing.split(',');
    for (const id of ids) if (!seenClimbing.current.has(id)) pendingClimb.current.add(id);
    seenClimbing.current = new Set(ids);
    if (pendingClimb.current.size === 0 || climbTimer.current !== null) return;
    climbTimer.current = setTimeout(() => {
      climbTimer.current = null;
      // Only what still climbs: one that got loaded meanwhile needs nothing.
      const still = new Set(climbingNow.current === '' ? [] : climbingNow.current.split(','));
      for (const id of pendingClimb.current) if (still.has(id)) wantedClimb.current.add(id);
      pendingClimb.current.clear();
      if (wantedClimb.current.size > 0) setClimbTick((n) => n + 1);
    }, CLIMB_REFRESH_MS);
  }, [climbing, climbingNow]);
  React.useEffect(
    () => () => {
      if (climbTimer.current !== null) clearTimeout(climbTimer.current);
      climbTimer.current = null;
    },
    [],
  );

  React.useEffect(() => {
    let live = true;
    api.agentAccess.listSessions(request(tokenId, query)).then(
      (page) => {
        if (!live) return;
        const last = page[page.length - 1];
        setState({ ...fresh(key), rows: page, cursor: last ? sessionCursor(last, query.sort) : null, exhausted: page.length === 0, loading: false });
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
  const seenTick = React.useRef(climbTick);
  // Ids that left the live set and have not been read since: a read that was superseded or failed leaves them for the next one.
  const left = React.useRef(new Set<string>());
  React.useEffect(() => {
    const idsOf = (k: string) => (k === '' ? [] : k.split(','));
    const climbed = seenTick.current !== climbTick;
    seenTick.current = climbTick;
    if (seenLive.current === liveKey && !climbed) return;
    const liveIds = new Set(idsOf(liveKey));
    for (const id of idsOf(seenLive.current)) if (!liveIds.has(id)) left.current.add(id);
    seenLive.current = liveKey;
    const mine = [...left.current];
    const climbMine = [...wantedClimb.current];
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
      // One the head read does not reach is read by id: a loaded row that ended outside the head gets its end, and a live
      // session that climbed above the last loaded row, but not into the head, comes in.
      const outside = [...new Set([...mine, ...climbMine])].filter((id) => !reached.has(id));
      // `null`: gone from the log, so no row. A failed read keeps the row as it was, and the id for the next read.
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
      if (latest.current.key === askedKey) {
        for (const id of mine) if (reached.has(id) || fetched.has(id)) left.current.delete(id);
        for (const id of climbMine) if (reached.has(id) || fetched.has(id)) wantedClimb.current.delete(id);
      }
      setState((s) => {
        if (s.key !== askedKey) return s;
        const kept = dropVanished(s.rows, head, q.sort, SESSIONS_PAGE, (id) => liveIds.has(id)).filter((r) => fetched.get(r.id) !== null);
        // A row read by id updates one already loaded. Otherwise it belongs to a page not read yet, or to another folder, unless
        // it climbed: then it comes in when it sorts above the last row loaded (the merge applies the filters, the folder too).
        const loaded = new Set(s.rows.map((r) => r.id));
        const lastLoaded = s.rows[s.rows.length - 1];
        const above = compareSessions(q.sort);
        const climbSet = new Set(climbMine);
        const byId = [...fetched.values()].filter(
          (r): r is AgentSessionRow =>
            r !== null && (loaded.has(r.id) || (climbSet.has(r.id) && (lastLoaded === undefined || above(r, lastLoaded) < 0))),
        );
        const last = head[head.length - 1];
        return {
          ...s,
          rows: mergeSessions(kept, [...head, ...byId], q.sort, q),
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
  }, [liveKey, climbTick, tokenId, latest]);

  const showMore = () => {
    const cursor = current.cursor;
    if (!cursor || current.moreLoading || current.exhausted) return;
    setState((s) => (s.key === key ? { ...s, moreLoading: true, moreFailed: false } : s));
    api.agentAccess.listSessions({ ...request(tokenId, query), before: cursor }).then(
      (page) =>
        setState((s) => {
          if (s.key !== key) return s;
          if (page.length === 0) return { ...s, moreLoading: false, exhausted: true };
          return {
            ...s,
            moreLoading: false,
            rows: mergeSessions(s.rows, page, query.sort, query),
            cursor: sessionCursor(page[page.length - 1]!, query.sort),
          };
        }),
      (err: unknown) => {
        logFailure("listing an Agent's older sessions", err);
        setState((s) => (s.key === key ? { ...s, moreLoading: false, moreFailed: true } : s));
      },
    );
  };
  const reload = () => {
    setState(fresh(key));
    setNonce((n) => n + 1);
  };
  return {
    rows: current.rows,
    loading: current.loading,
    failed: current.failed,
    exhausted: current.exhausted,
    hasCursor: current.cursor !== null,
    showMore,
    moreLoading: current.moreLoading,
    moreFailed: current.moreFailed,
    reload,
  };
}
