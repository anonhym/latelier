# Findings: stage pipeline as a CTE chain (issue #881)

PROTOTYPE, throwaway. Evidence: `output-15.txt` (PostgreSQL 15.20) and `output-latest.txt` (PostgreSQL 19.0, the newest `embedded-postgres` major; `SHOW server_version` reports `19.0`, so a GA release; the `-beta.N` in the npm version is the wrapper's own counter). Both runs: 27 PASS, 0 FAIL (plus INFO lines). Seed: 5k customers, 500 products, 150k orders, 300k order_items, 5k refunds. Packages: `pg@8.23.1`, `pg-cursor@2.22.1`, `embedded-postgres@15.20.0-beta.19` (alias `ep15`), `embedded-postgres@19.0.0-beta.20` (alias `epLatest`); PG binaries for darwin-arm64: downloaded tarballs 119 MB (15) and 133 MB (19); unpacked 296 MB and 340 MB.

**Verdict: the CTE chain holds up.** The plans are identical to hand-written SQL, describe works without running, and the safety wrapper behaves. The things that need design decisions are the Join column rule, the Distinct ON ordering and the "LIMIT crosses a stage" guarantee (which does not exist).

## 1. Describe without running — PASS (both versions)
Parse (unnamed statement) + Describe('S') + Sync on `client.connection`, temporarily swapping pg's own listeners so it does not choke on unexpected `rowDescription`/`parseComplete` (see `describe()` in `compile.mjs`; ~25 lines). RowDescription equals the field info of `SELECT * FROM (<sql>) q LIMIT 0` (name, type OID, typmod, table OID, attnum) for every column.
- Plain column refs keep their origin through the CTE chain: `amount -> orders.amount, typmod 786438 (numeric(12,2))`; group keys too (`orders_customer_id -> orders.customer_id`). Computed columns (`amount*2`, `upper(status)`, aggregates) have table OID 0, typmod -1 (`numeric`, not `numeric(12,2)`).
- Not executed: a heavy join+group+sort described in 0.1-0.2 ms vs 42-49 ms to run; a pipeline containing `pg_sleep(30)` described in 0.3 ms.
- `pg_prepared_statements.result_types`: absent on 15, present on 19. Even where present it gives only type names (no column names, typmod or origin), so it is not a usable mechanism.
- Errors come back as ErrorResponse with `code` and 1-based `position` (e.g. 42P01 position 15).

## 2. Inlining — PASS
- Single-ref, side-effect-free chain (filter > columns > filter): plan is a bare `Seq Scan`, no CTE Scan (both versions).
- Stage referenced twice (Union with an earlier stage, or Raw naming `{{stage:a}}`): the CTE is materialized (`Append > Seq Scan > CTE Scan > CTE Scan`). `AS NOT MATERIALIZED` removes the CTE Scan and scans twice; in this seed that was faster (12.8 vs 23.0 ms) because the filter on the second use is cheap, but in general it trades one evaluation for N.
- Volatile stage (`random()`): materialized, and PG **ignores `NOT MATERIALIZED`** for it (CTE Scan stays; two references saw identical values 1000/1000 with and without the clause). So emitting `NOT MATERIALIZED` cannot change volatile semantics. Residual theoretical caveat: a LIMIT without a total ORDER BY referenced twice could pick different rows per reference once inlined.
- Recommendation: emit nothing by default (PG inlines single-ref stages itself); optionally emit `NOT MATERIALIZED` only for stages referenced more than once by Union/Raw, as a user-visible per-stage option.

## 3. Preview up to stage k — PASS, with a correction to the expectation
Compile stages 1..k, `LIMIT 50`.
- Sort+Limit: `Limit > Gather Merge > Sort > Seq Scan`, `Sort Method: top-N heapsort` (7 ms; still reads 135k rows).
- LIMIT does not cross Group/Window/Distinct **when the input is not already ordered**: group by unindexed `amount` read 150000 rows (16 ms); window `rank() OVER (PARTITION BY status ORDER BY amount)` read 150000 rows and spilled to an external merge sort (61-69 ms); distinct on (status, amount) read 150000 (20 ms); a join-heavy group read 300k and took ~175 ms.
- **But it can cross them when an index supplies the order**: group by indexed `customer_id` read 1447 rows (0.4 ms), `row_number() OVER (PARTITION BY customer_id ORDER BY created_at)` read 82 rows, distinct on indexed columns read ~1100. That is a planner accident, so preview cost cannot be predicted from the stage kind. Previews need the time cap (check 4), not an assumption.
- Previews on the 150k-row seed are fast; the point is the shape, not absolute time.
- **EXPLAIN ANALYZE understates real preview time.** `pg-cursor` `read(50)` runs the query as a row-limited portal, which gets no parallel workers (the EXPLAIN plans above show `Gather Merge`). Measured through `preview()` (wall time incl. BEGIN/ROLLBACK/DISCARD ALL): window over unindexed key 103 ms (EXPLAIN 63 ms), heavy join group 310 ms (EXPLAIN 170 ms); on a plain query the same heavy statement takes 166 ms, 273 ms with `max_parallel_workers_per_gather = 0`, 308 ms via the cursor. Budget caps against cursor timings, roughly 1.8x the parallel plan. Cheap previews cost ~0.5 ms overhead.

## 4. Time caps — PASS
`BEGIN READ ONLY; SET LOCAL statement_timeout = 200;` + `pg-cursor` read(50), then `ROLLBACK; DISCARD ALL`. A heavy group preview (self-join on customer_id, 4.5M join rows; 326-328 ms uncapped) died at 202-203 ms with SQLSTATE 57014. The same client then ran a normal query and `SHOW statement_timeout` was back to 0 (SET LOCAL did not leak). A `DELETE ... RETURNING` raw stage is rejected with 25006 and the table is untouched. Same on both versions.

## 5. Disabled stages and error mapping — PASS
Disabled stages are skipped in compilation (next enabled stage reads from the last enabled CTE). Disabling `cols` (which defined `status_u`) makes stage `flt` fail at Describe: `42703 column "status_u" does not exist`, position 56. The compiler records `[start,end)` per stage body; `blame(position, spans)` lands in stage `flt`. The message's column name can also be searched in disabled stages to say "defined by disabled stage `cols`" (done in the prototype). A sort-key typo maps to its stage too. The text sent to Describe must be exactly the compiled SQL (any wrapper shifts offsets, so add a constant offset if wrapping).

## 6. Join collisions — PASS (rule recommended)
- Raw `SELECT prev.*, customers.*`: PG accepts a CTE with two `id` columns; the describe shows `id,...,id,...`; the next stage's `id > 10` fails with 42702 `column reference "id" is ambiguous` (blamed to the right stage). Danger: with pg's default object rows, a duplicate column is silently lost (9 values as array, 8 keys as object), so always use `rowMode: 'array'` with field metadata.
- **Recommended rule:** Join always emits `prev.*` unchanged plus the joined table's columns as `<alias>_<column>` (alias defaults to the table name, user-editable, required to be unique among the pipeline's joins). Works in the prototype: `id,customer_id,...,customers_id,customers_name,customers_country,...`; the next stage uses `customers_country` and plain `id` unambiguously. Needs the joined table's column list at compile time (catalog read, or Describe of the joined relation).
- Still collides when the same table is joined twice without a distinct alias (duplicates `customers_*`). Generic safety net: after every Describe, flag duplicate names in RowDescription and blame the stage.

