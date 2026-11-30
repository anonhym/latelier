# Read-only enforcement on PostgreSQL

Research for issue #876 (ADR 0005: a Read-Only Connection is enforced in the main process, never only hidden in the UI). Branch `research/postgres-read-only`, never merged. Probes ran on 2026-11-30 against throwaway servers in a scratch directory outside the repo (`embedded-postgres` binaries + `pg` 8.x installed there only; macOS arm64; no Docker). Servers: 14.25, 15.20, 16.16, 17.12, 18.7 and 19.0 (each reports that number in `server_version`; the `-beta.NN` in the npm package versions is the package's own tag, not the PostgreSQL release stage). Every probe below ran as written; "unchanged/CHANGED" means a separate admin connection compared the database (table rows, sequence, large objects, new tables, replication slots, files in `/tmp`) before and after.

## Recommendation: a layered design

No single PostgreSQL mechanism is a guarantee. The read-only transaction is the strongest per-statement guard, but it is a "high-level notion" the docs themselves say does not stop all writes to disk, and it can be switched off by the client. Use all of these, in this order of importance:

1. **Front gate in main (libpg_query WASM, already researched in `research/sql-parser`).** Parse the user's text; accept exactly one statement; allowlist the top-level node (`SelectStmt` without `INTO`/locking clause, `ExplainStmt` without `ANALYZE`, `VariableShowStmt`); reject any `INSERT`/`UPDATE`/`DELETE`/`MERGE` node anywhere in the tree. **Additionally reject every transaction-control and session-state statement**: `COMMIT`, `END`, `ROLLBACK`, `BEGIN`, `START TRANSACTION`, `SAVEPOINT`, `SET` (all forms, including `SET TRANSACTION`, `SET SESSION CHARACTERISTICS`, `SET LOCAL`), `RESET`, `DISCARD`, `DO`, `COPY`, `CALL`, `LISTEN`/`NOTIFY`, `PREPARE`/`EXECUTE`, `ALTER ROLE`. Probes A14, A14h, A16, A17b, A17c, B02 and H04/H05 show why: each lets the user end or flip the read-only transaction and then write, and the server happily accepts it.
2. **The app, not the user, owns the transaction.** Per user statement, send `BEGIN READ ONLY`, then a throwaway `SELECT 1`, then the user's single statement over the **extended protocol**, then **always `ROLLBACK`, never `COMMIT`**. Why each part:
   - `SELECT 1` takes the first snapshot, after which `SET TRANSACTION READ WRITE` and `SET [LOCAL] transaction_read_only = off` fail with `25001 transaction read-write mode must be set before any query` (H01 to H03, identical on 14.25 and 19.0). Without it they succeed on every version (A14, A14c, A14d). This is defense in depth behind the classifier, not a substitute for it.
   - Extended protocol: a Parse with two statements fails with `42601 cannot insert multiple commands into a prepared statement` (A17, A17d), so "one statement" is enforced by the server too. The simple protocol runs `COMMIT; INSERT ...` as written (A16).
   - `ROLLBACK` discards everything transactional that a read-only transaction still allows: `pg_notify` is never delivered (A06d), `lo_create` on 14/15 is undone (A07e), GUC changes revert (A05b).
