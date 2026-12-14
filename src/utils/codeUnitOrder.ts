/**
 * Code-unit order for ids, keys and ISO timestamps, as SQLite's BINARY
 * collation orders them in main. `localeCompare` would put a capital, a
 * hyphen or an accent elsewhere, so a renderer list and a paged read would
 * disagree on ties. Not for names a person reads: those sort by locale.
 */
export function compareCodeUnits(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
