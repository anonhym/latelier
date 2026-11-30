# A real PostgreSQL for tests without Docker

Research for issue #875 (map: #872). Date of research: 2026-11-30. Host of the probes: macOS 27 arm64, Node v24.12.0, `pg` 8.23.1. Linux checks ran in `node:24-slim` containers (arm64 native, x86_64 under emulation).

## Recommendation

1. **Use `embedded-postgres` for integration and e2e tests.** It starts a real, unmodified PostgreSQL server (separate OS process, real TCP, real backends), which is the only candidate here that behaves like the server a user connects to. Every behavior the app needs passed on it (table below).
2. **Do not use PGlite as the test server.** It is a single backend: two client connections shared one backend pid, and query cancellation does not work (`pg_cancel_backend` returned `false`; a wire `CancelRequest` is read and dropped by the socket server). The app's cancel feature cannot be tested against it. No release I probed (0.3.16 through 0.6.1) carries PostgreSQL 14: they report 17.5, 18.7 and 19.0.
3. **testcontainers stays optional**, for an e2e path where someone wants an exact upstream image (`postgres:14-alpine`). It needs a Docker-compatible socket on the machine, so it cannot be the default under the "no Docker" constraint.
4. **Shape that fits this repo**: one cluster per run started from a vitest `globalSetup` (same pattern as `tests/helpers/mongoGlobalSetup.ts`), `inject('pgPort')` in files, one database per test file (`create database file_N`). Probe: 8 databases created and used in parallel took 338 ms.
5. **Install-time gotchas to design for**: CI runs `npm ci --ignore-scripts`; on Linux that makes `embedded-postgres` throw `Missing symlink "native/lib/libecpg.so"` unless the constructor gets `autoRehydrateSymlinks: true` (verified fixed in a container). Version is chosen by npm package version, one major per package; two majors side by side via npm aliases worked (probe below). Server majors 14 through 19 are published; the `latest` dist-tag is `19.0.0-beta.20`, so pin an exact version (for example `17.12.0-beta.19`), do not take `latest`.

## Comparison

| Need | `embedded-postgres` | PGlite + `pglite-socket` | testcontainers |
|---|---|---|---|
| What runs | real `postgres` binary, child process | PostgreSQL compiled to WASM, in the Node process | real server in a container |
| Docker needed | no | no | yes (a Docker-compatible runtime) |
| TCP + normal `pg` driver | yes, verified | yes via `pglite-socket`, verified, no SSL | yes, verified |
| Multiple real connections | yes (`max_connections` 100, distinct backends) | no: one backend, multiplexed; same pid for 2 clients; a client's open transaction blocks the other's queries | yes |
| `EXPLAIN (FORMAT JSON)`, `ANALYZE, BUFFERS` | yes | yes | yes (same server) |
| Cancel (`pg_cancel_backend`, wire CancelRequest) | yes, SQLSTATE 57014 after 306 ms | no, still running at 5 s, `pg_cancel_backend` returned `false` | yes (real server) |
| Prepared statement Describe (param OIDs 23, 25) | yes | yes | yes |
| Extensions | contrib set (pg_trgm, hstore, citext, pgcrypto, uuid-ossp, pg_stat_statements, ...); no postgis, no pgvector | contrib subset as separate bundles, each registered in `extensions` (pg_stat_statements included, re-probed OK); no postgis/pgvector | whatever the image has (postgis/pgvector images exist) |
| Majors | 14.25, 15.20, 16.16, 17.12, 18.7, 19.0 | 17.5 (0.3.16, 0.4.5), 18.7 (0.5.17), 19.0 (0.6.1); 14 in none of those | any Docker Hub tag |
| Startup (probe) | cold first run 2.5 to 2.9 s (initdb), warm 0.45 to 0.55 s | 0.43 to 0.65 s | 6.8 to 7.2 s with image pull, 1.5 to 2.2 s warm |
| Linux CI (GitHub Actions) | yes, verified in a Linux container, needs the symlink fix | pure JS/WASM, no platform step | Docker on ubuntu-latest not verified here |
| macOS arm64 contributor | yes, verified | yes, verified | needs Docker Desktop/Colima/Rancher |

## What the app needs, probe by probe

Probe scripts live outside the repo, in the session scratchpad (`probe-ep.mjs`, `probe-pglite.mjs`, `probe-par.mjs`, `probe-tc.mjs`). Nothing was installed into the repo.

### embedded-postgres 17.12.0-beta.19 (macOS arm64)

