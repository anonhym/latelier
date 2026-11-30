# SQL parser for PostgreSQL WHERE trees and read/write classification

Research for issue #874. Branch `research/sql-parser`, never merged. Probes ran on 2026-11-30 in a scratch directory outside the repo (`npm install` there only), Node on macOS arm64.

## Recommendation

1. **Use libpg_query compiled to WASM: `libpg-query` for parsing, `pgsql-deparser` for printing.** It is the PostgreSQL grammar itself, so it parsed 43 of 43 probe WHERE clauses plus 47 classification statements with the correct top-level node. After printing and re-parsing, 43 of 43 WHERE clauses gave the same AST as the original (locations stripped). Both packages are MIT; the C library underneath is BSD-3-Clause.
2. **Reject `node-sql-parser` outright.** In 5.4.0 its PostgreSQL grammar folds `AND`/`OR` left to right with no precedence (`a = 1 OR b = 2 AND c = 3` parses as `((a=1 OR b=2) AND c=3)`), prints `IS DISTINCT FROM $1` as `IS DISTINCT FROM "1"`, prints `a ~~ 'x'` as `a ~ ~'x'`, cannot parse `$1::int`, and labels a data-modifying `WITH ... INSERT` statement `type: "select"`. Each of these silently changes meaning.
3. **Do not pick `pgsql-ast-parser`.** It is the best pure-JS option and the smallest, but it fails to parse `IS DISTINCT FROM`, `SIMILAR TO`, `COLLATE`, `SELECT INTO`, `COPY`, `CALL`, `CREATE TABLE AS`, and prints `ANY(...)`/`ALL(...)` as calls to a function named `"any"`, which is a different statement. It also wraps every sub-expression in parentheses.
4. **Treat the parser as a classifier in front of the database, not as the Read-Only guarantee.** A parser cannot know whether a called function is volatile (`SELECT nextval('s')`, `pg_terminate_backend`, `lo_import`, `dblink` all parse as a plain `SelectStmt`). Back it with a read-only transaction on the connection (see "Read/write classification") and a role without write privileges, as ADR 0005 already does for Mongo (roles are the authoritative control).
5. **Run it in the main process (or a worker), not the renderer.** The WASM is 1.7 MB (326 KB gzipped) and the Emscripten glue references `node:fs`; renderer purity rules in CLAUDE.md forbid `fs`. The builder can ask main over IPC to parse and print a WHERE clause. `loadModule({ wasm })` lets the host supply the bytes.

## Candidates at a glance

| | node-sql-parser | pgsql-ast-parser | libpg-query + pgsql-deparser |
|---|---|---|---|
| Version probed | 5.4.0 | 12.0.2 | 18.3.0 + 18.5.9 |
| Engine | PEG.js grammar, hand written per dialect | nearley grammar, hand written | the PostgreSQL parser (libpg_query, PG 18, `version: 180004` in parse result) |
| Licence | Apache-2.0 | MIT (npm and `package.json:20`; GitHub reports none) | MIT wrappers; libpg_query BSD-3-Clause |
| Last npm publish | 2026-01-12 | 2026-01-27 | 2026-11-26 / 2026-11-28 |
| Repo last push | 2026-07-19 (94 open issues) | 2026-01-27 (50 open) | 2026-11-26 (1 open) |
| Printer | built in (`sqlify`) | built in (`toSql`) | separate package, `pgsql-deparser` |
| Probe: parse + print of 43 WHERE clauses | 42 / 43 | 40 / 43 | 43 / 43 |
| Probe: printed SQL means the same (libpg-query as oracle) | 40 / 43 (1 parse error, 2 changed meaning) | 34 / 43 (3 parse errors, 6 changed) | 43 / 43 |
| Bundle (minified, gzip) | 308 KB, 58 KB (`build/postgresql.js`, one dialect) | 252 KB, 43 KB (esbuild, parse + toSql) | 1.70 MB wasm, 326 KB gz; glue 62 KB, 17 KB gz; deparser 198 KB, 44 KB gz (esbuild) |
| 1000 parses of a mid-size WHERE | 112 ms | 316 ms | 19 ms |
| Parse error info | `location` start/end with offset, line, column | `offset`, `token` | `sqlDetails.cursorPosition`, PG's own message |
| Source positions in AST | no | opt-in `locationTracking` | `location` on every node, plus `rexpr_list_start/end` |