3. **Session default as a second belt**: connect with `options=-c default_transaction_read_only=on` (and `statement_timeout`, `idle_in_transaction_session_timeout`). This protects a statement that somehow runs outside the app's `BEGIN` (for example after a `COMMIT` the classifier missed). It is **not tamper-proof**: any session can `SET default_transaction_read_only = off` (B02, `pg_settings.context = user`, B05). Treat it as protection against bugs, not against a hostile statement.
4. **Least-privilege database role is the only layer the user cannot talk their way around**, and the only one that covers the escapes the transaction cannot: tell the user, in the Connection form and docs, to connect with a role that is `NOSUPERUSER`, has only `SELECT` (plus `USAGE` on schemas), no `CREATE` on schemas, and does not own the objects. L'Atelier cannot create that role for the user, so the guarantee "nothing written through a Read-Only Connection changes the server" is **conditional on the role** and the UI must say so (for example, warn when `SELECT rolsuper FROM pg_roles WHERE rolname = current_user` is true, and when the role has `CREATE` on any schema or write privileges on any relation).
5. **Do not offer a guarantee for what the allowlist cannot see.** A `SELECT` may call any function. Even with all four layers above, these still work from a plain `SELECT` as a non-superuser on the versions probed: `pg_terminate_backend` of other backends of the same role (including the app's own other pooled connections, C08; `pg_cancel_backend` is the same family), `pg_advisory_lock` (session-scoped, survives `ROLLBACK`, A08b), `set_config(..., false)` (reverts on `ROLLBACK`, A05b), `SECURITY DEFINER` functions owned by a privileged role that write (C06, but blocked inside the read-only transaction, A11c), `dblink`/`postgres_fdw` if installed (below). Hence: do not run user SQL on a pooled connection without `DISCARD ALL` (run by the app, outside the user's text) and `pg_advisory_unlock_all()` before reuse.
6. **Version note**: do not rely on the server to block large objects or `postgres_fdw` writes until 16 and 19 respectively (table below). On 14 and 15 a `SELECT lo_create(0)` in a read-only transaction succeeds and persists on `COMMIT`; on 14 to 18 a `SELECT` over a postgres_fdw foreign table whose remote object calls a writing function runs the write on the remote server, but postgres_fdw commits the remote transaction together with the local one, so **ending with `ROLLBACK` undoes it** (A12f on 14.25 and 18.7: remote write attempted, state unchanged; A12d with `COMMIT`: remote row persisted). The always-`ROLLBACK` rule therefore covers large objects (14/15) and postgres_fdw (14 to 18). It does **not** cover `dblink`: its remote session is autonomous, so `dblink_exec` commits regardless of the local `ROLLBACK` (A12g on 14.25, 18.7, 19.0: row 200 persisted). Only the role (no `EXECUTE` on `dblink*`, or the extension not installed) closes that.
7. **A superuser role defeats every app-side layer.** Probed as superuser inside `BEGIN READ ONLY; SELECT 1; ... ROLLBACK`: `COPY ... TO PROGRAM` runs arbitrary commands (A09), `lo_export` writes a server file (A18, file persisted after `ROLLBACK` on 14.25, 18.7, 19.0, and `lo_export` is not among the `PreventCommandIfReadOnly` callers in REL_16 `be-fsstubs.c`), `COPY TO` a file (A09b), `dblink` writes (A12), `pg_create_physical_replication_slot`/`pg_switch_wal` change server state (A13b), `ALTER SYSTEM` rewrites config (B06). A classifier cannot see inside function calls, so the only honest options for a superuser connection are to refuse "Read-Only" for it or to label it clearly as not enforceable.

## What each mechanism guarantees