```
initdb 2920 ms        (cold, first run: binaries scanned by macOS on first exec)
start 2950 ms         (cumulative from t0; start() itself about 30 ms)
connect 2967 ms
PostgreSQL 17.12 on aarch64-apple-darwin24.6.0 ... server_version_num 170012
explain json [{"Plan":{"Node Type":"Result", ...      EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ok
ext pg_trgm / hstore / citext / pgcrypto / uuid-ossp / pg_stat_statements OK
ext postgis, vector: "extension ... is not available"
pg_cancel_backend result: error:canceling statement due to user request code=57014 306 ms
wire CancelRequest: error:canceling statement due to user request code=57014 306 ms
prepared [ { a: 1, b: 'x' } ] [ 23, 25 ]
stop 44 ms
-- second run, warm: initdb 444 ms, start 474 ms (cumulative), connect 489 ms, whole script 1218 ms
```

The 14.25.0-beta.19 run gave the same results (initdb 2518 ms cold; `server_version_num 140025`).

Parallelism probe (17.12): one shared cluster ready in 551 ms; `max_connections` 100; 8 per-file databases created and exercised in 338 ms (the `create database` statements went through one admin client and so queued; only the per-database work was concurrent); 4 extra clusters (initdb + start) in parallel in 740 ms. So both "one cluster, database per file" and "cluster per worker" are cheap.

Linux probe (`node:24-slim`, user `node`, `npm i --ignore-scripts`):

```
Error: Missing symlink "native/lib/libecpg.so". The install script for @embedded-postgres/linux-arm64 may not have run.
```

With `autoRehydrateSymlinks: true`: `PostgreSQL 17.12 on aarch64-unknown-linux-gnu`, initdb 590 ms, all probes pass. The same run on `--platform linux/amd64` printed `x86_64-pc-linux-gnu` and passed the same probes (timings there are emulated, ignore them). On macOS arm64 `pg-symlinks.json` is `[]`, so `--ignore-scripts` is harmless there; on Linux it lists 14 symlinks.

Multiple majors in one install (npm aliases `embedded-postgres-14@npm:embedded-postgres@14.25.0-beta.19` and `embedded-postgres-17@npm:...@17.12.0-beta.19`): started both, `show server_version` returned `14.25` and `17.12`.

Provenance and behavior, from source:
- Binaries are the zonky Maven jars: `packages/downloader/src/index.ts` line 118 builds `https://repo1.maven.org/maven2/io/zonky/test/postgres/embedded-postgres-binaries-...` (repo `leinelissen/embedded-postgres`, HEAD 5bff052, 2026-11-23). They ship inside per-platform npm packages (`@embedded-postgres/<os>-<arch>`), so no first-use download, unlike `mongodb-memory-server`. Sizes on disk: darwin-arm64 278 MB (14.25), 298 MB (17.12), 340 MB (19.0); unpacked linux packages about 58 MB (linux-x64 / linux-arm64).
- Its README lists the matrix 14.25.0, 15.20.0, 16.16.0, 17.12.0, 18.7.0, 19.0.0 across darwin x64/arm64, windows x64, linux x64/arm/arm64/ia32/ppc64 (README "PostgresQL Versions"). Its own CI matrix is ubuntu-latest, windows-latest, macos-latest (`.github/workflows/test.yml` lines 11 to 13).
- It spawns `postgres -p <port>` and resolves `start()` when the log shows "database system is ready to accept connections" (`dist/index.js`, lines 210 to 223 in the installed 17.12.0-beta.19 build); `initdb` gets `--auth` and a password file. It refuses to run as root (README `createPostgresUser`), so a root-only container needs that option.
- README note: the postinstall script hydrates symlinks because npm tarballs cannot carry them; `autoRehydrateSymlinks: true` recreates them on demand.
- PostgreSQL 14 reached its final release on 2026-11-12 and is marked unsupported at https://www.postgresql.org/support/versioning/ (current minors 14.25, 15.20, 16.16, 17.12, 18.7, 19.0 released 2026-11-19). The package still publishes 14.25.

### PGlite 0.6.1 with `@electric-sql/pglite-socket` 0.3.1 (macOS arm64)

```
PGlite.create 654 ms ; socket server up 658 ms ; connect 661 ms
PostgreSQL 19.0 (PGlite 0.6.1) on wasm32-unknown-emscripten ... 32-bit
explain json ok ; explain analyze ok ; prepared [23, 25] ok
ext pg_trgm, hstore, citext, pgcrypto, uuid-ossp OK (loaded as JS bundles from @electric-sql/pglite/contrib/*)
ext postgis, vector: "is not available"
ext pg_stat_statements: "is not available" in that run only because I had not registered the bundle; re-probe with `import { pg_stat_statements } from '@electric-sql/pglite/contrib/pg_stat_statements'` passed to `extensions` gave `create extension` OK
c in txn; c2 select while c in txn: TIMEOUT after 4 s   (a normal server returns 0 immediately)
backend pids 42 42                                         (two connections, one backend)
pg_cancel_backend result: STILL RUNNING after 5s ... returned { pg_cancel_backend: false }
wire CancelRequest: STILL RUNNING after 5s
```

