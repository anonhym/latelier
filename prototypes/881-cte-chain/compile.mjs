// PROTOTYPE for issue #881 — throwaway. Stage pipeline -> WITH s1 AS (...), s2 AS (...) SELECT * FROM sN
// Stage: { id, kind, enabled, ...body }. Pipeline: { source: 'table', stages: [...] }.

const q = (s) => '"' + String(s).replace(/"/g, '""') + '"';
const int = (n) => {
  if (!Number.isInteger(n) || n < 0) throw new Error(`expected non-negative integer, got ${n}`);
  return n;
};

function stageSql(st, prev, names, ctx) {
  const from = `FROM ${prev} AS prev`;
  switch (st.kind) {
    case 'filter':
      return `SELECT * ${from}\n  WHERE (${st.expr})`;
    case 'columns':
      return `SELECT ${(st.items ?? ['*']).join(', ')} ${from}`;
    case 'join': {
      const t = st.table;
      const a = st.alias ?? t;
      const jt = st.type === 'left' ? 'LEFT JOIN' : 'JOIN';
      let sel;
      if ((ctx.joinMode ?? 'prefix') === 'raw') {
        sel = `prev.*, ${q(a)}.*`;
      } else {
        const cols = ctx.catalog?.[t];
        if (!cols) throw new Error(`join: no catalog columns for table ${t}`);
        sel = 'prev.*, ' + cols.map((c) => `${q(a)}.${q(c)} AS ${q(`${a}_${c}`)}`).join(', ');
      }
      return `SELECT ${sel} ${from}\n  ${jt} ${q(t)} AS ${q(a)} ON ${st.on}`;
    }
    case 'group': {
      const keys = st.keys ?? [];
      const sel = [...keys, ...(st.aggs ?? [])].join(', ');
      const gb = keys.length ? `\n  GROUP BY ${keys.map((_, i) => i + 1).join(', ')}` : '';
      return `SELECT ${sel} ${from}${gb}`;
    }
    case 'window':
      return `SELECT prev.*, ${st.expr} AS ${q(st.alias)} ${from}`;
    case 'sort':
      return `SELECT * ${from}\n  ORDER BY ${st.keys.join(', ')}`;
    case 'limit':
      return `SELECT * ${from}\n  LIMIT ${int(st.n)}${st.offset ? ` OFFSET ${int(st.offset)}` : ''}`;
    case 'distinct': {
      const on = st.on?.length ? ` ON (${st.on.join(', ')})` : '';
      const ob = st.orderBy?.length ? `\n  ORDER BY ${st.orderBy.join(', ')}` : '';
      return `SELECT DISTINCT${on} * ${from}${ob}`;
    }
    case 'union': {
      let src;
      if (st.table) src = q(st.table);
      else {
        src = names.get(st.stage);
        if (!src) throw new Error(`union: stage ${st.stage} is not an earlier enabled stage`);
      }
      return `SELECT * ${from}\n  UNION${st.all ? ' ALL' : ''}\n  SELECT * FROM ${src}`;
    }
    case 'unnest': {
      const alias = st.alias ?? `${st.column}_item`;
      const fn = st.type === 'jsonb' ? 'jsonb_array_elements' : 'unnest';
      const lat = `${fn}(prev.${q(st.column)}) AS u(${q(alias)})`;
      return st.keepEmpty
        ? `SELECT prev.*, u.${q(alias)} ${from}\n  LEFT JOIN LATERAL ${lat} ON true`
        : `SELECT prev.*, u.${q(alias)} ${from}\n  CROSS JOIN LATERAL ${lat}`;
    }
    case 'raw':
      return st.sql
        .replaceAll('{{prev}}', prev)
        .replace(/\{\{stage:([^}]+)\}\}/g, (_, id) => {
          const n = names.get(id);
          if (!n) throw new Error(`raw: stage ${id} is not an earlier enabled stage`);
          return n;
        });
    default:
      throw new Error(`unknown stage kind ${st.kind}`);
  }
}

/** -> { sql, spans: [{stageId, kind, cte, start, end}] }  (start/end are 0-based offsets into sql) */
export function compile(pipeline, opts = {}) {
  const { source, stages } = pipeline;
  const { upTo = stages.length, limit = null, notMaterialized = false, joinMode = 'prefix', catalog = {} } = opts;
  const active = stages.slice(0, upTo).filter((s) => s.enabled !== false);
  const lim = limit != null ? `\nLIMIT ${int(limit)}` : '';
  if (!active.length) return { sql: `SELECT * FROM ${q(source)}${lim}`, spans: [] };
  let out = 'WITH ';
  const spans = [];
  const names = new Map();
  let prev = q(source);
  active.forEach((st, i) => {
    const name = `s${i + 1}`;
    const body = stageSql(st, prev, names, { joinMode, catalog });
    out += `${i ? ',\n' : ''}${name} AS ${notMaterialized ? 'NOT MATERIALIZED ' : ''}(\n  `;
    const start = out.length;
    out += body;
    spans.push({ stageId: st.id, kind: st.kind, cte: name, start, end: out.length });
    out += '\n)';
    names.set(st.id, name);
    prev = name;
  });
  out += `\nSELECT * FROM ${prev}${lim}`;
  return { sql: out, spans };
}

/** pg reports `position` as a 1-based character offset into the statement text that was sent. */
export function blame(position, spans) {
  const p = Number(position) - 1;
  return spans.find((s) => p >= s.start && p < s.end) ?? null;
}

// ---- describe without running: Parse + Describe(statement) + Sync over pg's internal connection ----
const EVENTS = ['rowDescription', 'parameterDescription', 'noData', 'parseComplete', 'errorMessage', 'readyForQuery', 'notice'];
export function describe(client, text) {
  const con = client.connection;
  const saved = Object.fromEntries(EVENTS.map((e) => [e, con.listeners(e)]));
  EVENTS.forEach((e) => con.removeAllListeners(e));
  return new Promise((resolve) => {
    const out = { fields: null, paramTypes: null, error: null };
    con.on('rowDescription', (m) => (out.fields = m.fields));
    con.on('parameterDescription', (m) => (out.paramTypes = m.dataTypeIDs));
    con.on('noData', () => (out.fields = []));
    con.on('errorMessage', (m) => (out.error = m));
    con.on('notice', () => {});
    con.on('readyForQuery', () => {
      EVENTS.forEach((e) => con.removeAllListeners(e));
      EVENTS.forEach((e) => saved[e].forEach((l) => con.on(e, l)));
      resolve(out);
    });
    con.parse({ text, name: '', types: [] });
    con.describe({ type: 'S', name: '' });
    con.sync();
  });
}