## 7. Unnest — PASS
products: 500 rows, 50 NULL tags, 50 empty tags, 799 elements. `CROSS JOIN LATERAL unnest(tags)` -> 799 rows; `LEFT JOIN LATERAL unnest(tags) AS u(el) ON true` -> 899 (799 + 50 + 50). jsonb: 800 vs 900 the same way with `jsonb_array_elements`. A jsonb value that is a scalar/object fails only at run time (22023), not at Describe.

## 8. Filter after Group / Window — PASS
A plain `WHERE n > 35` stage after Group matches `HAVING` (812 rows) and PG folds it into the aggregate (`Aggregate Filter: (count(*) > 35)`). A `WHERE rn <= 3` stage after a Window works (15000 rows, max rn 3) and PG 15 and 19 both turn it into a `WindowAgg Run Condition`. No HAVING stage kind is needed.

## 9. Chain vs hand-written — PASS (5/5, both versions)
Cost and ANALYZE time (median of 3, warm); plan shapes identical in all five:
| pipeline | cost chain / hand, PG15 | exec chain / hand, PG15 | cost chain / hand, PG19 | exec chain / hand, PG19 |
|---|---|---|---|---|
| filter>join>group>sort>limit | 4262.3 / 4262.1 | 10.6 / 10.7 ms | 4265.0 / 4265.0 | 10.0 / 10.0 ms |
| window rank per customer, rank<=3 | 18636.6 / 18636.6 | 52.0 / 51.9 ms | 15945.4 / 15945.4 | 50.5 / 51.4 ms |
| unnest tags>group>sort>limit | 109.0 / 108.8 | 0.1 / 0.1 ms | 38.0 / 38.0 | 0.1 / 0.1 ms |
| distinct on (latest per customer) | 19858.0 / 19858.0 | 32.7 / 32.5 ms | 13320.4 / 13320.4 | 32.0 / 30.5 ms |
| columns>filter>union all>group>sort>limit | 4576.8 / 4572.3 | 12.2 / 12.1 ms | 3882.9 / 3880.6 | 11.2 / 11.3 ms |
Result sets hash-equal in each. Tiny cost differences come from the wider `prev.*` projection. (Re-runs vary by a few percent.)
Ordering caveat: a Sort stage is not a barrier. `Distinct ON` after a Sort stage happened to return the right rows here (via an index plan) but is not guaranteed; the Distinct stage must carry its own `orderBy` (as compiled in the prototype). Likewise only the final Sort stage's order is meaningful.

