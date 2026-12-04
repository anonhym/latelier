// PROTOTYPE for issue #881 — throwaway. `node run.mjs [15|latest]` (default: both)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import Cursor from 'pg-cursor';
import { compile, describe, blame } from './compile.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DB = 'prototype_881_wipe_me';
const TARGETS = { 15: { pkg: 'ep15', port: 54881 }, latest: { pkg: 'epLatest', port: 54882 } };

const ms = (n) => `${n.toFixed(1)}ms`;
const now = () => performance.now();
const out = (...l) => console.log(...l);
function R(status, title, ...lines) {
  out(`[${status}] ${title}`);
  for (const l of lines.flat()) if (l != null) out('      ' + String(l).replaceAll('\n', '\n      '));
}

// ---------- helpers ----------
async function preview(client, sql, capMs, n = 50) {
  const t0 = now();
  await client.query('BEGIN READ ONLY');
  try {
    await client.query(`SET LOCAL statement_timeout = ${capMs}`);
    const cur = client.query(new Cursor(sql));
    const rows = await cur.read(n);
    await cur.close();
    return { rows, ms: now() - t0 };
  } finally {
    await client.query('ROLLBACK');
    await client.query('DISCARD ALL');
  }
}
async function explain(client, sql, analyze = false) {
  await client.query('BEGIN READ ONLY');
  try {
    const r = await client.query(`EXPLAIN (FORMAT JSON${analyze ? ', ANALYZE, TIMING OFF' : ''}) ${sql}`);
    return r.rows[0]['QUERY PLAN'][0];
  } finally {
    await client.query('ROLLBACK');
  }
}
function walk(plan, f, depth = 0) {
  f(plan, depth);
  for (const c of plan.Plans ?? []) walk(c, f, depth + 1);
}
const nodeTypes = (p) => { const a = []; walk(p.Plan, (n) => a.push(n['Node Type'])); return a; };
const shape = (p) => nodeTypes(p).join(' > ');
const normShape = (p) => nodeTypes(p).filter((t) => t !== 'Subquery Scan' && t !== 'CTE Scan').join(' > ');
const hasCteScan = (p) => nodeTypes(p).includes('CTE Scan');
function scanRows(p) { let r = 0; walk(p.Plan, (n) => { if (/Scan$/.test(n['Node Type']) && !/CTE|Subquery/.test(n['Node Type'])) r += n['Actual Rows'] * (n['Actual Loops'] ?? 1); }); return r; }
function sortMethods(p) { const a = []; walk(p.Plan, (n) => { if (n['Sort Method']) a.push(`${n['Node Type']}:${n['Sort Method']}`); }); return a; }
async function medianExec(client, sql, runs = 3) {
  await explain(client, sql, true); // warm
  const t = [];
  for (let i = 0; i < runs; i++) t.push((await explain(client, sql, true))['Execution Time']);
  t.sort((a, b) => a - b);
  return t[Math.floor(runs / 2)];
}
async function timeQuery(client, sql) {
  const t0 = now();
  const r = await client.query({ text: sql, rowMode: 'array' });
  return { ms: now() - t0, rows: r.rows, fields: r.fields };
}
const typeCache = new Map();
async function typeName(client, oid, mod) {
  const k = `${oid}/${mod}`;
  if (!typeCache.has(k)) typeCache.set(k, (await client.query('SELECT format_type($1::oid,$2::int) t', [oid, mod])).rows[0].t);
  return typeCache.get(k);
}
async function origin(client, tableID, columnID) {
  if (!tableID) return '-';
  const r = await client.query('SELECT $1::oid::regclass::text t, (SELECT attname FROM pg_attribute WHERE attrelid=$1::oid AND attnum=$2::int) a', [tableID, columnID]);
  return `${r.rows[0].t}.${r.rows[0].a}`;
}
async function fieldTable(client, fields) {
  const lines = [];
  for (const f of fields) lines.push(`${f.name.padEnd(18)} ${(await typeName(client, f.dataTypeID, f.dataTypeModifier)).padEnd(16)} typmod=${String(f.dataTypeModifier).padEnd(7)} origin=${await origin(client, f.tableID, f.columnID)}`);
  return lines;
}
async function catalogFor(client, tables) {
  const cat = {};
  for (const t of tables) cat[t] = (await client.query('SELECT column_name FROM information_schema.columns WHERE table_name=$1 ORDER BY ordinal_position', [t])).rows.map((r) => r.column_name);
  return cat;
}
const st = (id, kind, body = {}, enabled = true) => ({ id, kind, enabled, ...body });
const excerpt = (sql, pos) => { const p = Number(pos) - 1; const ls = sql.lastIndexOf('\n', p) + 1; const le = sql.indexOf('\n', p); const line = sql.slice(ls, le < 0 ? undefined : le); return `${line}\n${' '.repeat(p - ls)}^`; };
const sh = (sql) => sql.replace(/\s+/g, ' ').trim();
const md5of = async (client, sql) => (await client.query(`SELECT md5(string_agg(x::text,'|' ORDER BY x::text)) h, count(*) n FROM (${sql}) x`)).rows[0];