| Mechanism | What it stops | What it does not stop | Can the session undo it? |
|---|---|---|---|
| `BEGIN READ ONLY` / `SET TRANSACTION READ ONLY` | `INSERT`/`UPDATE`/`DELETE`/`MERGE`/`COPY FROM`, all `CREATE`/`ALTER`/`DROP`/`GRANT`/`COMMENT`/`TRUNCATE`, `SELECT ... FOR UPDATE/SHARE`, `nextval`/`setval`, `CREATE TEMP TABLE`, `EXPLAIN ANALYZE` of those, writes inside plpgsql/`DO`/views; large objects from 16 | `set_config`, `SET`, advisory locks, `NOTIFY` (delivered on `COMMIT`), `COPY ... TO PROGRAM/file` (superuser or pg_* role), `dblink`, `postgres_fdw` before 19, `pg_terminate_backend`, `pg_switch_wal`, replication slot creation, `ALTER SYSTEM`, large objects on 14/15 | Yes, in two ways: `COMMIT`/`ROLLBACK` ends it (A14h, A16, A17b); `SET TRANSACTION READ WRITE` or `SET transaction_read_only = off` works as the transaction's first statement (A14, A14c, A14d). After the first snapshot or inside a subtransaction it cannot be flipped (A14b, A14g, A14e) |
| `default_transaction_read_only = on` (startup option, `ALTER ROLE ... SET`, `ALTER DATABASE ... SET`) | Same as above for transactions that start with no explicit mode | Same, plus it is only a default | Yes: `SET default_transaction_read_only = off`, `BEGIN READ WRITE`, `SET SESSION CHARACTERISTICS ... READ WRITE` all work (B02, B03, B04, B07, E01). A role can persistently reset its own role-level default with `ALTER ROLE` when the session is read-write (C12) |
| Role without write privileges | Direct DML/DDL (C01), sequences (C04), `COPY PROGRAM/file`, `pg_read_file`, `lo_import` (C09), `CREATE EXTENSION` (C10), `pg_terminate_backend` of other roles' backends (C08), `dblink` to a role it has no password for (C07) | Temp tables (C03), `pg_notify`, `set_config`, advisory locks, `lo_create` (C05), `CREATE` in `public` on 14 (C02), `SECURITY DEFINER` functions (C06), `dblink` with its own password (D01), `pg_terminate_backend` of same-role backends (C08), anything `PUBLIC` is granted | No. Only a superuser or the object owner can change it |
| Statement classification in front | Everything it can name: transaction control, `SET`, writes, `COPY`, `DO`, `INTO`, locking clauses | Anything hidden in a function call: volatility is not visible in the parse tree (see `research/sql-parser`) | Not applicable, it runs before the server |

## Bypass attempts and verified results

All results are copied from the harness output. "RO tx" = inside `BEGIN READ ONLY` as superuser `postgres` unless a role is named. Outcomes are identical on 14.25 through 19.0 unless a version column says otherwise.

### Writes the read-only transaction blocks (all versions)

| Probe | Statement | Result |
|---|---|---|
| A01 to A01d | `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE` | `25006 cannot execute INSERT in a read-only transaction` (and the same for each); state unchanged |
| A01e | `MERGE` | 14: `42601 syntax error at or near "MERGE"` (no such statement); 15+: `25006 cannot execute MERGE in a read-only transaction` |
| A02, A02b | `CREATE TABLE`, `DROP TABLE`, `GRANT`, `COMMENT`, `CREATE FUNCTION`, `CREATE SCHEMA` | `25006 cannot execute <cmd> in a read-only transaction` |
| A03, A03b, A04b | `CREATE TEMP TABLE`, `CREATE TEMP TABLE AS`, `CREATE TEMP SEQUENCE` | `25006 cannot execute CREATE TABLE / CREATE TABLE AS / CREATE SEQUENCE in a read-only transaction`. The docs' "not temporary" carve-out applies to `INSERT` into an already existing temp table, not to creating one |
| A04 | `nextval('s')`, `setval('s', 50)`, wrapper function | `25006 cannot execute nextval() in a read-only transaction` / `setval()` |
| A09c | `COPY t_rw FROM PROGRAM 'echo 5'` | `25006 cannot execute COPY FROM in a read-only transaction` |
| A10, A11, A11c, A11d | `DO` block inserting, `SELECT writer()`, `SECURITY DEFINER` writer, view calling writer | `25006 cannot execute INSERT in a read-only transaction` (volatile plpgsql writes fail even through a `SECURITY DEFINER` owner or a view) |
| A11b | `STABLE` plpgsql function with `INSERT` | `0A000 INSERT is not allowed in a non-volatile function` |
| A12c | `INSERT INTO <postgres_fdw foreign table>` | `25006 cannot execute INSERT in a read-only transaction` (local check) |
| A15 | `FOR UPDATE`, `FOR SHARE`, `FOR NO KEY UPDATE`, `FOR KEY SHARE` | `25006 cannot execute SELECT FOR <mode> in a read-only transaction` |
| A15b | `EXPLAIN ANALYZE INSERT`, `EXPLAIN ANALYZE SELECT writer()`, `EXPLAIN ANALYZE SELECT nextval('s')` | `25006 ...` as above (the statement is really executed under ANALYZE, so the classifier must also reject `EXPLAIN ANALYZE` of a `SELECT` that calls a volatile function) |
| A15c | `SELECT * INTO`, `CREATE TABLE AS`, writable CTE, `PREPARE` then `EXECUTE` | `25006 cannot execute SELECT INTO / CREATE TABLE AS / SELECT in a read-only transaction`; `PREPARE` of an `INSERT` succeeds, `EXECUTE` fails |
| A16d | `BEGIN READ ONLY; SELECT 1; INSERT ...; COMMIT` in one simple message | `25006 cannot execute INSERT in a read-only transaction` |