Sizes were measured with `wc -c`, `gzip -9` and `esbuild --bundle --minify --platform=browser`. The `libpg-query` glue could not be bundled for the browser without stubbing `node:fs` (esbuild error: `Could not resolve "node:fs"` at `wasm/libpg-query.js:1`).

## Evidence

### Round trip of WHERE clauses

Probe (`rt.cjs` and `oracle.cjs`, scratch directory): 43 WHERE clauses embedded as `SELECT * FROM t WHERE <clause>`. Covered: `=`, `<>`, `>=`, `<`, `IN`/`NOT IN` lists, `IS [NOT] NULL`, `IS TRUE`, `IS DISTINCT FROM`, `BETWEEN`, `LIKE`, `NOT LIKE`, `ILIKE`, `~`, `!~*`, `~~`, `SIMILAR TO`, `NOT`/`AND`/`OR` nesting, `$1..$n`, `::int`, `CAST`, `$1::int`, `interval`, `AT TIME ZONE`, `COLLATE`, JSONB `->`, `->>`, `#>>`, `@>`, `<@`, `?`, `?|`, `?&`, `#-`, array `&&`, `@>`, `ANY($1)`, `ANY(ARRAY[..])`, `ALL($1)`, `arr[1]`, row `(a,b) IN ((..))`, `EXISTS (subquery)`, `IN (subquery)`, quoted identifiers, function calls.

Method: parse, print, then ask libpg-query (the real PostgreSQL parser) to parse both the original statement and the printed one, strip location fields, and compare the JSON. This is an oracle for meaning, not for text. Result: `{"nsp":{"same":40,"diff":2,"perr":1},"pap":{"same":34,"diff":6,"perr":3},"lpq":{"same":43,"diff":0,"perr":0}}`.

Differences found:

| Tool | Input | Printed | Problem |
|---|---|---|---|
| node-sql-parser | `a IS DISTINCT FROM $1` | `a IS DISTINCT FROM "1"` | parameter becomes a quoted identifier; `... FROM b` becomes `"b"` too |
| node-sql-parser | `a ~~ 'x%'` | `a ~ ~'x%'` | operator split in two; different statement |
| node-sql-parser | `a::int = $1::int`, `a = $1::int` | parse error | `$1::int` unsupported; `($1)::int` works |
| node-sql-parser | `a IS DISTINCT FROM 1` | parse error | literal right-hand side rejected |
| node-sql-parser | `a = 1 OR b = 2 AND c = 3` | tree is `((a=1 OR b=2) AND c=3)` | no operator precedence between `AND` and `OR`; same in the `mysql` dialect |
| pgsql-ast-parser | `a = ANY($1)`, `a = ANY(ARRAY[1,2])`, `a <> ALL($1)`, `a = ANY('{1,2}')` | `a = ("any" (($1)) )` | `ANY` parsed as a function call (`{"type":"call","function":{"name":"any"}}`), then printed quoted because `ident()` quotes keywords (`src/to-sql.ts:12`, `:22-26`); semantically a different expression |
| pgsql-ast-parser | `a ~~ 'x%'` | `a LIKE ('x%')` | equivalent in PostgreSQL, AST differs; harmless |
| pgsql-ast-parser | `(a, b) IN (($1,$2))` | `((a, b) IN (($1), ($2)))` | row value split into two list items; changed |
| pgsql-ast-parser | `IS DISTINCT FROM`, `SIMILAR TO`, `COLLATE "C"` | syntax error | unsupported |

The `AND`/`OR` bug is in the grammar: `pegjs/postgresql.pegjs` at tag 5.4.0 (commit `c54f932d`), rule `or_and_where_expr`, lines 4465-4486, loops over `(KW_AND / KW_OR / COMMA)` and calls `createBinaryExpr(tail[i][1], result, tail[i][3])`, which is a flat left fold. The precedence-aware rules `or_expr` and `and_expr` (lines 4488-4499) exist but `where_clause` (line 3862-3863) uses `or_and_where_expr`. Probe output on 5.4.0 for `SELECT 1 WHERE a = 1 OR b = 2 AND c = 3`: `postgresql (((a = 1) OR (b = 2)) AND (c = 3))`. libpg-query for the same statement: root `OR_EXPR`, children `cmp, AND_EXPR`. I did not test the unreleased `master` (c1be9649).