## Recommended describe mechanism
Protocol-level Parse/Describe('S')/Sync via `pg`'s `client.connection` (works on 15 and 19, ~0.2 ms, no execution, returns names, type OIDs, typmod, origin table/attnum, errors with `position`). Fallback `SELECT * FROM (<sql>) q LIMIT 0` gives identical field info but plans and (cheaply) executes; do not use `pg_prepared_statements.result_types`. Caveat: it reaches into pg internals (`client.connection`, listener swapping), so pin `pg` and cover it with an integration test; also use a dedicated connection or serialise with other queries.

## Proposed saved SQL pipeline shape
```json
{ "source": { "table": "orders", "schema": "public" },
  "stages": [
    { "id": "uuid", "kind": "filter", "enabled": true, "note": "paid only", "expr": "status = 'paid'" },
    { "id": "uuid", "kind": "join", "enabled": true, "table": "customers", "alias": "customers", "type": "inner", "on": "prev.customer_id = customers.id" },
    { "id": "uuid", "kind": "group", "enabled": true, "keys": ["customers_country"], "aggs": ["count(*) AS n"] },
    { "id": "uuid", "kind": "unnest", "enabled": true, "column": "tags", "type": "array|jsonb", "alias": "tag", "keepEmpty": false },
    { "id": "uuid", "kind": "distinct", "enabled": true, "on": ["customer_id"], "orderBy": ["customer_id", "created_at DESC"] },
    { "id": "uuid", "kind": "raw", "enabled": true, "sql": "SELECT * FROM {{prev}} WHERE ..." } ] }
```
Versus Mongo's `Stage { id, op, body, enabled, note? }`: same envelope (id, enabled, note) with `kind` instead of `op`; instead of one opaque `body` string it should carry typed per-kind fields (expressions stay SQL text, like the Filter Bar). Stage ids, not positions, are the references (`stage:<id>`) so reordering keeps Union/Raw links; a reference to a disabled or later stage is a compile error. Never persist the compiled SQL or CTE names (`s1..sN` are positional) — recompile. Persist the `source` once at pipeline level (Mongo's pipeline has a collection implicit in the tab).

## Open items
- Raw stage placeholders: prototype uses `{{prev}}` and `{{stage:<id>}}` plain substitution; decide the final syntax, escaping, and how to show the resolved CTE name in errors. Raw text is not parsed, so a stray `;` or comment can break the chain: gate with libpg_query (single SELECT statement only), since the READ ONLY wrapper only blocks writes, not e.g. `SELECT pg_sleep`/lock-taking functions (statement_timeout covers the first).
- Union is positional (`SELECT *` both sides); needs an arity/type check from Describe of both sides, or an explicit column list.
- Join needs the right-hand column list (catalog fetch / Describe) at compile time; views, schemas and quoted identifiers are not handled here (identifiers are only quoted for table/alias names).
- Group keys use `GROUP BY 1..n` ordinals; confirm that is acceptable with keys given as `expr AS alias`.
- Preview cost is unpredictable (check 3): a timeout UX and a "cap hit" message are required; consider `EXPLAIN` cost gating.
- Spans assume ASCII (PG `position` counts characters, JS string offsets count UTF-16 units).
- Multi-stage Sort-then-limit previews rely on ORDER BY inside CTEs not being optimised away; true here (PG keeps it when it affects LIMIT), but only the last Sort before the end is guaranteed.
- DISCARD ALL after every preview also drops session-level settings the app may have set (search_path, etc.): set them per-use instead.
- The 200 ms cap case in check 4 depends on machine speed (uncapped run took ~326 ms here); on a faster machine the check would need a heavier query.
- `embedded-postgres` publishes every version with a `-beta.N` wrapper suffix; the PG servers themselves report 15.20 and 19.0. Pin exact versions anyway.
- Cursor previews are not parallel (check 3), so time caps should be sized against cursor timings, or previews could use a plain `LIMIT`-ed query + `query_mode` without a cursor if parallelism matters.