Versions by release, from `show server_version` on a fresh `PGlite.create()`: 0.3.16 and 0.4.5 report 17.5, 0.5.17 reports 18.7, 0.6.1 reports 19.0. I did not probe 0.2.x or older.

Source evidence (`electric-sql/pglite`, HEAD c6f5a89):
- `packages/pglite-socket/src/index.ts` lines 359 to 373: "PGlite has no backend process to signal, so we consume the message and silently drop it", log line "CancelRequest received, ignoring (not supported)".
- Same file, lines 4 to 90: a single global `QueryQueueManager` serializes all handlers' queries through the one `PGlite` instance, and while `db.isInTransaction()` it only serves the handler that owns the transaction. That is the multiplexer the README describes ("not all cases might be covered", `packages/pglite-socket/README.md`, Limitations); `--max-connections` defaults to 1; SSL is not supported.
- `packages/pglite/README.md` line 126: "PGlite is single user/connection", built on PostgreSQL single-user mode because WASM cannot fork.

Consequence for this app: cancellation, concurrent sessions, per-connection transaction isolation and anything driven by `pg_stat_activity` cannot be tested honestly against it. A test that passes there says little about a real server. PGlite remains fine for pure in-process unit tests of SQL text (parse, format, plan shape), and has no platform install step, but that is not what #875 asks for.

### testcontainers (`@testcontainers/postgresql` 12.2.2) with Rancher Desktop Docker 29.1.3

```
cold (image pull included): postgres:14-alpine 6779 ms (14.25), postgres:17-alpine 7167 ms (17.12)
warm:                       postgres:14-alpine 1506 ms,          postgres:17-alpine 2224 ms
```

Docs (https://node.testcontainers.org/supported-container-runtimes/): Docker, Podman, Colima and Rancher Desktop are the supported runtimes, the latter three by pointing `DOCKER_HOST` at their socket; the page says nothing about GitHub Actions. The module page (https://node.testcontainers.org/modules/postgresql/) has you pass any Docker Hub image tag to `new PostgreSqlContainer(image)` and connect with `getConnectionUri()`. Everything about the server itself is real because it is the upstream image; the cost is that a contributor needs a container runtime, which the constraint rules out for `npm ci && npm test`. GitHub's macOS hosted runners are the other limit; I did not verify their Docker availability, so a macOS CI job should not depend on this path.

## Fit with the repo

- Today the integration project starts one shared mongod in `tests/helpers/mongoGlobalSetup.ts` and files `inject('mongoUri')` (`tests/helpers/mongo.ts`). A `pgGlobalSetup.ts` mirroring it, plus a `pgPort` entry in `ProvidedContext`, is the direct equivalent.
- CI installs with `npm ci --ignore-scripts` and runs `node node_modules/mongodb-memory-server/postinstall.js` to pre-download mongod (`.github/workflows/ci.yml`, "Download mongod" step). Nothing equivalent is needed for embedded-postgres (binaries ship in the package), but `autoRehydrateSymlinks: true` is mandatory on the Linux runner, or add `npm rebuild @embedded-postgres/linux-x64`.
- Windows CI exists only for the Agent Bridge job (`bridge-windows`); it does not run the vitest suites, so embedded-postgres's Windows support is not on the critical path.
- The `ubuntu-latest` and `macos-latest` (arm64) runners are what `embedded-postgres` itself tests on; I could not run GitHub Actions from here.

## Open uncertainties

- GitHub Actions itself was not run. Linux evidence is Docker `node:24-slim` (arm64 native; x86_64 under QEMU, correctness only, not timing). A real `ubuntu-latest` run is still owed.
- The cold-start gap (2.5 to 2.9 s vs 0.45 s warm) is my reading of macOS first-exec scanning of the unpacked binaries. I did not isolate the cause (for example by comparing a re-copied binary directory).
- `latest` on npm is a `19.0.0-beta.*` build; the `-beta.N` suffix is the packaging revision, not a PostgreSQL pre-release (the server printed `17.12`, `14.25`). I did not find the maintainers' statement on what the suffix means.
- Maintenance risk of `embedded-postgres`: single-maintainer wrapper over zonky binaries (README credits both). Last commit seen 2026-11-23; I did not assess issue backlog or bus factor.
- Docker availability on GitHub's macOS hosted runners and on ubuntu-latest was not checked against actions/runner-images.
- Memory footprint and per-cluster resource use under a full parallel vitest run were not measured; only the 4-cluster and 8-database probes above.
- PGlite versions before 0.3.x (which PostgreSQL major they carry) were not probed; the claim "never 14" rests on the releases I listed.
- Extensions beyond contrib (postgis, pgvector) are absent in both no-Docker candidates; if the app ever needs them in tests, that case falls to testcontainers.
- Not probed: SSL/TLS, `scram-sha-256` vs `trust` auth paths, SSH-tunnel connections, `COPY` streaming, and behavior with the `postgres` (porsager) driver; only `pg` 8.23.1 was used.