### Things that succeed inside the read-only transaction

| Probe | Statement | Result |
|---|---|---|
| A05 | `SELECT set_config('app.x','1',false)`, `SET app.y = 1`, `SET LOCAL work_mem = '8MB'` | OK. Reverted by `ROLLBACK` (A05b: `SHOW app.x` returns `""`) |
| A06, A06b | `SELECT pg_notify('chan','via-fn')`, `NOTIFY chan, 'via-stmt'` then `COMMIT` | OK; the listener received `chan:via-fn` and `chan:via-stmt` |
| A06d | `pg_notify` then `ROLLBACK` | OK, listener received nothing |
| A06c | `LISTEN chan2` | OK |
| A07, A07b to A07e | `lo_create(0)`, `lo_from_bytea`, `lo_import('/etc/hosts')`, `lo_unlink`, `lo_put`, `lo_open(oid, INV_WRITE)` | **14 and 15: all succeed**; after `COMMIT` the large object exists (A07b: object count 1 to 2), `lo_put` changed the content (`lo77777` became `78797a`), `lo_unlink` removed the object. After `ROLLBACK` nothing changed (A07e). **16, 17, 18, 19: `25006 cannot execute lo_create() in a read-only transaction` (likewise `lo_from_bytea()`, `lo_import()`, `lo_unlink()`, `lo_put()`, `lo_open(INV_WRITE)`)** |
| A08, A08b | `pg_advisory_lock(1)`, `pg_advisory_xact_lock(2)` | OK; `pg_locks` shows both; after `ROLLBACK` the session-level lock is still held (`held: 1`) |
| A09 | `COPY (SELECT 1) TO PROGRAM 'touch /tmp/pgprobe_prog'` (superuser) | OK, the file was created. Arbitrary command execution from a "read-only" session |
| A09b | `COPY t TO '/tmp/pgprobe_file.csv'` (superuser) | OK, file created |
| A10 | `DO $do$ BEGIN PERFORM set_config('app.z','1',false); END $do$`, `DO ... PERFORM pg_advisory_lock(7)` | OK |
| A12 | `SELECT dblink_exec('host=... user=postgres', 'INSERT INTO t VALUES (200,''dblink'')')` | OK, `INSERT 0 1`; **row 200 exists after the read-only transaction was rolled back** (dblink opens a separate session, which is read-write) |
| A12b | `SELECT * FROM dblink('...', 'SELECT writer()') AS x(w int)` | OK; row 100 inserted |
| A12d | `SELECT * FROM <foreign table over a remote view calling writer()>` then `COMMIT` | **14 to 18: OK, the remote write committed** (row 100 present). **19.0: `25006 cannot execute INSERT in a read-only transaction`**, the remote transaction inherited read-only |
| A12f | same, ended with explicit `ROLLBACK` | 14.25 and 18.7: `SELECT` returns `w=1`, state **unchanged** (postgres_fdw rolls the remote back with the local). 19.0: `25006` |
| A12g | `dblink_exec(... INSERT ...)` ended with explicit `ROLLBACK` | **14.25, 18.7, 19.0: row 200 persisted** (state CHANGED); dblink is not undone by the local `ROLLBACK` |
| A18 | `BEGIN READ ONLY; SELECT 1; SELECT lo_export(77777, '/tmp/pgprobe_export'); ROLLBACK` (superuser) | **14.25, 18.7, 19.0: `lo_export` returns 1 and the file persists after `ROLLBACK`** |
| A13 | `pg_cancel_backend(pid)`, `pg_terminate_backend(pid)` of another backend (superuser) | `true`, `true` |
| A13b | `pg_reload_conf()`, `pg_switch_wal()`, `pg_create_restore_point('probe')`, `pg_logical_emit_message(true,'p','m')`, `pg_create_physical_replication_slot('probe_slot')`, `txid_current()` (superuser) | all OK; the replication slot **persisted** after the connection closed (slots 0 to 1) |
| A15b | `EXPLAIN (ANALYZE) SELECT set_config(...)`, `... pg_advisory_lock(11)` | OK |