Printing a tree after editing it (the Query Builder case): probe `prec.cjs` parsed `a = 1 OR b = 2 AND c = 3`, flipped the root to `AND` and the inner node to `OR`, printed, re-parsed. pgsql-deparser printed `a = 1 AND (b = 2 OR c = 3)` and the re-parse gave root `AND_EXPR` with an `OR_EXPR` child, so it adds the parentheses precedence needs. pgsql-ast-parser also parenthesizes everything. I did not get a clean edit probe for node-sql-parser because its parse tree is already wrong.

Fidelity limits of the libpg-query route: the printer emits its own layout, so comments and whitespace are lost (`a=1 -- keep me\n AND   b  =  2` printed as `a = 1\n  AND b = 2`). Case of keywords and quoting are normalised (`CAST($1 AS int)` and `$1::int` give the same tree and print as the same text, `array[..]` prints `ARRAY[..]`). That is acceptable for a builder that owns the text; it is not "lossless" at the character level for hand-typed SQL.

Printing only a WHERE fragment works: `deparse(stmts[0].stmt.SelectStmt.whereClause)` printed `a = $1\n  AND (b IN ($2, $3)\n  OR NOT (c ILIKE $4))\n  AND data @> '{"k":1}'::jsonb`. Wrapping the clause in `SELECT 1 WHERE ...` to parse it is required, there is no expression-only entry in libpg-query. `pgsql-ast-parser` does have one: `parse("a = $1 AND b IN (1,2)", "expr")`.

### Behaviour on unparseable input

Probe `err.cjs`, input `SELECT * FROM t WHERE a = AND b`:

- node-sql-parser: throws a PEG syntax error with `expected`, `found`, `location` (offset 30, line 1, column 31). The `expected` list is long and generic.
- pgsql-ast-parser: throws `Error` with `offset` and `token`; message starts `Syntax error at line 1 col 27:`.
- libpg-query: throws `SqlError`, `syntax error at or near "AND"`, `sqlDetails.cursorPosition` 26 (PostgreSQL's own message). After the error the same instance parsed `SELECT 1` correctly.

None of them recovers a partial tree. All three throw, so a "can't parse, keep the raw text" fallback in the builder is simple: catch and fall back.

### Maintenance and licence

From `npm view` and `gh api` on 2026-11-30:

- `node-sql-parser` 5.4.0, Apache-2.0, 1,045 stars, repo pushed 2026-07-19, last release 5.4.0 on 2026-01-12, 94 open issues, npm unpacked size 92 MB (all dialects with source maps).
- `pgsql-ast-parser` 12.0.2, MIT in `package.json` and npm, no licence detected by GitHub (the repo has no LICENSE file in its root listing), 346 stars, last push 2026-01-27, latest GitHub release tag 11.1.0 from 2023-06-05, 50 open issues. Its readme asks users to open an issue for unsupported syntax (`readme.md:22`).
- `libpg-query` 18.3.0 from `constructive-io/libpg-query-node`, MIT, pushed 2026-11-26, 1 open issue, 86 stars. dist-tags `pg13`..`pg18` track PostgreSQL majors; `latest` is 18.3.0. Per its README the full API (`parse`, `scan`, `fingerprint`, `normalize`) ships for 18; 13-17 are parse-only. The README states it "is the official PostgreSQL parser, compiled to WebAssembly".
- `pgsql-deparser` 18.5.9 from `constructive-io/pgsql-parser`, MIT, pushed 2026-11-28. Its README claims validation "against 23,000+ SQL statements" (not verified here).
- Upstream `pganalyze/libpg_query`: BSD-3-Clause (`LICENSE`), latest release 18.1.0 on 2026-09-30, 1,494 stars, pushed 2026-11-25. The full PostgreSQL licence text is not in that LICENSE file; the file is BSD-3 with pganalyze copyright lines. Flag to legal review before shipping the WASM binary, since it embeds PostgreSQL source.
- `pg-query-emscripten` 5.1.0: MIT, last publish 2024-09-04, parse only, 2.5 MB JS with the module inlined (440 KB gz). Superseded for our purpose by `libpg-query`, which is current and also WASM. I did not establish which PostgreSQL version it tracks.
- `@pgsql/parser` 1.6.6 and `pgsql-parser` 18.4.9 are further wrappers from the same maintainers. `@pgsql/parser` bundles WASM for PG 13-18 side by side (7.5 MB unpacked), which is more than we need.

### Read/write classification

Probe `cls.cjs` ran 47 statements through each parser. The last column is a **sketch** I wrote to see what is expressible over the libpg-query tree: allow only a single top-level `SelectStmt`, `VariableShowStmt`, `ExplainStmt` without `analyze`; reject if any `InsertStmt`/`UpdateStmt`/`DeleteStmt`/`MergeStmt` appears anywhere in the tree (catches data-modifying CTEs), if `intoClause` is set, or if a `LockingClause` is present; deny every other top-level node; reject more than one statement. It is not a vetted guard.

| SQL | node-sql-parser | pgsql-ast-parser | libpg-query top-level | sketch classifier (libpg-query) |
|---|---|---|---|---|
| `SELECT 1` | ok:select | ok:select | ok:SelectStmt | READ |
| `SELECT nextval('s')` | ok:select | ok:select | ok:SelectStmt | READ?(calls nextval) |
| `SELECT pg_terminate_backend(123)` | ok:select | ok:select | ok:SelectStmt | READ?(calls pg_terminate_backend) |
| `SELECT set_config('x','y',false)` | ok:select | ok:select | ok:SelectStmt | READ?(calls set_config) |
| `WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d` | ERR | ok:with | ok:SelectStmt | WRITE(DeleteStmt) |
| `WITH i AS (INSERT INTO t VALUES (1) RETURNING *) SELECT * FROM i` | ok:select | ok:with | ok:SelectStmt | WRITE(InsertStmt) |
| `SELECT * INTO newt FROM t` | ok:select | ERR | ok:SelectStmt | WRITE(SELECT INTO) |
| `SELECT * FROM t FOR UPDATE` | ERR | ok:select | ok:SelectStmt | LOCKING(write-ish) |
| `COPY t TO STDOUT` | ERR | ERR | ok:CopyStmt | DENY(CopyStmt) |
| `COPY t FROM STDIN` | ERR | ERR | ok:CopyStmt | DENY(CopyStmt) |
| `COPY (SELECT 1) TO '/tmp/x'` | ERR | ERR | ok:CopyStmt | DENY(CopyStmt) |
| `DO $$ BEGIN DELETE FROM t; END $$` | ERR | ok:do | ok:DoStmt | DENY(DoStmt) |
| `CALL proc(1)` | ok:call | ERR | ok:CallStmt | DENY(CallStmt) |
| `SELECT 1; DROP TABLE t` | ok:select,drop | ok:select,drop table | ok:SelectStmt,DropStmt | REJECT(multi:2) |
| `EXPLAIN SELECT 1` | ERR | ERR | ok:ExplainStmt | READ |
| `EXPLAIN ANALYZE DELETE FROM t` | ERR | ERR | ok:ExplainStmt | WRITE?(EXPLAIN ANALYZE executes) |
| `EXPLAIN (ANALYZE) SELECT nextval('s')` | ERR | ERR | ok:ExplainStmt | WRITE?(EXPLAIN ANALYZE executes) |
| `SHOW search_path` | ok:show | ok:show | ok:VariableShowStmt | READ |
| `SET ROLE postgres` | ERR | ERR | ok:VariableSetStmt | DENY(VariableSetStmt) |
| `BEGIN READ WRITE` | ok:transaction | ok:begin | ok:TransactionStmt | DENY(TransactionStmt) |
| `ROLLBACK; COMMIT` | ok:transaction,transaction | ok:rollback,commit | ok:TransactionStmt,TransactionStmt | REJECT(multi:2) |
| `TRUNCATE t` | ok:truncate | ok:truncate table | ok:TruncateStmt | DENY(TruncateStmt) |
| `CREATE TABLE x AS SELECT 1` | ok:create | ERR | ok:CreateTableAsStmt | DENY(CreateTableAsStmt) |
| `CREATE TEMP TABLE x AS SELECT 1` | ok:create | ERR | ok:CreateTableAsStmt | DENY(CreateTableAsStmt) |
| `REFRESH MATERIALIZED VIEW mv` | ERR | ok:refresh materialized view | ok:RefreshMatViewStmt | DENY(RefreshMatViewStmt) |
| `VACUUM t` | ERR | ERR | ok:VacuumStmt | DENY(VacuumStmt) |
| `LISTEN ch` | ERR | ERR | ok:ListenStmt | DENY(ListenStmt) |
| `NOTIFY ch` | ERR | ERR | ok:NotifyStmt | DENY(NotifyStmt) |
| `SELECT pg_notify('c','x')` | ok:select | ok:select | ok:SelectStmt | READ?(calls pg_notify) |
| `LOCK TABLE t` | ok:lock | ERR | ok:LockStmt | DENY(LockStmt) |
| `PREPARE p AS DELETE FROM t` | ERR | ok:prepare | ok:PrepareStmt | DENY(PrepareStmt) |
| `EXECUTE p` | ok:execute | ERR | ok:ExecuteStmt | DENY(ExecuteStmt) |
| `SELECT lo_import('/etc/passwd')` | ok:select | ok:select | ok:SelectStmt | READ?(calls lo_import) |
| `SELECT * FROM dblink('x','DELETE FROM t')` | ok:select | ok:select | ok:SelectStmt | READ?(calls dblink) |
| `SELECT $$a$$ ; SELECT 2` | ok:select,select | ERR | ok:SelectStmt,SelectStmt | REJECT(multi:2) |
| `values (1)` | ERR | ok:values | ok:SelectStmt | READ |
| `TABLE t` | ERR | ERR | ok:SelectStmt | READ |
| `MERGE INTO t USING s ON true WHEN MATCHED THEN DELETE` | ERR | ERR | ok:MergeStmt | DENY(MergeStmt) |
| `SELECT * FROM t WHERE` | ERR | ERR | ERR | REJECT(unparseable) |
| `SELEC 1` | ERR | ERR | ERR | REJECT(unparseable) |
| `SELECT 1 /* ; DROP TABLE t */` | ok:select | ok:select | ok:SelectStmt | READ |
| `SELECT E'\'; DROP TABLE t; --'` | ok:select | ERR | ok:SelectStmt | READ |
| `COMMENT ON TABLE t IS 'x'` | ok:comment | ok:comment | ok:CommentStmt | DENY(CommentStmt) |
| `DECLARE c CURSOR FOR SELECT 1` | ERR | ERR | ok:DeclareCursorStmt | DENY(DeclareCursorStmt) |
| `RESET ALL` | ERR | ERR | ok:VariableSetStmt | DENY(VariableSetStmt) |
| `ALTER SYSTEM SET work_mem='1MB'` | ERR | ERR | ok:AlterSystemStmt | DENY(AlterSystemStmt) |
| `SELECT * FROM t; ` | ok:select | ok:select | ok:SelectStmt | READ |

What the table shows:

- **node-sql-parser is unsafe as a classifier.** `WITH i AS (INSERT ...) SELECT ...` returns `type: "select"` (the insert sits under `with[0].stmt`), `SELECT * INTO newt FROM t` is `type: "select"` with a separate `into` field, `WITH ... DELETE`, `FOR UPDATE`, `COPY`, `DO`, `EXPLAIN`, `SET`, `MERGE`, `VACUUM`, `LISTEN` all fail to parse. A guard that checks `ast.type === "select"` would pass the INSERT CTE and SELECT INTO. Its `tableList()` returns `["insert::null::t","select::null::i"]` for the INSERT CTE, and `whiteListCheck` with a select-only list rejected it, so a table-authority check catches that case; it is table-level only.
- **pgsql-ast-parser** parses data-modifying CTEs (`type: "with"`), but errors on `SELECT INTO`, `COPY`, `CALL`, `EXPLAIN`, `SET`, `MERGE`, `CREATE TABLE AS`, `VACUUM`, `LISTEN`, `NOTIFY`, `LOCK`, `DECLARE`, `ALTER SYSTEM`. An error can be treated as "reject", which is safe, but the failures are blunt: `SELECT E'\'; DROP TABLE t; --'` also fails.
- **libpg-query** returns a typed node for all of them and, for `SELECT 1; DROP TABLE t`, two statements (`SelectStmt, DropStmt`), so multi-statement strings are visible. Comments and string contents are handled by the real lexer (`SELECT 1 /* ; DROP TABLE t */` is one statement).
- **What no parser can see:** function volatility and side effects. `nextval`, `set_config`, `pg_notify`, `pg_terminate_backend`, `lo_import`, `dblink(...)` are ordinary `FuncCall` nodes inside a `SelectStmt`. Deciding they are writes needs the server catalog (`pg_proc.provolatile`) and still misses functions that are `STABLE` but have effects or that call dblink-style remote execution. A name denylist is the best a parser can do, and it is incomplete by nature (user-defined functions, schema-qualified names, `search_path`).

PostgreSQL's own control, which the parser should sit in front of (primary source, <https://www.postgresql.org/docs/current/sql-set-transaction.html>): when a transaction is read-only, `INSERT`, `UPDATE`, `DELETE`, `MERGE`, and `COPY FROM` (non-temporary targets), all `CREATE`/`ALTER`/`DROP`, `COMMENT`, `GRANT`, `REVOKE`, `TRUNCATE`, and `EXPLAIN ANALYZE`/`EXECUTE` of those are disallowed. The same page cautions "This is a high-level notion of read-only that does not prevent all writes to disk." It does not mention `nextval`/`setval` or `set_config`, so those need their own check.

Multiple statements: per <https://www.postgresql.org/docs/current/protocol-flow.html>, the Parse message in the extended protocol "cannot include more than one SQL statement" and raises a syntax error, while the simple query protocol runs several statements as one implicit transaction. So sending every user query through the extended protocol (parameterised query in `pg`) gives a server-side single-statement guarantee that the parser's statement count only duplicates.

Suggested layering (design input for the ADR, not a decision): (1) libpg-query parse in main, reject on error, reject if not exactly one statement, allowlist top-level node types and walk the tree for writers, `INTO`, locking clauses, `EXPLAIN ANALYZE`; (2) run on the extended protocol inside `BEGIN READ ONLY` (or `SET default_transaction_read_only`); (3) a role without write privileges as the authoritative control. Layer 1 turns refusals into clear error messages before a round trip; it is not the guarantee.

## Open uncertainties

- **Volatile functions.** I did not test which side-effecting functions a read-only transaction blocks on a live server (`nextval`, `set_config`, `pg_notify`, `lo_import`, `dblink`). No PostgreSQL server was available to the probes, and the docs page does not say. Needs a live test before the guarantee wording is written.
- **Parser versus server version.** libpg_query 18 parses PG 18 grammar. Behaviour against older servers (PG 13-17 dist-tags exist, parse-only) and syntax newer than the parser was not tested; a statement valid on the server but unknown to the parser would be rejected, a statement the parser accepts and an older server rejects is harmless.
- **Electron packaging.** Loading `libpg-query.wasm` from an asar-packaged main process, and under the app's CSP in a renderer or worker, was not tried. `loadModule({ wasm })` exists for hosts that cannot read the file (`wasm/index.d.ts`).
- **Deparser coverage beyond 43 clauses.** The "23,000+ statements" claim is the maintainers' README, not verified. My 43 clauses cover the constructs named in the ticket, not every PostgreSQL expression form. The deparser's handling of precedence was probed on one `AND`/`OR` edit only.
- **node-sql-parser `master`.** Tested only the released 5.4.0. The precedence bug is in the 5.4.0 grammar; I did not check whether `master` (c1be9649, pushed 2026-07-19) changed it.
- **pgsql-ast-parser licence.** `package.json` and npm say MIT; GitHub detects none. I did not find a LICENSE file in the repo root.
- **WASM safety.** I did not test pathological inputs (very deep nesting, megabyte strings) against libpg-query for time or memory limits, nor whether a trap in the WASM instance corrupts later calls beyond the one recovery probe.
- **Performance numbers** are one query, one machine, 1000 iterations after one warm-up call.
- **libpg_query licensing for the binary.** The BSD-3 LICENSE file is what I read; whether the embedded PostgreSQL sources need the PostgreSQL licence text in the shipped notices was not checked.
- **Probe artefacts.** The scratch scripts (`rt.cjs`, `oracle.cjs`, `cls.cjs`, `nsp2.cjs`, `err.cjs`, `frag.cjs`, `prec.cjs`) are not committed; the commands and outputs above are the record. The oracle ignores `location`, `stmt_location`, `stmt_len`, `name_location`, `funcname_location`, `rexpr_list_start`, `rexpr_list_end`, `list_start`, `list_end`; before adding the last four, `IN` lists and array literals showed false differences.
