// The mutation gate.
//
//   npm run test:mutation                         modules this branch touches, against origin/main
//   npm run test:mutation -- --base=origin/<base> the same, against a feature base branch
//   npm run test:mutation -- --all                every module in stryker.config.json
//   npm run test:mutation -- --shard=1/4          one slice of either
//   npm run test:mutation -- --list               print the selection and stop
//
// Uncommitted and untracked files count as part of the change. The whole list
// takes about an hour on 4 cores, so CI runs it weekly on several runners
// (.github/workflows/mutation.yml) and a change answers for its own modules.
//
// Stryker runs in batches: every spec that reaches a mutated module is loaded
// with the instrumented code, so one run over the full list is far slower than
// the same modules in groups.
import { spawnSync, execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { combinedScore, selectModules, shardModules } from './mutation-scope.mjs';

const BATCH = 20;
process.chdir(resolve(dirname(fileURLToPath(import.meta.url)), '..'));

function fail(message, code = 2) {
  console.error(`[mutation] ${message}`);
  process.exit(code);
}

const options = { base: 'origin/main', shard: '1/1', all: false, list: false };
for (const arg of process.argv.slice(2)) {
  const [, name, value] = /^--(base|shard)=(.+)$/.exec(arg) ?? [];
  if (name) options[name] = value;
  else if (arg === '--all' || arg === '--list') options[arg.slice(2)] = true;
  else fail(`unknown argument ${arg}`);
}
const [index, count] = options.shard.split('/').map(Number);
if (!(Number.isInteger(index) && Number.isInteger(count) && index >= 1 && index <= count)) fail(`bad --shard=${options.shard}, expected i/n`);

// The usual install locations rather than a lookup on PATH, where a writable
// directory ahead of the real one could supply another `git` (SonarCloud S4036).
const GIT_PATHS = ['/usr/bin/git', '/opt/homebrew/bin/git', '/usr/local/bin/git', String.raw`C:\Program Files\Git\cmd\git.exe`];
const gitPath = GIT_PATHS.find((path) => existsSync(path));
const git = (...args) => execFileSync(gitPath, args, { encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'] });
const readOr = (read) => {
  try {
    return read();
  } catch {
    return null; // absent on that side of the change
  }
};

function changedModules(config) {
  if (!gitPath) fail(`git is in none of ${GIT_PATHS.join(', ')}. Add its path to GIT_PATHS, or pass --all.`);
  let base;
  try {
    base = git('merge-base', options.base, 'HEAD').trim();
  } catch (e) {
    fail(`cannot compare with ${options.base}: ${String(e.stderr ?? e).trim()}\nFetch it, or pass --base=<ref> or --all.`);
  }
  const atBase = (path) => readOr(() => git('show', `${base}:${path}`));
  const changes = git('diff', '--numstat', '--no-renames', '-z', base).split('\0').filter(Boolean).map((line) => {
    const [, removed, path] = line.split('\t');
    return { path, removed: Number(removed) || 0 };
  });
  for (const path of git('ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean)) changes.push({ path, removed: 0 });
  return selectModules({
    config,
    baseConfig: JSON.parse(atBase('stryker.config.json') ?? 'null'),
    changes,
    readSpec: (path) => `${atBase(path) ?? ''}\n${readOr(() => readFileSync(path, 'utf8')) ?? ''}`,
  });
}

const config = JSON.parse(readFileSync('stryker.config.json', 'utf8'));
const { modules: selected, reason } = options.all ? { modules: config.mutate, reason: '--all' } : changedModules(config);
const missing = selected.filter((m) => !existsSync(m));
if (missing.length > 0) fail(`stryker.config.json lists files that do not exist: ${missing.join(', ')}`);

const modules = shardModules(selected, index, count, (path) => readFileSync(path, 'utf8').split('\n').length);
console.log(`[mutation] ${selected.length} of ${config.mutate.length} modules (${reason}); shard ${options.shard} takes ${modules.length}`);
for (const m of modules) console.log(`  ${m}`);
if (options.list || modules.length === 0) process.exit(0);

// Unit specs that import `electron` only need the package to load, not the binary.
const env = { ...process.env };
if (!existsSync('node_modules/electron/path.txt')) env.ELECTRON_OVERRIDE_DIST_PATH ??= '/nonexistent';

const manifest = createRequire(import.meta.url).resolve('@stryker-mutator/core/package.json');
const bin = join(dirname(manifest), JSON.parse(readFileSync(manifest, 'utf8')).bin.stryker);
const out = resolve('reports/mutation');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const reports = [];
const batches = Math.ceil(modules.length / BATCH);
for (let n = 1; n <= batches; n++) {
  const fileName = join(out, `batch-${n}.json`);
  const configFile = join(out, `batch-${n}.config.json`);
  writeFileSync(configFile, JSON.stringify({
    ...config,
    mutate: modules.slice((n - 1) * BATCH, n * BATCH),
    reporters: ['json', 'html', 'clear-text'],
    jsonReporter: { fileName },
    htmlReporter: { fileName: join(out, `batch-${n}.html`) },
    // The threshold is on the combined score below, not on one batch.
    thresholds: { ...config.thresholds, break: null },
  }));
  const started = Date.now();
  const { status } = spawnSync(process.execPath, [bin, 'run', configFile], { stdio: 'inherit', env });
  if (status !== 0 || !existsSync(fileName)) fail(`batch ${n}/${batches} did not finish (exit ${status})`, 1);
  reports.push(JSON.parse(readFileSync(fileName, 'utf8')));
  console.log(`[mutation] batch ${n}/${batches} done in ${Math.round((Date.now() - started) / 1000)}s`);
}

const { counts, score } = combinedScore(reports);
const passed = score >= config.thresholds.break;
console.log(`[mutation] score ${score.toFixed(2)} over ${modules.length} modules, ${JSON.stringify(counts)}; needs ${config.thresholds.break}: ${passed ? 'passed' : 'FAILED'}`);
process.exit(passed ? 0 : 1);
