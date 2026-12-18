import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentCallRow, AgentCallSummary, AgentSessionReach, AgentSessionRow } from '@shared/types';
import { useLatest } from '../../commands/useLatest';
import { callMatches, callsQuery, compareCallRows, insertCallRow, withinWindow, type ActivityFilter } from './activityRow';
import { useNow } from './useNow';

const PAGE = 50;
/** How long live calls wait before the newest page is read again for their requests. */
const HEAD_REFRESH_MS = 250;
/** The most rows one head read asks for: the rows pushed since the last read, up to this. */
const HEAD_MAX = 200;


export interface ActivityRows {
  /** Newest first. A row pushed live has `request: null` until the newest page is read again. */
  rows: readonly AgentCallRow[];
  /** Ids of rows pushed live whose request is not read yet. */
  pending: ReadonlySet<string>;
  loading: boolean;
  /** True once a read of older rows came back empty. */
  exhausted: boolean;
  failed: boolean;
  /** The last read of older rows failed; the rows already shown are kept, and loading older again retries. */
  olderFailed: boolean;
  /** Starts a read of the page older than the last row; false when none was started (one is out for this filter, the log has no older rows, or there is no row). */
  loadOlder: () => boolean;
}

/** The filter as a stable key; parsed back inside the effects, so they depend on the key alone. */
function filterKey(filter: ActivityFilter): string {
  const keys = ['sessionId', 'tokenId', 'connectionId', 'database', 'collection', 'tool'] as const;
  const out: Record<string, string> = { outcome: filter.outcome };
  for (const k of keys) if (filter[k] !== undefined) out[k] = filter[k];
  // The window, not the time it resolves to: the key must not change with the clock.
  if (filter.within !== undefined) out.within = filter.within;
  return JSON.stringify(out);
}

/** A pushed summary as a row, until its request is read. */
function summaryRow(call: AgentCallSummary): AgentCallRow {
  return { ...call, request: null, requestTruncated: false, errorMessage: null, resultSummary: null };
}

/** Merges rows by id, the later list winning, newest first. */
function mergeRows(a: readonly AgentCallRow[], b: readonly AgentCallRow[]): AgentCallRow[] {
  const byId = new Map<string, AgentCallRow>();
  for (const r of a) byId.set(r.id, r);
  for (const r of b) byId.set(r.id, r);
  return [...byId.values()].sort(compareCallRows);
}

interface RowsState {
  key: string;
  rows: AgentCallRow[];
  pending: Set<string>;
  loading: boolean;
  exhausted: boolean;
  failed: boolean;
  olderFailed: boolean;
}

const fresh = (key: string): RowsState => ({ key, rows: [], pending: new Set(), loading: true, exhausted: false, failed: false, olderFailed: false });

/** The state for `key`: the one held when it is that key's, else a fresh one. */
const forKey = (s: RowsState, key: string): RowsState => (s.key === key ? s : fresh(key));

/**
 * The Agent Read Log for one filter (X30 §5.2): the newest page, older pages
 * on request, and each new call pushed by `call-event` added on top. A pushed
 * call carries no request, so the newest page is read again shortly after,
 * which fills it in. Only an empty page ends the older rows, never a short one.
 */
