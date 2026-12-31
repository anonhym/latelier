// Which modules a mutation run covers, and how they are split across runners.
// Pure, so it is tested without git or Stryker; run-mutation.mjs does the I/O.
import { posix } from 'node:path';

/** A change to any of these can move every score, so it runs the whole list. */
const HARNESS_FILES = ['vitest.stryker.config.ts', 'scripts/run-mutation.mjs', 'scripts/mutation-scope.mjs'];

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
  const harness = changes.find((c) => HARNESS_FILES.includes(c.path));
  if (harness) return { modules: mutate, reason: `${harness.path} changed` };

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

/**
 * Shard `index` (from 1) of `count`. The largest module goes first to the
 * lightest shard; `sizeOf` stands in for the mutant count, which only Stryker knows.
 */
export function shardModules(modules, index, count, sizeOf) {
  const shards = Array.from({ length: count }, () => ({ size: 0, modules: [] }));
  const sized = modules.map((path) => ({ path, size: sizeOf(path) }));
  sized.sort((a, b) => b.size - a.size || a.path.localeCompare(b.path));
  for (const { path, size } of sized) {
    const lightest = shards.reduce((min, s) => (s.size < min.size ? s : min), shards[0]);
    lightest.size += size;
    lightest.modules.push(path);
  }
  return shards[index - 1].modules;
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