// ---------- seed ----------
async function seed(c) {
  await c.query(`
SELECT setseed(0.42);
CREATE TABLE customers(id serial PRIMARY KEY, name text NOT NULL, country text NOT NULL, email text);
INSERT INTO customers(name,country,email) SELECT 'cust '||g, (ARRAY['CA','US','FR','DE','JP','BR'])[1+g%6], 'c'||g||'@example.com' FROM generate_series(1,5000) g;
CREATE TABLE products(id serial PRIMARY KEY, name text NOT NULL, tags text[], attrs jsonb);
INSERT INTO products(name,tags,attrs) SELECT 'prod '||g,
  CASE WHEN g%10=0 THEN NULL WHEN g%10=1 THEN '{}'::text[]
       ELSE ARRAY(SELECT (ARRAY['red','blue','green','sale','new','eco'])[1+(g*k)%6] FROM generate_series(1,1+g%3) k) END,
  CASE WHEN g%10=2 THEN NULL WHEN g%10=3 THEN '[]'::jsonb
       ELSE jsonb_build_array(jsonb_build_object('k','a','v',g%5), jsonb_build_object('k','b','v',g%7)) END
FROM generate_series(1,500) g;
CREATE TABLE orders(id serial PRIMARY KEY, customer_id int NOT NULL REFERENCES customers(id), created_at timestamptz NOT NULL, status text NOT NULL, amount numeric(12,2) NOT NULL);
INSERT INTO orders(customer_id,created_at,status,amount)
  SELECT 1+(random()*4999)::int, now() - (random()*730 || ' days')::interval,
         (ARRAY['paid','paid','paid','pending','refunded','cancelled'])[1+(random()*5)::int], round((random()*500)::numeric,2)
  FROM generate_series(1,150000);
CREATE TABLE order_items(id serial PRIMARY KEY, order_id int NOT NULL REFERENCES orders(id), product_id int NOT NULL REFERENCES products(id), qty int NOT NULL, unit_price numeric(10,2) NOT NULL);
INSERT INTO order_items(order_id,product_id,qty,unit_price)
  SELECT 1+(random()*149999)::int, 1+(random()*499)::int, 1+(random()*4)::int, round((random()*100)::numeric,2) FROM generate_series(1,300000);
CREATE TABLE refunds(customer_id int NOT NULL, amount numeric(12,2) NOT NULL);
INSERT INTO refunds SELECT 1+(random()*4999)::int, round((random()*300)::numeric,2) FROM generate_series(1,5000);
CREATE INDEX ON orders(customer_id); CREATE INDEX ON orders(created_at); CREATE INDEX ON order_items(order_id);
ANALYZE;`);
}

