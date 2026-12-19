/**
 * What an Agent is told about a database error, written by the app (X27 §17.2).
 * The table is keyed by the server's numeric code, so nothing in a hint comes
 * from the server's reply: a driver's own message can echo values, namespaces
 * and hosts. The one exception sits beside the hint, not in it: an unknown
 * operator or stage the Agent itself sent is named (`misspeltOperator.ts`).
 */

const SYNTAX = "The server rejected the query's syntax: check operator names and value types.";
const PROJECTION =
  'A projection cannot mix inclusion and exclusion (except _id), and two of its paths may not overlap.';

const HINTS: ReadonlyMap<number, string> = new Map<number, string>([
  [2, SYNTAX], // BadValue
  [9, SYNTAX], // FailedToParse
  [13, "The Connection's database user lacks permission on this namespace."], // Unauthorized
  [26, 'The namespace does not exist; list_collections shows those that do.'], // NamespaceNotFound
  [166, 'This is a view, and this operation does not apply to views.'], // CommandNotSupportedOnView
  [168, 'An operator is unknown to this server version.'], // InvalidPipelineOperator
  [
    292, // QueryExceededMemoryLimitNoDiskUseAllowed
    'Agent reads cannot spill to disk (allowDiskUse is off). Sort on an indexed field, or $match and $limit before $sort or $group.',
  ],
  [31249, PROJECTION], // path collision in a projection
  [31254, PROJECTION], // inclusion mixed with exclusion in a projection
  [40324, 'This stage is unknown to this server version: $setWindowFields needs 5.0, $densify and $fill 5.1.'], // unrecognised stage
]);

/** The hint for a server error code, or null when the app has none. */
export function hintFor(code: number): string | null {
  return HINTS.get(code) ?? null;
}

/** A server code name is shown only when it is a plain identifier. */
const CODE_NAME = /^[A-Za-z0-9]{1,64}$/;

/** `value` when it is a code name safe to repeat to an Agent, else undefined. */
export function safeCodeName(value: unknown): string | undefined {
  return typeof value === 'string' && CODE_NAME.test(value) ? value : undefined;
}