export function useActivityRows(filter: ActivityFilter): ActivityRows {
  const key = filterKey(filter);
  const [state, setState] = React.useState<RowsState>(() => fresh(key));
  const stateRef = useLatest(state);

  React.useEffect(() => {
    let live = true;
    const filter = JSON.parse(key) as ActivityFilter;
    // Each read resolves the Time window against the clock as it is then.
    const query = () => callsQuery(filter, Date.now());
    // The oldest pushed row still waiting for its request, or null when none waits.
    const oldestPending = (): { ts: string; id: string } | null => {
      const s = forKey(stateRef.current, key);
      let oldest: { ts: string; id: string } | null = null;
      for (const r of s.rows) if (s.pending.has(r.id) && (oldest === null || r.ts < oldest.ts || (r.ts === oldest.ts && r.id < oldest.id))) oldest = r;
      return oldest;
    };
    // The newest page, then older pages while a burst of pushed calls reaches past it: a row
    // left pending would show "Reading the request…" for good. Paging stops once a page reaches
    // back past the oldest pending row, so a pushed row the server does not list ends it too.
    const readHead = async () => {
      const read: AgentCallRow[] = [];
      // Only rows already pushed when this read began can be judged by it.
      const waiting = new Set(forKey(stateRef.current, key).pending);
      // The first read has nothing pushed to wait for and reads a page; a refresh reads as many rows as were pushed.
      const limit = waiting.size === 0 ? PAGE : Math.min(HEAD_MAX, waiting.size);
      let before: { ts: string; id: string } | undefined;
      // How far back the reads reached: null once a short page shows the whole log was read.
      let reached: { ts: string; id: string } | null = null;
      try {
        for (;;) {
          const page = await api.agentAccess.listCalls({ ...query(), limit, ...(before ? { before } : {}) });
          if (!live) return;
          read.push(...page);
          const last = page[page.length - 1];
          reached = page.length < limit || !last ? null : last;
          const target = oldestPending();
          if (!last || page.length < limit || target === null) break;
          if (last.ts < target.ts || (last.ts === target.ts && last.id <= target.id)) break;
          if (before && last.id === before.id) break;
          before = { ts: last.ts, id: last.id };
        }
      } catch (err) {
        logFailure('listing Agent calls', err);
        if (live) setState((prev) => ({ ...forKey(prev, key), loading: false, failed: true }));
        return;
      }
      setState((prev) => {
        const s = forKey(prev, key);
        const pending = new Set(s.pending);
        for (const r of read) pending.delete(r.id);
        // A pushed row inside the range read but not listed has no request to wait for.
        for (const r of s.rows) {
          if (!pending.has(r.id) || !waiting.has(r.id)) continue;
          if (reached === null || r.ts > reached.ts || (r.ts === reached.ts && r.id >= reached.id)) pending.delete(r.id);
        }
        return { ...s, rows: mergeRows(s.rows, read), pending, loading: false, failed: false };
      });
    };
    void readHead();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = api.agentAccess.onCall((call) => {
        if (!live || !callMatches(call, filter)) return;
        setState((prev) => {
          const s = forKey(prev, key);
          // Newest first: a pushed call is almost always the first row, so it is placed, not sorted in.
          const rows = insertCallRow(s.rows, summaryRow(call));
          if (rows === s.rows) return s;
          return { ...s, rows: rows as AgentCallRow[], pending: new Set(s.pending).add(call.id) };
        });
        if (timer !== null) clearTimeout(timer);
        timer = setTimeout(() => {
          timer = null;
          void readHead();
        }, HEAD_REFRESH_MS);
      });
    } catch (err) {
      logFailure('subscribing to Agent calls', err);
    }
    return () => {
      live = false;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
    };
  }, [key, stateRef]);

  const current = forKey(state, key);
  // Rows leave the Time window as the clock moves, not only when the list is read again.
  const now = useNow();
  const within = (JSON.parse(key) as ActivityFilter).within;
  const rows = React.useMemo(() => withinWindow(current.rows, within, now), [current.rows, within, now]);
  // The filter whose older read is out, so one still out for the filter before cannot hold up this one.
  const loadingOlder = React.useRef<string | null>(null);
  const exhausted = current.exhausted;
  const last = rows[rows.length - 1];
  const loadOlder = React.useCallback(() => {
    if (loadingOlder.current === key || exhausted || !last) return false;
    loadingOlder.current = key;
    const query = callsQuery(JSON.parse(key) as ActivityFilter, Date.now());
    setState((prev) => (prev.key === key && prev.olderFailed ? { ...prev, olderFailed: false } : prev));
    api.agentAccess
      .listCalls({ ...query, limit: PAGE, before: { ts: last.ts, id: last.id } })
      .then(
        (page) =>
          setState((prev) => {
            // An answer for a filter no longer shown is dropped.
            if (prev.key !== key) return prev;
            return page.length === 0 ? { ...prev, exhausted: true } : { ...prev, rows: mergeRows(prev.rows, page) };
          }),
        (err: unknown) => {
          logFailure('listing older Agent calls', err);
          setState((prev) => (prev.key === key ? { ...prev, olderFailed: true } : prev));
        },
      )
      .finally(() => {
        // A read for an earlier filter finishing must not clear the mark of this one's.
        if (loadingOlder.current === key) loadingOlder.current = null;
      });
    return true;
  }, [key, exhausted, last]);

  return { rows, pending: current.pending, loading: current.loading, exhausted, failed: current.failed, olderFailed: current.olderFailed, loadOlder };
}