// ---------- checks ----------
async function check1(c, cat) {
  out('\n=== 1. Describe without running (Parse + Describe(S) + Sync) ===');
  const colsPipe = { source: 'orders', stages: [st('a', 'columns', { items: ['id', 'customer_id', 'status', 'amount', 'amount*2 AS dbl', "upper(status) AS st", 'created_at'] })] };
  const heavy = { source: 'order_items', stages: [
    st('j', 'join', { table: 'orders', type: 'inner', on: 'prev.order_id = orders.id' }),
    st('g', 'group', { keys: ['orders_customer_id'], aggs: ['sum(qty*unit_price) AS revenue', 'count(*) AS n'] }),
    st('s', 'sort', { keys: ['revenue DESC'] })] };
  for (const [label, pipe] of [['plain-ref + computed columns', colsPipe], ['heavy join+group+sort', heavy]]) {
    const { sql } = compile(pipe, { catalog: cat });
    const t0 = now(); const d = await describe(c, sql); const dms = now() - t0;
    const lim0 = await c.query(`SELECT * FROM (${sql}) q LIMIT 0`);
    const same = d.fields.length === lim0.fields.length && d.fields.every((f, i) => { const g = lim0.fields[i]; return f.name === g.name && f.dataTypeID === g.dataTypeID && f.dataTypeModifier === g.dataTypeModifier && f.tableID === g.tableID && f.columnID === g.columnID; });
    R(same && !d.error ? 'PASS' : 'FAIL', `describe == "SELECT * FROM (...) q LIMIT 0" field info  [${label}]  describe took ${ms(dms)}, params=${JSON.stringify(d.paramTypes)}`, 'SQL: ' + sh(sql), await fieldTable(c, d.fields));
  }
  // not executed? heavy: time describe vs execute; plus pg_sleep(30) stage
  const { sql: hsql } = compile(heavy, { catalog: cat });
  const t0 = now(); await describe(c, hsql); const dms = now() - t0;
  const ex = await timeQuery(c, hsql);
  const slow = compile({ source: 'orders', stages: [st('r', 'raw', { sql: 'SELECT *, pg_sleep(30) AS z FROM {{prev}}' })] });
  const t1 = now(); const sd = await describe(c, slow.sql); const sms = now() - t1;
  R(dms < ex.ms / 3 && sms < 1000 ? 'PASS' : 'FAIL', 'describe does not execute', `heavy pipeline: describe ${ms(dms)} vs execute ${ms(ex.ms)}`, `pipeline containing pg_sleep(30) described in ${ms(sms)} (fields: ${sd.fields.map((f) => f.name).join(',')})`);
  // pg_prepared_statements.result_types
  const col = await c.query(`SELECT attname FROM pg_attribute WHERE attrelid='pg_prepared_statements'::regclass AND attnum>0 AND NOT attisdropped`);
  const has = col.rows.some((r) => r.attname === 'result_types');
  let rt = null;
  if (has) {
    await c.query(`PREPARE p881 AS ${compile(colsPipe).sql}`);
    rt = (await c.query(`SELECT result_types::text t FROM pg_prepared_statements WHERE name='p881'`)).rows[0].t;
    await c.query('DEALLOCATE p881');
  }
  R('INFO', `pg_prepared_statements.result_types exists: ${has}`, rt ? `SQL-level PREPARE gives types only (no names/typmod/origin): ${rt}` : null, `columns: ${col.rows.map((r) => r.attname).join(', ')}`);
  // error path
  const bad = await describe(c, 'SELECT * FROM nope');
  R(bad.error?.code === '42P01' ? 'PASS' : 'FAIL', 'describe surfaces errors with code+position', `code=${bad.error?.code} position=${bad.error?.position} message=${bad.error?.message}`);
}

async function check2(c) {
  out('\n=== 2. CTE inlining ===');
  const cases = [
    ['A single-ref, side-effect-free chain (filter>columns>filter)', { source: 'orders', stages: [st('a', 'filter', { expr: "status='paid'" }), st('b', 'columns', { items: ['customer_id', 'amount'] }), st('c', 'filter', { expr: 'amount > 400' })] }],
    ['B stage referenced twice via Union(stage:a)', { source: 'orders', stages: [st('a', 'columns', { items: ['customer_id', 'amount'] }), st('b', 'filter', { expr: 'amount > 400' }), st('c', 'union', { stage: 'a', all: true })] }],
    ['C stage referenced twice via Raw {{stage:a}}', { source: 'orders', stages: [st('a', 'filter', { expr: "status='paid'" }), st('b', 'columns', { items: ['customer_id', 'amount'] }), st('c', 'raw', { sql: 'SELECT * FROM {{prev}} UNION ALL SELECT customer_id, amount FROM {{stage:a}}' })] }],
    ['D volatile random() in a stage, single ref', { source: 'orders', stages: [st('a', 'window', { expr: 'random()', alias: 'r' }), st('b', 'filter', { expr: 'r < 0.5' })] }],
  ];
  for (const [label, pipe] of cases) {
    const def = compile(pipe), nm = compile(pipe, { notMaterialized: true });
    const [pd, pn] = [await explain(c, def.sql, true), await explain(c, nm.sql, true)];
    out(`  -- ${label}`);
    out(`     default            : CTE Scan=${hasCteScan(pd)}  exec=${ms(pd['Execution Time'])}  shape=${shape(pd)}`);
    out(`     NOT MATERIALIZED   : CTE Scan=${hasCteScan(pn)}  exec=${ms(pn['Execution Time'])}  shape=${shape(pn)}`);
  }
  const A = compile(cases[0][1]);
  R(!hasCteScan(await explain(c, A.sql)) ? 'PASS' : 'FAIL', 'A: single-ref side-effect-free chain has no CTE Scan (fully inlined)');
  // semantic safety demo with volatile referenced twice
  const vp = { source: 'orders', stages: [
    st('a', 'window', { expr: 'random()', alias: 'r' }),
    st('b', 'raw', { sql: 'SELECT x.id, x.r AS r1, y.r AS r2 FROM {{stage:a}} x JOIN {{stage:a}} y ON x.id=y.id WHERE x.id <= 1000' }),
    st('c', 'filter', { expr: 'r1 = r2' })] };
  const cnt = async (opt) => (await c.query(`SELECT count(*)::int n FROM (${compile(vp, opt).sql}) q`)).rows[0].n;
  const m = await cnt({}), n = await cnt({ notMaterialized: true });
  const vpn = await explain(c, compile(vp, { notMaterialized: true }).sql);
  R(m === 1000 && n === 1000 && hasCteScan(vpn) ? 'PASS' : 'FAIL', 'volatile stage referenced twice: PG ignores NOT MATERIALIZED and keeps the CTE (shared random() values)', `rows where both references saw the same random(): materialized=${m}/1000, NOT MATERIALIZED=${n}/1000; CTE Scan still in plan with NOT MATERIALIZED: ${hasCteScan(vpn)}`,
    'So emitting NOT MATERIALIZED never changes volatile semantics (the planner refuses to inline volatile CTEs). Remaining caveat: a stage with LIMIT but no total ORDER BY referenced twice could in theory pick different rows per reference once inlined; and each reference re-runs the stage (exec times above: B/C).');
}

