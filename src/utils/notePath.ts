/**
 * A sampled path as a Note names it. A sample may mark an array level with
 * `[]` (`items[].sku`, `items.[].sku`); a Note's path names no array level.
 * Shared by the workspace and by the Agent tools, so both match a Note to a
 * sampled field the same way.
 */
export function normalizeSamplePath(sampledPath: string): string {
  return sampledPath
    .split('.')
    .map((segment) => segment.replaceAll('[]', ''))
    .filter((segment) => segment !== '')
    .join('.');
}

export function samplePathMatches(notePath: string, sampledPath: string): boolean {
  return notePath === normalizeSamplePath(sampledPath);
}