/** How long calls of one session wait before its Reached Connections are read again. */
const REACHED_REFRESH_MS = 500;

/**
 * The Connections one session named, from one `session-reached` read (X27
 * §17.7), read again once calls of this session have come in: calls pushed
 * within `REACHED_REFRESH_MS` are one read.
 */
export function useSessionReached(sessionId: string): { reach: readonly AgentSessionReach[]; failed: boolean } {
  const [state, setState] = React.useState<{ sessionId: string; reach: AgentSessionReach[]; failed: boolean }>({ sessionId, reach: [], failed: false });
  React.useEffect(() => {
    let live = true;
    // Reads can overlap (a call arrives while one is out): only the latest one asked may answer.
    let seq = 0;
    const read = () => {
      const mine = ++seq;
      return api.agentAccess.sessionReached({ sessionId }).then(
        (reach) => live && mine === seq && setState({ sessionId, reach, failed: false }),
        (err: unknown) => {
          logFailure("reading a session's Reached Connections", err);
          if (live && mine === seq) setState((s) => ({ sessionId, reach: s.sessionId === sessionId ? s.reach : [], failed: true }));
        },
      );
    };
    void read();
    let timer: ReturnType<typeof setTimeout> | null = null;
    let unsubscribe: (() => void) | undefined;
    try {
      unsubscribe = api.agentAccess.onCall((call) => {
        if (!live || call.sessionId !== sessionId || timer !== null) return;
        timer = setTimeout(() => {
          timer = null;
          void read();
        }, REACHED_REFRESH_MS);
      });
    } catch (err) {
      logFailure('subscribing to Agent calls', err);
    }
    return () => {
      live = false;
      if (timer !== null) clearTimeout(timer);
      unsubscribe?.();
    };
  }, [sessionId]);
  return state.sessionId === sessionId ? { reach: state.reach, failed: state.failed } : { reach: [], failed: false };
}

/** A stored session with its neighbours (X27 §17.7 `get-session`). */
export interface StoredSession {
  row: AgentSessionRow | null;
  /** The Agent's previous session by start time, or null. */
  olderId: string | null;
  newerId: string | null;
  /** The first read finished, whatever it found. */
  done: boolean;
  /** The last read failed and no row is known. */
  failed: boolean;
  retry: () => void;
}

/**
 * A stored session by id, live or ended, in one `get-session` call. Read again
 * when `refreshKey` changes, keeping the row found meanwhile; a read that
 * fails is `failed`, which is not "gone": only a null answer is gone.
 */
export function useStoredSession(sessionId: string, refreshKey: string): StoredSession {
  const [found, setFound] = React.useState<Omit<StoredSession, 'retry'> & { sessionId: string }>({
    sessionId,
    row: null,
    olderId: null,
    newerId: null,
    done: false,
    failed: false,
  });
  const [nonce, setNonce] = React.useState(0);
  React.useEffect(() => {
    let live = true;
    api.agentAccess.getSession({ id: sessionId }).then(
      (detail) => {
        if (!live) return;
        setFound((f) => {
          const kept = f.sessionId === sessionId ? f : null;
          return detail
            ? { sessionId, row: detail.session, olderId: detail.olderId, newerId: detail.newerId, done: true, failed: false }
            : { sessionId, row: kept?.row ?? null, olderId: kept?.olderId ?? null, newerId: kept?.newerId ?? null, done: true, failed: false };
        });
      },
      (err: unknown) => {
        logFailure('finding an Agent session', err);
        if (live) setFound((f) => ({ ...(f.sessionId === sessionId ? f : { row: null, olderId: null, newerId: null }), sessionId, done: true, failed: true }));
      },
    );
    return () => {
      live = false;
    };
  }, [sessionId, refreshKey, nonce]);
  const retry = React.useCallback(() => {
    setFound({ sessionId, row: null, olderId: null, newerId: null, done: false, failed: false });
    setNonce((n) => n + 1);
  }, [sessionId]);
  return found.sessionId === sessionId
    ? { row: found.row, olderId: found.olderId, newerId: found.newerId, done: found.done, failed: found.failed, retry }
    : { row: null, olderId: null, newerId: null, done: false, failed: false, retry };
}