async function check3(c) {
  out('\n=== 3. Preview up to stage k (+ LIMIT 50) ===');
  const base = [
    ['sort+limit: filter > sort(amount DESC)', [st('a', 'filter', { expr: "status <> 'cancelled'" }), st('b', 'sort', { keys: ['amount DESC', 'id'] })]],
    ['baseline: filter only', [st('a', 'filter', { expr: "status = 'paid'" })]],
    ['group (indexed key): group by customer_id', [st('a', 'group', { keys: ['customer_id'], aggs: ['count(*) AS n', 'sum(amount) AS total'] })]],
    ['group (unindexed key): group by amount', [st('a', 'group', { keys: ['amount'], aggs: ['count(*) AS n'] })]],
    ['window (indexed order): row_number over customer', [st('a', 'window', { expr: 'row_number() OVER (PARTITION BY customer_id ORDER BY created_at)', alias: 'rn' })]],
    ['window (unindexed): rank over status by amount', [st('a', 'window', { expr: 'rank() OVER (PARTITION BY status ORDER BY amount)', alias: 'rk' })]],
    ['distinct (indexed key): customer_id, status', [st('a', 'columns', { items: ['customer_id', 'status'] }), st('b', 'distinct')]],
    ['distinct (unindexed): status, amount', [st('a', 'columns', { items: ['status', 'amount'] }), st('b', 'distinct')]],
    ['heavy group over join: orders x orders on customer_id', [st('a', 'raw', { sql: 'SELECT a.status, count(*) AS n FROM {{prev}} a JOIN orders b ON a.customer_id=b.customer_id GROUP BY 1' })]],
  ];
  for (const [label, stages] of base) {
    const { sql } = compile({ source: 'orders', stages }, { limit: 50 });
    const p = await explain(c, sql, true);
    let pv = 'n/a';
    try { pv = ms((await preview(c, sql, 600000)).ms); } catch (e) { pv = e.code; }
    out(`  -- ${label}\n     preview() wall=${pv} (cursor read(50), incl. BEGIN/ROLLBACK/DISCARD)  EXPLAIN ANALYZE exec=${ms(p['Execution Time'])}  base-scan rows read=${scanRows(p)}  sorts=${JSON.stringify(sortMethods(p))}\n     shape=${shape(p)}`);
  }
  const P = async (i) => explain(c, compile({ source: 'orders', stages: base[i][1] }, { limit: 50 }).sql, true);
  const byLabel = Object.fromEntries(base.map((b, i) => [b[0].split(':')[0], i]));
  const p0 = await P(0);
  R(sortMethods(p0).some((s) => s.includes('top-N heapsort')) ? 'PASS' : 'FAIL', 'Sort+Limit uses top-N heapsort', sortMethods(p0));
  for (const k of ['group (unindexed key)', 'window (unindexed)', 'distinct (unindexed)']) {
    const p = await P(byLabel[k]);
    R(scanRows(p) >= 150000 ? 'PASS' : 'FAIL', `${k}: LIMIT does not cross the stage (whole input processed to return 50 rows)`, `base rows read=${scanRows(p)} exec=${ms(p['Execution Time'])}`);
  }
  for (const k of ['group (indexed key)', 'window (indexed order)', 'distinct (indexed key)']) {
    const p = await P(byLabel[k]);
    R('INFO', `${k}: planner MAY stream when an index delivers the order, so the LIMIT does cross — a plan accident, not a guarantee`, `base rows read=${scanRows(p)} exec=${ms(p['Execution Time'])}`);
  }
}

