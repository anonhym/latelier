import { OPERATORS, type OperatorClass } from '../../features/fieldSuggestions/operators';
import { nearestName } from '../../utils/nearestName';

/**
 * The one hint line under a failed query (W06 §8.15), chosen by what failed.
 * The message itself is shown without its internal code; this adds what to do
 * about it when the app can tell.
 */

/** The classes a filter can hold: a stage or an accumulator is never what a find meant. */
const FILTER_CLASSES: ReadonlySet<OperatorClass> = new Set([
  'query',
  'logical',
  'element',
  'evaluation',
  'array',
  'geo',
]);
const KNOWN = new Set(OPERATORS.map((op) => op.name));
const FILTER_OPERATORS = [...new Set(OPERATORS.filter((op) => FILTER_CLASSES.has(op.class)).map((op) => op.name))];

/**
 * The real filter operator closest to a mistyped one, or null. An operator that
 * exists is not a typo, whatever sits near it: `$gt` in the wrong place must
 * not be answered with `$gte`.
 */
export function nearestOperator(name: string): string | null {
  return KNOWN.has(name) ? null : nearestName(name, FILTER_OPERATORS);
}

/** What to do about a failed query, or null when the message is all there is to say. */
export function errorHint(error: { code: string; message: string }): string | null {
  const { message } = error;
  if (/unknown (top level )?operator/i.test(message)) {
    const typed = /\$\w+/.exec(message)?.[0];
    const nearest = typed === undefined ? null : nearestOperator(typed);
    return nearest === null ? null : `Did you mean ${nearest}?`;
  }
  const lower = message.toLowerCase();
  if (lower.includes('econnrefused') || lower.includes('connection refused')) return 'The server is not reachable.';
  // The driver's socket timeout reads "connection 3 to host:27017 timed out".
  // A find waits past its own time limit for an answer (X01 §4), so a socket that
  // still times out means the server went silent. `TIMEOUT` is server selection
  // or that limit, and its message says so.
  if (error.code !== 'TIMEOUT' && lower.includes('timed out') && (lower.includes('socket') || lower.includes('connection'))) {
    return 'The server stopped answering. Check the network, then run again.';
  }
  return null;
}
