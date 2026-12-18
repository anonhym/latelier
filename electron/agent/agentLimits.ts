/**
 * The numbers X27 §6.4 gives an Agent about load, in a module of their own so
 * `errorMap.ts` (which words them) and `concurrency.ts` (which enforces them,
 * and imports `errorMap.ts`) can both read them without a cycle.
 */

/** Operations that run at once per Connection. */
export const MAX_RUNNING = 2;

/** Calls that may wait for a slot per Connection; the next one fails BUSY at once. */
export const MAX_WAITING = 16;

/** How long a queued call waits for a slot before it fails BUSY. */
export const MAX_QUEUE_WAIT_MS = 15_000;

/** How long opening a Connection's Agent client may take: server selection and the socket connect. */
export const AGENT_OPEN_TIMEOUT_MS = 5_000;

/** The most Query requests one session may have open at once (X28 §4.4). */
export const MAX_OPEN_QUERY_REQUESTS = 5;