async function check4(c) {
  out('\n=== 4. Time cap: READ ONLY + SET LOCAL statement_timeout=200 ===');
  const heavy = compile({ source: 'orders', stages: [st('a', 'raw', { sql: 'SELECT a.status, count(*) AS n FROM {{prev}} a JOIN orders b ON a.customer_id=b.customer_id GROUP BY 1' })] }, { limit: 50 }).sql;
  const unc = await preview(c, heavy, 600000);
  const plain = await timeQuery(c, heavy);
  await c.query('SET max_parallel_workers_per_gather = 0');
  const noPar = await timeQuery(c, heavy);
  await c.query('RESET max_parallel_workers_per_gather');
  R('INFO', 'cursor previews run without parallel workers (portal with row limit)', `same heavy query: plain query ${ms(plain.ms)}; plain with max_parallel_workers_per_gather=0 ${ms(noPar.ms)}; via preview() cursor ${ms(unc.ms)}`);
  let err = null; const t0 = now();
  try { await preview(c, heavy, 200); } catch (e) { err = e; }
  const dt = now() - t0;
  R(err?.code === '57014' ? 'PASS' : 'FAIL', `heavy group preview killed at 200ms cap (same preview with no cap takes ${ms(unc.ms)})`, `SQLSTATE=${err?.code} message="${err?.message}" wall=${ms(dt)}`);
  const ok = await preview(c, 'SELECT id, status FROM orders ORDER BY id', 200, 3);
  const to = (await c.query('SHOW statement_timeout')).rows[0].statement_timeout;
  R(ok.rows.length === 3 && to === '0' ? 'PASS' : 'FAIL', 'same client after ROLLBACK + DISCARD ALL runs a normal query; SET LOCAL did not leak', `rows=${JSON.stringify(ok.rows)} statement_timeout now=${to}`);
  let werr = null;
  try { await preview(c, 'DELETE FROM refunds RETURNING *', 200); } catch (e) { werr = e; }
  R(werr?.code === '25006' ? 'PASS' : 'FAIL', 'READ ONLY wrapper rejects writes (Raw stage safety net)', `SQLSTATE=${werr?.code} ${werr?.message}`);
  const cnt = (await c.query('SELECT count(*)::int n FROM refunds')).rows[0].n;
  out(`      refunds rows still ${cnt}`);
}

async function check5(c) {
  out('\n=== 5. Disabled stages + error mapping via spans ===');
  const mk = (en) => ({ source: 'orders', stages: [
    st('cols', 'columns', { items: ['id', 'customer_id', 'status', 'amount', "upper(status) AS status_u"] }, en),
    st('flt', 'filter', { expr: "status_u = 'PAID'" }),
    st('srt', 'sort', { keys: ['amount DESC'] })] });
  const okc = compile(mk(true)); const okd = await describe(c, okc.sql);
  R(!okd.error ? 'PASS' : 'FAIL', 'all enabled: describes fine', okd.fields?.map((f) => f.name).join(','));
  const { sql, spans } = compile(mk(false));
  out('      SQL with stage `cols` disabled:\n' + sql.split('\n').map((l) => '        | ' + l).join('\n'));
  const d = await describe(c, sql);
  const b = d.error ? blame(d.error.position, spans) : null;
  const col = /column "([^"]+)"/.exec(d.error?.message ?? '')?.[1];
  const culprit = col ? mk(false).stages.filter((s) => s.enabled === false && JSON.stringify(s).includes(col)).map((s) => s.id) : [];
  R(b?.stageId === 'flt' ? 'PASS' : 'FAIL', 'describe error mapped back to the stage', `error: ${d.error?.code} "${d.error?.message}" position=${d.error?.position}`, excerpt(sql, d.error.position), `blamed stage: ${b?.stageId} (${b?.kind}, ${b?.cte}); disabled stages mentioning "${col}": ${JSON.stringify(culprit)}`);
  const bad = { source: 'orders', stages: [st('a', 'filter', { expr: "status = 'paid'" }), st('b', 'sort', { keys: ['no_such_col DESC'] })] };
  const bc = compile(bad); const bd = await describe(c, bc.sql); const bb = blame(bd.error.position, bc.spans);
  R(bb?.stageId === 'b' ? 'PASS' : 'FAIL', 'second error shape (sort key typo) also mapped', `${bd.error.code} "${bd.error.message}" -> stage ${bb?.stageId}`);
}