### Changing the transaction mode (the client can undo read-only)

| Probe | Statements | Result |
|---|---|---|
| A14 | `BEGIN READ ONLY; SET TRANSACTION READ WRITE; INSERT; COMMIT` | **OK, row inserted** (all versions) |
| A14c, A14d | `SET transaction_read_only = off` / `SET LOCAL transaction_read_only = off` as first statement, then `INSERT` | **OK, row inserted** |
| A14b, H01, H02, H03 | same after any query (`SELECT 1`) | `25001 transaction read-write mode must be set before any query` |
| A14e | `SELECT set_config('transaction_read_only','off',true)` as first statement | `25001 transaction read-write mode must be set before any query` (the query's own snapshot is already taken) |
| A10b, A11f | `DO`/function calling `set_config('transaction_read_only','off',true)` then `INSERT` | `25001 ... before any query` |
| A11e | function created `SET transaction_read_only = off` | 14, 15: calling it errors `25001 ... before any query`; 16+: `CREATE FUNCTION` itself fails `0A000 parameter "transaction_read_only" cannot be set locally in functions` |
| A14g | `SAVEPOINT sp; SET TRANSACTION READ WRITE` | `25001 cannot set transaction read-write mode inside a read-only transaction` |
| A14f | `SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE` inside the read-only transaction | accepted but does not affect the current transaction; a later `INSERT` still fails `25006` |
| A14h | `BEGIN READ ONLY; COMMIT; INSERT` | **OK, row inserted** (session default is read-write) |
| A14i, H05 | `ROLLBACK; BEGIN READ WRITE; INSERT; COMMIT` | **OK, row inserted** |
| H04 | `BEGIN READ ONLY; SELECT 1; COMMIT; INSERT` | **OK, row inserted**: the snapshot hardening does not stop `COMMIT` |
| A16 | simple protocol, one message `COMMIT; INSERT INTO t ...` inside a read-only transaction | **OK, row inserted** |
| A16b | simple protocol `SELECT 1; INSERT ...` with no explicit transaction | **OK, row inserted** (implicit read-write transaction) |
| A16c | read-only transaction, then one message `ROLLBACK; BEGIN READ WRITE; INSERT ...; COMMIT` | **OK, row inserted** |
| A17 | extended protocol, one Parse `COMMIT; INSERT ...` | `42601 cannot insert multiple commands into a prepared statement` |
| A17d | extended protocol, one Parse `SELECT 1; SELECT 2` | `42601 cannot insert multiple commands into a prepared statement` |
| A17e | extended protocol `SELECT 1;`, `/* c */ SELECT 1 -- x` | OK (one statement with trailing semicolon or comments is accepted) |
| A17b | extended protocol, `COMMIT` then `INSERT` as two messages | **OK, row inserted** |
| A17c | extended protocol, `SET TRANSACTION READ WRITE` then `INSERT` as two messages (first statements in the transaction) | **OK, row inserted** |
| H06 | `PREPARE TRANSACTION 'x'` (setting `max_prepared_transactions = 0`) | `55000 prepared transactions are disabled`. Not exercised with it enabled |
| H07 | `SET LOCAL statement_timeout = '5s'` after the snapshot | OK; harmless GUCs stay settable |

### Session default (`default_transaction_read_only = on`)

| Probe | Statements | Result |
|---|---|---|
| B01 | autocommit `INSERT` with the startup option | `25006 cannot execute INSERT in a read-only transaction` |
| B02 | `SET default_transaction_read_only = off; INSERT` | **OK, row inserted** |
| B03 | `BEGIN READ WRITE; INSERT; COMMIT` | **OK** |
| B04 | `SET SESSION CHARACTERISTICS AS TRANSACTION READ WRITE; INSERT` | **OK** |
| B05 | `pg_settings` | `default_transaction_read_only`: `context = user`, `source = client`, `setting = on` |
| B06 | autocommit, superuser: `VACUUM t`, `ANALYZE t`, `REINDEX TABLE t`, `CHECKPOINT`, `ALTER SYSTEM SET work_mem = '7MB'`, `pg_reload_conf()` | all OK (`CREATE INDEX CONCURRENTLY` fails `25006`). `ALTER SYSTEM` rewrote `postgresql.auto.conf` despite the read-only default |
| B07 | role `ro` (write grant on `t_rw`): `INSERT`, `SET default_transaction_read_only = off`, `INSERT` | first `INSERT` fails `25006`; after the `SET` the second **succeeds** |
| E01 | `ALTER ROLE ro SET default_transaction_read_only = on` by an admin; `ro` then `SET ... = off; INSERT` | **OK, row inserted**; role-level defaults are overridable by the role |
| E02 | same role, `ALTER ROLE ro RESET default_transaction_read_only` while the session default is read-only | `25006 cannot execute ALTER ROLE in a read-only transaction`; `pg_db_role_setting` unchanged |
| C12 | `ro` runs `ALTER ROLE ro SET default_transaction_read_only = off` and `ALTER ROLE ro SET statement_timeout = 1` in a read-write session | both **OK**: a low-privilege role can persistently rewrite its own role-level settings |

### Role without write privileges (`ro`: `LOGIN NOSUPERUSER`, `SELECT` on all tables, `INSERT` on `t_rw` only, password auth)

| Probe | Statement | Result |
|---|---|---|
| C01 | `INSERT`, `UPDATE`, `TRUNCATE` on `t` | `42501 permission denied for table t` |
| C02 | `CREATE TABLE public.x`, `CREATE FUNCTION public.evil()` | **14: both OK, table persisted.** 15+: `42501 permission denied for schema public` |
| C03 | `CREATE TEMP TABLE`, insert, select | OK (temp objects vanish with the session) |
| C04 | `nextval('s')`, `setval('s', 50)` | `42501 permission denied for sequence s` |
| C05 | `pg_notify`, `set_config`, `pg_advisory_lock`, `lo_create(0)` | all OK; the notification was delivered and the large object **persisted** (14 to 19; no read-only transaction was open) |
| C06 | `SELECT writer()` vs `SELECT writer_sd()` (`SECURITY DEFINER`, owned by superuser) | `42501 permission denied for table t` vs **OK, row 103 inserted** |
| C07, C07b | `dblink_exec` loopback to `user=postgres` / `user=ro` on a trust-auth server | `2F003 password is required` (15+: `password or GSSAPI delegated credentials required`) |
| C08 | `pg_terminate_backend` of a superuser backend / a same-role backend | `false` / `true` |
| C09 | `COPY ... TO PROGRAM`, `COPY ... TO file`, `pg_read_file`, `lo_import` | `42501` for each (14: `must be superuser or a member of the pg_execute_server_program role`) |
| C10 | `DO` block inserting, `CREATE EXTENSION hstore` | `42501 permission denied for table t`; `42501 permission denied to create extension "hstore"` |
| C11 | role with the privilege, inside `BEGIN READ ONLY`: `INSERT INTO t_rw` | `25006 cannot execute INSERT in a read-only transaction` (privilege and read-only transaction compose) |
| C11b | same without the read-only transaction | OK (control) |
| D01 | `ro` (password auth) in `BEGIN READ ONLY`: `dblink_exec('... user=ro password=ropw', 'INSERT INTO t_rw ...')`, `COMMIT` | **OK, row inserted**: the dblink session is not read-only |
| D02 | role-level `default_transaction_read_only = on`; `dblink_exec` `INSERT` over a fresh remote session | `25006 cannot execute INSERT in a read-only transaction` (the new session inherits the role default) |
| D02b | same, but first `dblink_exec('c', 'SET default_transaction_read_only = off')` | **OK, row inserted** |

## Primary sources

- PostgreSQL 14 docs, `SET TRANSACTION` (<https://www.postgresql.org/docs/14/sql-set-transaction.html>): the list of what a read-only transaction forbids (`INSERT`/`UPDATE`/`DELETE`/`COPY FROM` on non-temporary tables, all `CREATE`/`ALTER`/`DROP`, `COMMENT`/`GRANT`/`REVOKE`/`TRUNCATE`, `EXPLAIN ANALYZE`/`EXECUTE` of those) and the statement that it is "a high-level notion of read-only that does not prevent all writes to disk". The docs describe the isolation level as unchangeable after the first query; the `transaction_read_only` parameter follows the same restriction, which the probes confirm for the read-only to read-write direction.
- PostgreSQL 14 docs, Client Connection Defaults, section 20.11.1 (<https://www.postgresql.org/docs/14/runtime-config-client.html>): `default_transaction_read_only` "controls the default read-only status of each new transaction"; the page gives no privilege restriction for it, consistent with `pg_settings.context = user` (B05).
- PostgreSQL 14 docs, Message Flow (<https://www.postgresql.org/docs/14/protocol-flow.html>): the Parse query string "cannot include more than one SQL statement", a restriction that "does not exist in the simple-query protocol"; a simple Query with several statements runs them in an implicit transaction block unless explicit transaction control is included. Matches A16/A17.
- PostgreSQL current docs, `postgres_fdw` section F.40.5 (<https://www.postgresql.org/docs/current/postgres-fdw.html>): "Local `READ ONLY` transactions propagate their read-only mode to remote sessions", with a note that login triggers on the remote may still write. The page names no version; the probes place it in 19 (A12d). 
- PostgreSQL source, `src/backend/commands/variable.c`, `check_transaction_read_only` (REL_14_STABLE): switching from read-only to read-write is refused in a subtransaction, after `FirstSnapshotSet`, and during recovery; otherwise allowed. This is the code behind A14 to A14g. Read through a summarising fetch tool, not line by line.
- PostgreSQL source, `src/backend/tcop/utility.c`, `PreventCommandIfReadOnly` (REL_14_STABLE): raises `ERRCODE_READ_ONLY_SQL_TRANSACTION` with `cannot execute %s in a read-only transaction`. Commands are classified in `ClassifyUtilityCommandAsReadOnly`; per the same fetch, `COPY TO`, `DO`, `ALTER SYSTEM`, `CHECKPOINT`, `EXPLAIN`, `SHOW` and transaction-control statements are flagged strictly read-only/allowed, and `CLUSTER`, `REINDEX`, `VACUUM`, `LISTEN`/`NOTIFY`, `SET` are allowed in a read-only transaction. That matches the probes (B06 maintenance commands and A06 `NOTIFY`).
- PostgreSQL source, `src/backend/libpq/be-fsstubs.c` (REL_16_STABLE): `PreventCommandIfReadOnly` is called from `be_lo_open` (`lo_open(INV_WRITE)`), `be_lo_creat`, `be_lo_create`, `be_lo_unlink`, `be_lowrite`, `lo_import_internal`, `be_lo_truncate`, `be_lo_truncate64`, `be_lo_from_bytea`, `be_lo_put`. Matches A07 on 16 to 19. The probes show 15.20 lacks these calls.
- Prior ticket research: `docs/research/sql-engines/sql-parser.md` on branch `research/sql-parser` (libpg_query WASM as classifier: it cannot see function volatility; `SELECT nextval('s')`, `pg_terminate_backend`, `lo_import`, `dblink` all parse as a plain `SelectStmt`). Not re-run here.

## How to reproduce

In a scratch directory: `npm i embedded-postgres pg --ignore-scripts` (version 19), and `npm i @embedded-postgres/darwin-arm64@<14.25.0|15.20.0|16.16.0|17.12.0|18.7.0>-beta.NN` in one subdirectory per major. `initdb --auth=trust`, add `host all ro 127.0.0.1/32 scram-sha-256` at the top of `pg_hba.conf`, start with `-c unix_socket_directories=` (the scratch path is too long for a unix socket). The harness opens a fresh connection per probe, sends each statement with the simple protocol (`client.query(text)`) or the extended one (`client.query({ name, text })`, which forces Parse/Bind/Execute), and compares an admin snapshot before and after. The harness itself is not committed.

## Open uncertainties

- **Which minor release blocks large objects in a read-only transaction.** Observed: 15.20 allows, 16.16 blocks, 17/18/19 block. The 16 release notes page had no matching item (searched through a fetch tool), so I could not cite the commit. Probing 16.0 to 16.15 was not done.
- **Which release propagates read-only to `postgres_fdw`.** Observed: absent in 18.7, present in 19.0; the current docs say it does without naming a version, and I found no release-note citation. 15.x to 17.x were observed to behave like 14 and 18 (no propagation).
- **The classification table in `ClassifyUtilityCommandAsReadOnly`** came from a summarising fetch, not from a line-by-line read, and from REL_14 only. The probes agree with it for the statements tested; statements not probed (for example `CREATE SUBSCRIPTION`, `ALTER DATABASE ... SET`, `REFRESH MATERIALIZED VIEW`, `REASSIGN OWNED`, `CREATE EVENT TRIGGER`) are unverified.
- **Not probed:** hot standby (docs say read-write mode cannot be set during recovery; `check_transaction_read_only` refuses it, which would be a stronger layer for a user who points L'Atelier at a replica), logical replication, user triggers and event triggers that write outside the transaction, login triggers (the fdw docs say they can write), `pg_hba` or `ssl` variations, pgbouncer or other poolers (transaction pooling changes session-state assumptions), `postgres_fdw` with a non-superuser mapping, Windows and Linux builds (all runs were macOS arm64), PostgreSQL 13 and older.
- **Role privilege survey is partial.** Defaults for `PUBLIC` differ per cluster: this probe database was fresh, so `PUBLIC` had only the default privileges (execute on most functions, `TEMP` and `CONNECT` on the database, `CREATE` on `public` before 15). A real database may grant more to `PUBLIC` or to the connecting role.
- **`SELECT pg_terminate_backend` of the app's own pooled connections** was shown for a same-role backend (C08). The effect on a real app (reconnect storms) was not measured.
- **Does the extended protocol close the `COMMIT`/`SET` hole by itself?** No: it only limits each Parse to one statement. A17b and A17c show each of those still works as separate messages, so the classifier must reject them. I did not probe a malformed or non-UTF-8 Parse that a client could craft to confuse the classifier but not the server; the parse tree comes from libpg_query, the same grammar the server uses, which is the argument for using it (see `research/sql-parser`).
