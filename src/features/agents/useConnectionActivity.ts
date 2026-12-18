import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import type { AgentCallSummary } from '@shared/types';
import { USED_NOW_WINDOW_MS, foldActivity, markFailed, markRead, type ConnectionActivity } from './homeModel';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

const PAGE = 50;

/**
 * One Connection's recent Agent Read Log: the newest row (its last call) and
 * every row inside the "used now" window. Reads page after page while the
 * rows are still inside the window; only an empty page, or a row past it,
 * ends the read. A short page is not the end.
 */
export async function readRecentCalls(connectionId: string, now: number): Promise<AgentCallSummary[]> {
  const out: AgentCallSummary[] = [];
  const cutoff = now - USED_NOW_WINDOW_MS;
  let before: { ts: string; id: string } | undefined;
  for (;;) {
    const page = await api.agentAccess.listCalls({ connectionId, outcome: 'all', fields: 'summary', limit: PAGE, ...(before ? { before } : {}) });
    if (page.length === 0) return out;
    const last = page[page.length - 1]!;
    // A page that does not move past the last one would loop forever.
    if (before && last.id === before.id) return out;
    out.push(...page);
    if (new Date(last.ts).getTime() < cutoff) return out;
    before = { ts: last.ts, id: last.id };
  }
}

/**
 * Last Agent call and recent callers per Connection (X30 §5.1), derived in
 * the renderer from `list-calls` and kept current by `call-event`. Held above
 * the Agents tab for the run: each Connection's log is read once, the first
 * time `active` is true with it listed, and new calls are folded in as they
 * come, so Home never re-reads on mount. A read that fails is kept as a
 * failed record, so Home says "could not read" rather than "never", and
 * `retry` reads that Connection again.
 */
export function useConnectionActivity(
  connectionIds: readonly string[],
  active: boolean,
): { activity: ReadonlyMap<string, ConnectionActivity>; retry: (connectionId: string) => void } {
  const [activity, setActivity] = React.useState<ReadonlyMap<string, ConnectionActivity>>(new Map());
  const read = React.useRef(new Set<string>());
  const idsKey = [...connectionIds].sort(compareCodeUnits).join('\u0000');

  // Connections whose read is out: a Retry pressed twice is one read, and the failed record stays until the read answers.
  const inFlight = React.useRef(new Set<string>());
  const readOne = React.useCallback((id: string, now: number) => {
    if (inFlight.current.has(id)) return;
    inFlight.current.add(id);
    read.current.add(id);
    readRecentCalls(id, now)
      .then(
        (rows) => setActivity((prev) => foldActivity(rows, markRead(prev, id))),
        (err: unknown) => {
          logFailure('reading recent Agent calls', err);
          setActivity((prev) => markFailed(prev, id));
        },
      )
      .finally(() => inFlight.current.delete(id));
  }, []);

  React.useEffect(() => {
    if (!active) return;
    const now = Date.now();
    for (const id of idsKey === '' ? [] : idsKey.split('\u0000')) {
      if (!read.current.has(id)) readOne(id, now);
    }
  }, [idsKey, active, readOne]);

  React.useEffect(() => {
    if (!active) return undefined;
    try {
      return api.agentAccess.onCall((row) => setActivity((prev) => foldActivity([row], prev)));
    } catch (err) {
      logFailure('subscribing to Agent calls', err);
      return undefined;
    }
  }, [active]);

  const retry = React.useCallback((id: string) => readOne(id, Date.now()), [readOne]);
  return { activity, retry };
}