async function check6(c, cat) {
  out('\n=== 6. Join column collisions ===');
  const join = st('j', 'join', { table: 'customers', type: 'inner', on: 'prev.customer_id = customers.id' });
  const raw = compile({ source: 'orders', stages: [join] }, { joinMode: 'raw' });
  const d = await describe(c, raw.sql);
  const names = d.fields.map((f) => f.name);
  R('INFO', 'raw mode (SELECT prev.*, customers.*): CTE with duplicate column names is accepted', 'SQL: ' + sh(raw.sql), `RowDescription names: ${names.join(',')}`);
  const r = await c.query({ text: raw.sql + ' LIMIT 1', rowMode: 'array' });
  const o = await c.query(raw.sql + ' LIMIT 1');
  out(`      row as array has ${r.rows[0].length} values; as object only ${Object.keys(o.rows[0]).length} keys -> object-mode clients silently lose a duplicate column`);
  const amb = compile({ source: 'orders', stages: [join, st('f', 'filter', { expr: 'id > 10' })] }, { joinMode: 'raw' });
  const ad = await describe(c, amb.sql);
  R(ad.error?.code === '42702' ? 'PASS' : 'FAIL', 'next stage referencing `id` -> ambiguous', `${ad.error?.code} "${ad.error?.message}" -> blames stage ${blame(ad.error.position, amb.spans)?.stageId}`);
  const pre = compile({ source: 'orders', stages: [join, st('f', 'filter', { expr: "id > 10 AND customers_country = 'CA'" })] }, { catalog: cat });
  const pd = await describe(c, pre.sql);
  const pdup = names.length !== new Set(pd.fields.map((f) => f.name)).size;
  R(!pd.error && !pdup ? 'PASS' : 'FAIL', 'prefix rule: prev.* kept as-is, joined columns emitted as <alias>_<col>', 'SQL: ' + sh(pre.sql), `columns: ${pd.fields.map((f) => f.name).join(',')}`);
  const twice = compile({ source: 'orders', stages: [join, st('j2', 'join', { table: 'customers', type: 'left', on: 'prev.customer_id = customers.id' })] }, { catalog: cat });
  const td = await describe(c, twice.sql);
  const dupNames = td.fields.map((f) => f.name).filter((n, i, a) => a.indexOf(n) !== i);
  R('INFO', 'prefix rule still collides when the same table is joined twice with no alias (and prev already has customers_*)', `duplicate names in RowDescription: ${JSON.stringify([...new Set(dupNames)])} -> require unique alias; detect duplicates generically from describe`);
}

async function check7(c) {
  out('\n=== 7. Unnest keep/drop empty ===');
  const n = async (sql) => (await c.query(`SELECT count(*)::int n FROM (${sql}) q`)).rows[0].n;
  const stats = (await c.query(`SELECT count(*)::int total, count(*) FILTER (WHERE tags IS NULL)::int tags_null, count(*) FILTER (WHERE cardinality(tags)=0)::int tags_empty, coalesce(sum(cardinality(tags)),0)::int tag_elems,
     count(*) FILTER (WHERE attrs IS NULL)::int attrs_null, count(*) FILTER (WHERE jsonb_array_length(attrs)=0)::int attrs_empty, coalesce(sum(jsonb_array_length(attrs)),0)::int attr_elems FROM products`)).rows[0];
  out('      products: ' + JSON.stringify(stats));
  for (const [col, type, elems, nul, emp] of [['tags', 'array', stats.tag_elems, stats.tags_null, stats.tags_empty], ['attrs', 'jsonb', stats.attr_elems, stats.attrs_null, stats.attrs_empty]]) {
    const drop = compile({ source: 'products', stages: [st('u', 'unnest', { column: col, type, alias: 'el' })] });
    const keep = compile({ source: 'products', stages: [st('u', 'unnest', { column: col, type, alias: 'el', keepEmpty: true })] });
    const [nd, nk] = [await n(drop.sql), await n(keep.sql)];
    R(nd === elems && nk === elems + nul + emp ? 'PASS' : 'FAIL', `${type} (${col}): CROSS JOIN LATERAL drops, LEFT JOIN LATERAL ... ON true keeps`, `rows drop=${nd} (= element count ${elems}); keep=${nk} (= ${elems} + ${nul} NULL + ${emp} empty)`, 'keep SQL: ' + sh(keep.sql));
  }
  let e = null;
  try { await c.query(`SELECT jsonb_array_elements('1'::jsonb)`); } catch (x) { e = x; }
  R('INFO', 'jsonb column holding a scalar/object makes jsonb_array_elements fail at run time (not at describe)', `${e?.code} ${e?.message}`);
}

