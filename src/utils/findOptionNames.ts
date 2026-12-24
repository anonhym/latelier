/**
 * The driver's `find` options. A second argument to `find` made only of these
 * is almost certainly options in the projection's place (W19 §2): the runner
 * refuses it and the editor marks it. A real projection rarely names only these.
 *
 * Runs in the script runner too, under Node's type stripping: no path aliases.
 */
export const FIND_OPTION_NAMES: ReadonlySet<string> = new Set([
  'allowDiskUse',
  'allowPartialResults',
  'awaitData',
  'batchSize',
  'collation',
  'comment',
  'explain',
  'hint',
  'let',
  'limit',
  'max',
  'maxAwaitTimeMS',
  'maxTimeMS',
  'min',
  'noCursorTimeout',
  'projection',
  'promoteBuffers',
  'promoteLongs',
  'promoteValues',
  'readConcern',
  'readPreference',
  'returnKey',
  'session',
  'showRecordId',
  'signal',
  'singleBatch',
  'skip',
  'sort',
  'tailable',
  'timeout',
  'timeoutMS',
]);

/** What both say about it. */
export function misplacedOptionsText(method: string, keys: readonly string[]): string {
  const form = `${method}(filter, {}, { ${keys.map((key) => `${key}: …`).join(', ')} })`;
  return `${method}'s second argument is the projection. Pass options third: ${form}`;
}
