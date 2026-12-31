import { describe, expect, it } from 'vitest';
// @ts-expect-error -- a plain Node script, with no type declarations
import { combinedScore, importedPaths, selectModules, shardModules } from '../../scripts/mutation-scope.mjs';

const config = { testRunner: 'vitest', mutate: ['src/a.ts', 'src/b.ts', 'electron/c.ts'] };

function select(changes: { path: string; removed: number }[], over: Record<string, unknown> = {}) {
  return selectModules({ config, baseConfig: config, changes, readSpec: () => '', ...over }).modules as string[];
}

describe('selectModules', () => {
  it('takes a changed module and leaves the others out', () => {
    expect(select([{ path: 'src/b.ts', removed: 0 }, { path: 'src/unlisted.ts', removed: 4 }])).toEqual(['src/b.ts']);
  });

  it('takes nothing for a change that reaches no listed module', () => {
    expect(select([{ path: 'package-lock.json', removed: 9 }])).toEqual([]);
  });

  it('takes a module the change adds to the list, even with its own file untouched', () => {
    expect(select([{ path: 'stryker.config.json', removed: 0 }], { baseConfig: { ...config, mutate: ['src/a.ts', 'electron/c.ts'] } })).toEqual(['src/b.ts']);
  });

  it('takes the modules a spec imports when the spec lost a line', () => {
    const readSpec = () => "import { a } from '@/a';\nimport { c } from '../../electron/c.ts';\n";
    expect(select([{ path: 'tests/unit/x.spec.ts', removed: 1 }], { readSpec })).toEqual(['src/a.ts', 'electron/c.ts']);
  });

  it('skips a spec that only gained lines: added tests cannot lower a score', () => {
    const readSpec = () => "import { a } from '@/a';\n";
    expect(select([{ path: 'tests/unit/x.spec.ts', removed: 0 }], { readSpec })).toEqual([]);
  });

  it.each(['tests/unit/long-name.spec.ts', 'tests/unit/nested/y.spec.ts'])('recognizes %s as a unit spec', (path) => {
    expect(select([{ path, removed: 1 }], { readSpec: () => "import { a } from '@/a';\n" })).toEqual(['src/a.ts']);
  });

  it.each(['old/tests/unit/x.spec.ts', 'tests/unit/x.spec.tsx', 'tests/unit/x.spec.ts.snap'])('does not take %s for a unit spec', (path) => {
    expect(select([{ path, removed: 1 }], { readSpec: () => "import { a } from '@/a';\n" })).toEqual([]);
  });

  it('drops only a trailing extension when it matches an import to a module', () => {
    const dotted = { ...config, mutate: ['src/a.tst.ts'] };
    const readSpec = () => "import { a } from '@/a.tst.ts';\n";
    expect(select([{ path: 'tests/unit/x.spec.ts', removed: 1 }], { config: dotted, baseConfig: dotted, readSpec })).toEqual(['src/a.tst.ts']);
    expect([...(importedPaths('tests/unit/x.spec.ts', readSpec()) as Set<string>)]).toEqual(['src/a.tst']);
  });

  it('says why it chose what it chose', () => {
    const reason = (changes: { path: string; removed: number }[], baseConfig: unknown = config) =>
      selectModules({ config, baseConfig, changes, readSpec: () => '' }).reason as string;
    expect(reason([])).toBe('modules this change touches');
    expect(reason([], null)).toBe('stryker.config.json changed');
    expect(reason([{ path: 'vitest.stryker.config.ts', removed: 0 }])).toBe('vitest.stryker.config.ts changed');
  });

  it('skips component and integration specs, which Stryker does not run', () => {
    const readSpec = () => "import { a } from '@/a';\n";
    expect(select([{ path: 'tests/component/x.spec.tsx', removed: 5 }, { path: 'tests/integration/x.spec.ts', removed: 5 }], { readSpec })).toEqual([]);
  });

  it.each(['vitest.stryker.config.ts', 'scripts/run-mutation.mjs', 'scripts/mutation-scope.mjs'])('takes everything when %s changed', (path) => {
    expect(select([{ path, removed: 0 }])).toEqual(config.mutate);
  });

  it('takes everything when a Stryker option other than the list changed', () => {
    expect(select([], { baseConfig: { ...config, testRunner: 'jest' } })).toEqual(config.mutate);
  });

  it('takes everything when the base has no Stryker config', () => {
    expect(select([], { baseConfig: null })).toEqual(config.mutate);
  });
});

describe('importedPaths', () => {
  it('resolves aliases, relative paths, dynamic imports and mocks, and ignores packages', () => {
    const source = [
      "import { x } from '@/utils/x';",
      "import '../../electron/side.js';",
      "const y = await import('../../src/y.ts');",
      "vi.mock('@/z');",
      "import { ObjectId } from 'bson';",
      "import type { T } from '@shared/ipc';",
    ].join('\n');
    const byName = (a: string, b: string) => a.localeCompare(b);
    expect([...(importedPaths('tests/unit/s.spec.ts', source) as Set<string>)].sort(byName)).toEqual(['electron/side', 'src/utils/x', 'src/y', 'src/z']);
  });
});

describe('shardModules', () => {
  const sizes: Record<string, number> = { a: 100, b: 60, c: 50, d: 5, e: 1 };
  const modules = Object.keys(sizes);
  const shard = (i: number, n: number) => shardModules(modules, i, n, (m: string) => sizes[m]) as string[];

  it('puts every module in exactly one shard', () => {
    const all = [1, 2, 3].flatMap((i) => shard(i, 3));
    expect(all).toHaveLength(modules.length);
    expect(new Set(all)).toEqual(new Set(modules));
  });

  it('balances by size, not by count', () => {
    expect(shard(1, 2)).toEqual(['a', 'd', 'e']);
    expect(shard(2, 2)).toEqual(['b', 'c']);
  });

  it('gives the same split whatever order the modules are listed in', () => {
    const reversed = [...modules].reverse();
    expect(shardModules(reversed, 1, 2, (m: string) => sizes[m])).toEqual(['a', 'd', 'e']);
    expect(shardModules(['c', 'a', 'b'], 1, 1, () => 7)).toEqual(['a', 'b', 'c']);
  });

  it('leaves a shard empty when there are fewer modules than shards', () => {
    expect(shard(6, 6)).toEqual([]);
  });
});

describe('combinedScore', () => {
  const report = (...statuses: string[]) => ({ files: { f: { mutants: statuses.map((status) => ({ status })) } } });

  it('adds the reports up, counting timeouts as caught and uncovered mutants as missed', () => {
    expect(combinedScore([report('Killed', 'Timeout', 'Survived'), report('Killed', 'NoCoverage')])).toEqual({
      counts: { Killed: 2, Timeout: 1, Survived: 1, NoCoverage: 1 },
      score: 60,
    });
  });

  it('leaves ignored and invalid mutants out of the score', () => {
    expect(combinedScore([report('Killed', 'Ignored', 'CompileError', 'RuntimeError')]).score).toBe(100);
  });

  it('passes a run with nothing to score', () => {
    expect(combinedScore([]).score).toBe(100);
  });
});
