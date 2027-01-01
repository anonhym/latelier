// Which modules a mutation run covers, and the score over its reports.
// Pure, so it is tested without git or Stryker; run-mutation.mjs does the I/O.
import { posix } from 'node:path';

/** How every mutant is tested, so a change to it can move every score and runs the whole list. */
const VITEST_CONFIG = 'vitest.stryker.config.ts';

const SPEC = /^tests\/unit\/.+\.spec\.ts$/;
const IMPORT = /(?:from|import\(|import|mock\()\s*['"]([^'"\n]+)['"]/g;

/** Repository paths, without extension, that a spec imports directly. */
export function importedPaths(specPath, source) {
  const found = new Set();
  for (const [, id] of source.matchAll(IMPORT)) {
    let path = null;
    if (id.startsWith('.')) path = posix.join(posix.dirname(specPath), id);
    else if (id.startsWith('@/')) path = `src/${id.slice(2)}`;
    if (path) found.add(path.replace(/\.(?:ts|js)$/, ''));
  }
  return found;
}

const withoutMutate = (config) => JSON.stringify({ ...config, mutate: undefined });

/**
 * The entries of `config.mutate` a change has to answer for:
 *  - the module itself changed, or was only now added to the list;
 *  - a unit spec that imports it lost or changed a line, which can weaken a
 *    test. A spec that only gained lines cannot lower a score, so it is skipped.
 *
 * `changes` is `{ path, removed }[]`, `removed` being the count of deleted
 * lines. `readSpec(path)` returns the spec's text before and after the change,
 * so an import the change deleted still counts.
 */
export function selectModules({ config, baseConfig, changes, readSpec }) {
  const { mutate } = config;
  if (!baseConfig || withoutMutate(config) !== withoutMutate(baseConfig)) return { modules: mutate, reason: 'stryker.config.json changed' };
  if (changes.some((c) => c.path === VITEST_CONFIG)) return { modules: mutate, reason: `${VITEST_CONFIG} changed` };

  const changed = new Set(changes.map((c) => c.path));
  const before = new Set(baseConfig.mutate);
  const imported = new Set();
  for (const { path, removed } of changes) {
    if (!SPEC.test(path) || removed === 0) continue;
    for (const p of importedPaths(path, readSpec(path))) imported.add(p);
  }
  const modules = mutate.filter((m) => changed.has(m) || !before.has(m) || imported.has(m.replace(/\.ts$/, '')));
  return { modules, reason: 'modules this change touches' };
}

/** Combined score of Stryker JSON reports, on Stryker's own definition of the mutation score. */
export function combinedScore(reports) {
  const counts = {};
  for (const report of reports) {
    for (const file of Object.values(report.files)) {
      for (const { status } of file.mutants) counts[status] = (counts[status] ?? 0) + 1;
    }
  }
  const detected = (counts.Killed ?? 0) + (counts.Timeout ?? 0);
  const valid = detected + (counts.Survived ?? 0) + (counts.NoCoverage ?? 0);
  return { counts, score: valid === 0 ? 100 : (100 * detected) / valid };
}