async function check8(c) {
  out('\n=== 8. Filter after Group / Window (plain WHERE on CTE column) ===');
  const g = compile({ source: 'orders', stages: [st('g', 'group', { keys: ['customer_id'], aggs: ['count(*) AS n'] }), st('f', 'filter', { expr: 'n > 35' })] });
  const gn = (await c.query(`SELECT count(*)::int n FROM (${g.sql}) q`)).rows[0].n;
  const hn = (await c.query('SELECT count(*)::int n FROM (SELECT customer_id FROM orders GROUP BY 1 HAVING count(*) > 35) q')).rows[0].n;
  const gp = await explain(c, g.sql);
  let having = null; walk(gp.Plan, (n) => { if (n.Filter && /count/.test(n.Filter)) having = `${n['Node Type']} Filter: ${n.Filter}`; });
  R(gn === hn ? 'PASS' : 'FAIL', 'Filter after Group', `rows chain=${gn} vs HAVING=${hn}`, `PG folded the WHERE into: ${having}`, 'SQL: ' + sh(g.sql));
  const w = compile({ source: 'orders', stages: [st('w', 'window', { expr: 'row_number() OVER (PARTITION BY customer_id ORDER BY amount DESC, id)', alias: 'rn' }), st('f', 'filter', { expr: 'rn <= 3' })] });
  const wn = (await c.query(`SELECT count(*)::int n, max(rn)::int mx FROM (${w.sql}) q`)).rows[0];
  const wp = await explain(c, w.sql, true);
  let rc = null; walk(wp.Plan, (n) => { if (n['Run Condition']) rc = `${n['Node Type']} Run Condition: ${n['Run Condition']}`; });
  R(wn.mx === 3 ? 'PASS' : 'FAIL', 'Filter after Window', `rows=${wn.n} max(rn)=${wn.mx}`, `window run-condition pushdown: ${rc ?? 'none (filter applied after WindowAgg)'}`, 'SQL: ' + sh(w.sql));
}

