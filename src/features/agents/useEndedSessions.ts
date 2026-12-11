import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentSessionRow } from '@shared/types';
import { ENDED_SHOWN } from './sidebarModel';
import { sessionCursor } from './sessionList';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

const PAGE = 20;
/** Live-set changes within this window are read together, once. */
export const ENDED_REFRESH_MS = 500;

/**
 * Reads an Agent's stored sessions until it has one more ended session than
 * the sidebar shows (which says whether Show all is needed), or the log runs
 * out. Ended sessions with no call are left out by the read. A short page is
 * not the end: only an empty page is.
 */
export async function readEndedSessions(tokenId: string): Promise<AgentSessionRow[]> {
  // By id, the later copy winning: a row whose key moved between two reads can come on a second page.
  const ended = new Map<string, AgentSessionRow>();
  let before: { key: string | number; id: string } | undefined;
  for (;;) {
    const page = await api.agentAccess.listSessions({ tokenId, includeEnded: true, hideEmpty: true, limit: PAGE, ...(before ? { before } : {}) });
    if (page.length === 0) return [...ended.values()];
    const last = page[page.length - 1]!;
    // A page that does not move past the last one would loop forever.
    if (before && last.id === before.id) return [...ended.values()];
    for (const row of page) if (row.endedAt !== null) ended.set(row.id, row);
    if (ended.size > ENDED_SHOWN) return [...ended.values()];
    before = sessionCursor(last, 'started');
  }
}

export interface EndedSessions {
  byToken: ReadonlyMap<string, AgentSessionRow[]>;
  /** Agents whose last read failed: what is shown for them is as old as the last good read, or empty. */
  failed: ReadonlySet<string>;
  /** Reads an Agent again, at once. */
  retry: (tokenId: string) => void;
}

/**
 * The ended sessions of each expanded Agent. An Agent is read when it is
 * first expanded, at once; after that only when its own live sessions
 * changed (`liveByToken`: the live ids of each Agent as one string), and
 * every change inside `ENDED_REFRESH_MS` of the first is read together, once,
 * and an Agent collapsed meanwhile is left out. A failed read is reported in
 * `failed` and `retry` reads it again.
 */
export function useEndedSessions(tokenIds: readonly string[], liveByToken: ReadonlyMap<string, string>): EndedSessions {
  const [byToken, setByToken] = React.useState<ReadonlyMap<string, AgentSessionRow[]>>(new Map());
  const [failed, setFailed] = React.useState<ReadonlySet<string>>(new Set());
  const idsKey = [...tokenIds].sort(compareCodeUnits).join('\u0000');
  const liveSig = [...liveByToken.entries()].map(([id, live]) => `${id}=${live}`).sort(compareCodeUnits).join('\u0000');
  const readOf = React.useRef(new Map<string, string>());
  const pending = React.useRef(new Set<string>());
  const timer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = React.useRef(true);
  const requestSeq = React.useRef(new Map<string, number>());

  const read = React.useCallback((id: string) => {
    const seq = (requestSeq.current.get(id) ?? 0) + 1;
    requestSeq.current.set(id, seq);
    readEndedSessions(id).then(
      (rows) => {
        // An older answer for an Agent read again since is dropped.
        if (!mounted.current || requestSeq.current.get(id) !== seq) return;
        setByToken((prev) => new Map(prev).set(id, rows));
        setFailed((prev) => (prev.has(id) ? new Set([...prev].filter((t) => t !== id)) : prev));
      },
      (err: unknown) => {
        logFailure('listing ended Agent sessions', err);
        if (!mounted.current || requestSeq.current.get(id) !== seq) return;
        setFailed((prev) => new Set(prev).add(id));
      },
    );
  }, []);

  const retry = React.useCallback((id: string) => read(id), [read]);

  React.useEffect(() => {
    const ids = idsKey === '' ? [] : idsKey.split('\u0000');
    const live = new Map(liveSig === '' ? [] : liveSig.split('\u0000').map((e): [string, string] => [e.slice(0, e.indexOf('=')), e.slice(e.indexOf('=') + 1)]));
    // An Agent collapsed since is read afresh when it is expanded again.
    for (const id of [...readOf.current.keys()]) {
      if (ids.includes(id)) continue;
      readOf.current.delete(id);
      // Collapsed before its change was read: it is read when expanded again, not now.
      pending.current.delete(id);
      // A read still out for it must not land: its answer would flash a Retry, or old rows, on the next expansion.
      requestSeq.current.set(id, (requestSeq.current.get(id) ?? 0) + 1);
      setFailed((prev) => (prev.has(id) ? new Set([...prev].filter((t) => t !== id)) : prev));
    }
    for (const id of ids) {
      const now = live.get(id) ?? '';
      const before = readOf.current.get(id);
      if (before === now) continue;
      readOf.current.set(id, now);
      if (before === undefined) {
        read(id);
        continue;
      }
      pending.current.add(id);
      if (timer.current === null) {
        timer.current = setTimeout(() => {
          timer.current = null;
          const batch = [...pending.current];
          pending.current.clear();
          for (const t of batch) read(t);
        }, ENDED_REFRESH_MS);
      }
    }
  }, [idsKey, liveSig, read]);

  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);

  return { byToken, failed, retry };
}