async function check9(c, cat) {
  out('\n=== 9. CTE chain vs hand-written SQL ===');
  const cases = [
    ['P1 filter>join>group>sort>limit', { source: 'orders', stages: [st('f', 'filter', { expr: "status='paid' AND created_at >= now() - interval '365 days'" }), st('j', 'join', { table: 'customers', type: 'inner', on: 'prev.customer_id = customers.id' }), st('g', 'group', { keys: ['customers_country'], aggs: ['count(*) AS n', 'sum(amount) AS s'] }), st('s', 'sort', { keys: ['s DESC'] }), st('l', 'limit', { n: 10 })] },
      "SELECT c.country AS customers_country, count(*) AS n, sum(o.amount) AS s FROM orders o JOIN customers c ON o.customer_id=c.id WHERE o.status='paid' AND o.created_at >= now() - interval '365 days' GROUP BY c.country ORDER BY s DESC LIMIT 10"],
    ['P2 window rank per customer, rank<=3', { source: 'orders', stages: [st('w', 'window', { expr: 'rank() OVER (PARTITION BY customer_id ORDER BY amount DESC, id)', alias: 'rk' }), st('f', 'filter', { expr: 'rk <= 3' })] },
      'SELECT * FROM (SELECT o.*, rank() OVER (PARTITION BY customer_id ORDER BY amount DESC, id) AS rk FROM orders o) t WHERE rk <= 3'],
    ['P3 unnest tags > group count > sort > limit', { source: 'products', stages: [st('u', 'unnest', { column: 'tags', type: 'array', alias: 'tag' }), st('g', 'group', { keys: ['tag'], aggs: ['count(*) AS n'] }), st('s', 'sort', { keys: ['n DESC', 'tag'] }), st('l', 'limit', { n: 10 })] },
      'SELECT t AS tag, count(*) AS n FROM products p CROSS JOIN LATERAL unnest(p.tags) AS t GROUP BY t ORDER BY n DESC, tag LIMIT 10'],
    ['P4 distinct on (latest order per customer)', { source: 'orders', stages: [st('d', 'distinct', { on: ['customer_id'], orderBy: ['customer_id', 'created_at DESC', 'id'] })] },
      'SELECT DISTINCT ON (customer_id) * FROM orders ORDER BY customer_id, created_at DESC, id'],
    ['P5 columns>filter>union all (refunds)>group>sort>limit', { source: 'orders', stages: [st('c', 'columns', { items: ['customer_id', 'amount'] }), st('f', 'filter', { expr: 'amount > 100' }), st('u', 'union', { table: 'refunds', all: true }), st('g', 'group', { keys: ['customer_id'], aggs: ['sum(amount) AS total'] }), st('s', 'sort', { keys: ['total DESC', 'customer_id'] }), st('l', 'limit', { n: 20 })] },
      'SELECT customer_id, sum(amount) AS total FROM (SELECT customer_id, amount FROM orders WHERE amount > 100 UNION ALL SELECT * FROM refunds) u GROUP BY customer_id ORDER BY total DESC, customer_id LIMIT 20'],
  ];
  for (const [label, pipe, hand] of cases) {
    const { sql } = compile(pipe, { catalog: cat });
    const [pc, ph] = [await explain(c, sql, false), await explain(c, hand, false)];
    const [tc, th] = [await medianExec(c, sql), await medianExec(c, hand)];
    const [hc, hh] = [await md5of(c, sql), await md5of(c, hand)];
    const same = shape(pc) === shape(ph), norm = normShape(pc) === normShape(ph);
    R(same || norm ? 'PASS' : 'INFO', `${label}`,
      `cost  chain=${pc.Plan['Total Cost'].toFixed(1)}  hand=${ph.Plan['Total Cost'].toFixed(1)}`,
      `exec  chain=${ms(tc)}  hand=${ms(th)}  (median of 3, warm)`,
      `shape identical=${same}; identical ignoring Subquery/CTE Scan=${norm}`,
      `chain: ${shape(pc)}`, `hand : ${shape(ph)}`,
      `results equal=${hc.h === hh.h} (rows ${hc.n} vs ${hh.n})`);
  }
  // Sort stage is not an ordering barrier for a later Distinct ON
  const sd = { source: 'orders', stages: [st('s', 'sort', { keys: ['customer_id', 'created_at DESC', 'id'] }), st('d', 'distinct', { on: ['customer_id'] })] };
  const exp = await md5of(c, 'SELECT DISTINCT ON (customer_id) * FROM orders ORDER BY customer_id, created_at DESC, id');
  const got = await md5of(c, compile(sd).sql);
  const sp = await explain(c, compile(sd).sql);
  R('INFO', `Sort stage followed by Distinct-on WITHOUT its own orderBy: matches the explicit-ORDER-BY result = ${got.h === exp.h} (a plan accident, not a guarantee)`, `chain shape: ${shape(sp)}`, 'Rule: Distinct ON stage must carry its own orderBy; ORDER BY in an earlier stage is a hint at best.');
}

// ---------- driver ----------
async function runOne(key) {
  const { pkg, port } = TARGETS[key];
  const EP = (await import(pkg)).default;
  const dir = path.join(HERE, `data-${key}`);
  fs.rmSync(dir, { recursive: true, force: true });
  const ep = new EP({ databaseDir: dir, user: 'postgres', password: 'pw', port, persistent: true, onLog: () => {}, onError: () => {} });
  await ep.initialise();
  await ep.start();
  let c;
  try {
    await ep.createDatabase(DB);
    c = new pg.Client({ host: 'localhost', port, user: 'postgres', password: 'pw', database: DB });
    await c.connect();
    const ver = (await c.query('SHOW server_version')).rows[0].server_version;
    out(`\n############ PostgreSQL ${ver}  (embedded-postgres alias ${pkg}, port ${port}) ############`);
    const t0 = now(); await seed(c);
    const cnt = (await c.query('SELECT (SELECT count(*) FROM orders) o,(SELECT count(*) FROM order_items) oi,(SELECT count(*) FROM customers) c,(SELECT count(*) FROM products) p')).rows[0];
    out(`seeded in ${ms(now() - t0)}: ${JSON.stringify(cnt)}`);
    const cat = await catalogFor(c, ['customers', 'orders', 'products', 'order_items', 'refunds']);
    for (const f of [() => check1(c, cat), () => check2(c), () => check3(c), () => check4(c), () => check5(c), () => check6(c, cat), () => check7(c), () => check8(c), () => check9(c, cat)]) {
      try { await f(); } catch (e) { R('FAIL', `check crashed: ${e.stack}`); }
    }
  } finally {
    if (c) await c.end().catch(() => {});
    await ep.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

const arg = process.argv[2];
if (arg && !['15', 'latest', '19'].includes(arg)) throw new Error(`usage: node run.mjs [15|latest|19]`);
const keys = arg ? [arg === '15' ? '15' : 'latest'] : ['15', 'latest'];
for (const k of keys) await runOne(k);
