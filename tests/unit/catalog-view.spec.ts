import { describe, it, expect } from 'vitest';
import type { EffectiveNote, EffectiveReferenceRule } from '@shared/types';
import {
  agentNoteView,
  agentRuleView,
  agentVisibleNotes,
  attachFieldNotes,
  COUNT_RESERVE_MS,
  countPlan,
  MAX_MATCHES,
  ruleVisible,
  rulesBothWays,
  searchCatalog,
  type SearchCatalogInput,
} from '../../electron/agent/catalogView';

function note(over: Partial<EffectiveNote> = {}): EffectiveNote {
  return {
    id: 'n1',
    owner: { connectionId: 'c1' },
    dbName: 'shop',
    collection: '',
    field: '',
    text: 'a note',
    hidden: false,
    reviewed: true,
    authorKind: 'user',
    authorTokenId: null,
    authorName: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    origin: 'local',
    ...over,
  };
}

function rule(over: Partial<EffectiveReferenceRule> = {}): EffectiveReferenceRule {
  return {
    sourceDb: 'shop',
    sourceCollection: 'orders',
    sourceField: 'customer_id',
    targetDb: 'shop',
    targetCollection: 'customers',
    targetField: '_id',
    enabled: true,
    origin: 'local',
    ...over,
  } as EffectiveReferenceRule;
}

describe('agentNoteView', () => {
  it('gives the text alone for a reviewed Note', () => {
    expect(agentNoteView(note({ text: 'Orders placed', reviewed: true }))).toStrictEqual({ text: 'Orders placed' });
  });

  it('marks an unreviewed Note and never names who wrote it', () => {
    const view = agentNoteView(note({ text: 'x', reviewed: false, authorKind: 'agent', authorTokenId: 'tok', authorName: 'Claude Code', origin: 'shared' }));
    expect(view).toStrictEqual({ text: 'x', unreviewed: true });
    expect(JSON.stringify(view)).not.toMatch(/Claude|tok|agent|shared|author/);
  });
});

describe('agentVisibleNotes', () => {
  it('drops a hidden Note, and a Note on a denied database or a system collection', () => {
    const keep = note({ id: 'keep' });
    const notes = [
      keep,
      note({ id: 'hidden', hidden: true }),
      note({ id: 'admin', dbName: 'admin' }),
      note({ id: 'ADMIN', dbName: 'ADMIN' }),
      note({ id: 'config', dbName: 'config', collection: 'x' }),
      note({ id: 'sys', collection: 'system.views' }),
      note({ id: 'sysfield', collection: 'system.users', field: 'a' }),
    ];
    expect(agentVisibleNotes(notes).map((n) => n.id)).toEqual(['keep']);
  });

  it('keeps a Database Note, whose collection is empty', () => {
    expect(agentVisibleNotes([note({ collection: '' })])).toHaveLength(1);
  });
});

describe('rules', () => {
  it('hides a rule with either end in a denied namespace', () => {
    expect(ruleVisible(rule())).toBe(true);
    expect(ruleVisible(rule({ sourceDb: 'admin' }))).toBe(false);
    expect(ruleVisible(rule({ sourceCollection: 'system.x' }))).toBe(false);
    expect(ruleVisible(rule({ targetDb: 'local' }))).toBe(false);
    expect(ruleVisible(rule({ targetCollection: 'system.y' }))).toBe(false);
  });

  it('writes a rule as list_references does, with every name cut at 256', () => {
    const long = 'x'.repeat(300);
    const view = agentRuleView(
      rule({ sourceDb: long, sourceCollection: long, sourceField: long, targetDb: long, targetCollection: long, targetField: long, enabled: false }),
    );
    expect(view).toStrictEqual({
      sourceDb: 'x'.repeat(256),
      sourceCollection: 'x'.repeat(256),
      sourceField: 'x'.repeat(256),
      targetDb: 'x'.repeat(256),
      targetCollection: 'x'.repeat(256),
      targetField: 'x'.repeat(256),
      enabled: false,
    });
  });

  it('splits the rules of a collection into those leaving it and those arriving, a self-reference in both', () => {
    const rules = [
      rule(),
      rule({ sourceCollection: 'invoices', sourceField: 'order', targetCollection: 'orders', targetField: '_id' }),
      rule({ sourceCollection: 'customers', sourceField: 'parent', targetCollection: 'customers', targetField: '_id' }),
      rule({ sourceDb: 'other', sourceCollection: 'orders', targetDb: 'other', targetCollection: 'customers' }),
    ];
    const orders = rulesBothWays(rules, 'shop', 'orders');
    expect(orders.out.map((r) => r.sourceField)).toEqual(['customer_id']);
    expect(orders.in.map((r) => r.sourceCollection)).toEqual(['invoices']);
    const customers = rulesBothWays(rules, 'shop', 'customers');
    expect(customers.out.map((r) => r.sourceField)).toEqual(['parent']);
    expect(customers.in.map((r) => r.sourceField)).toEqual(['customer_id', 'parent']);
  });
});

describe('attachFieldNotes', () => {
  const notes = [note({ id: 'a', collection: 'orders', field: 'items.sku', text: 'sku' }), note({ id: 'b', collection: 'orders', field: 'gone', text: 'gone' }), note({ id: 'c', collection: 'orders', field: 'amount' })];

  it('matches a sampled path whatever its array marks, and lists the rest sorted as not seen', () => {
    const { byPath, notSeen } = attachFieldNotes(['amount', 'items.[].sku', 'items[].sku', 'other'], notes);
    expect([...byPath.keys()]).toEqual(['amount', 'items.[].sku', 'items[].sku']);
    expect(byPath.get('items.[].sku')!.id).toBe('a');
    expect(byPath.get('amount')!.id).toBe('c');
    expect(notSeen.map((n) => n.field)).toEqual(['gone']);
  });

  it('puts every Note in notSeen for an empty sample, sorted by path', () => {
    const { byPath, notSeen } = attachFieldNotes([], notes);
    expect(byPath.size).toBe(0);
    expect(notSeen.map((n) => n.field)).toEqual(['amount', 'gone', 'items.sku']);
  });

  it('does not match a path that only starts like the Note\u2019s field', () => {
    const { notSeen } = attachFieldNotes(['amount_total', 'items'], notes);
    expect(notSeen.map((n) => n.field)).toEqual(['amount', 'gone', 'items.sku']);
  });
});

describe('countPlan', () => {
  it('skips the count once less than the reserve is left', () => {
    expect(countPlan(1_000, 1_000 - COUNT_RESERVE_MS + 1, 10_000)).toStrictEqual({ skip: true });
    expect(countPlan(1_000, 2_000, 10_000)).toStrictEqual({ skip: true });
  });

  it('still counts with exactly the reserve left, bounded by what is left', () => {
    expect(countPlan(1_000, 1_000 - COUNT_RESERVE_MS, 10_000)).toStrictEqual({ skip: false, maxTimeMS: COUNT_RESERVE_MS });
  });

  it('never gives a count more than the cap', () => {
    expect(countPlan(60_000, 0, 10_000)).toStrictEqual({ skip: false, maxTimeMS: 10_000 });
    expect(countPlan(5_000, 0, 10_000)).toStrictEqual({ skip: false, maxTimeMS: 5_000 });
  });
});

describe('searchCatalog', () => {
  const base = (over: Partial<SearchCatalogInput> = {}): SearchCatalogInput => ({
    query: 'ord',
    databases: ['shop', 'orders_db', 'zeta'],
    collectionsByDatabase: new Map([
      ['shop', ['customers', 'Orders', 'reorder_log']],
      ['zeta', ['things']],
    ]),
    notes: [],
    rules: [],
    ...over,
  });

  it('matches names as a case-insensitive substring, sorted database then collection', () => {
    const { matches, total } = searchCatalog(base());
    expect(total).toBe(3);
    expect(matches.map((m) => [m.kind, m.database, m.collection ?? null, m.matchedIn])).toEqual([
      ['database', 'orders_db', null, 'name'],
      ['collection', 'shop', 'Orders', 'name'],
      ['collection', 'shop', 'reorder_log', 'name'],
    ]);
  });

  it('matches a query written in capitals', () => {
    expect(searchCatalog(base({ query: 'ORDERS' })).matches.map((m) => m.collection ?? m.database)).toEqual(['orders_db', 'Orders']);
  });

  it('matches Note text on each level and returns the Note, with the unreviewed mark', () => {
    const notes = [
      note({ id: 'd', text: 'Holds every order we sold' }),
      note({ id: 'c', collection: 'customers', text: 'People who place an ORDER', reviewed: false }),
      note({ id: 'f', collection: 'customers', field: 'tier', text: 'Order of importance' }),
    ];
    const { matches } = searchCatalog(base({ notes, collectionsByDatabase: new Map(), databases: ['shop'] }));
    expect(matches).toStrictEqual([
      { kind: 'database', database: 'shop', matchedIn: 'note', note: { text: 'Holds every order we sold' } },
      { kind: 'collection', database: 'shop', collection: 'customers', matchedIn: 'note', note: { text: 'People who place an ORDER', unreviewed: true } },
      { kind: 'field', database: 'shop', collection: 'customers', field: 'tier', matchedIn: 'note', note: { text: 'Order of importance' } },
    ]);
  });

  it('finds a Collection Note by its collection name when nobody listed the collection', () => {
    // A database past the first 20, and a Family Note on a collection this member lacks: neither is in collectionsByDatabase.
    const notes = [
      note({ id: 'far', dbName: 'far_db', collection: 'orders_archive', text: 'plain' }),
      note({ id: 'fam', collection: 'order_lines', text: 'plain', origin: 'shared' }),
    ];
    const { matches } = searchCatalog(base({ notes, databases: [], collectionsByDatabase: new Map() }));
    expect(matches.map((m) => [m.database, m.collection, m.matchedIn, m.note?.text])).toEqual([
      ['far_db', 'orders_archive', 'name', 'plain'],
      ['shop', 'order_lines', 'name', 'plain'],
    ]);
  });

  it('does not find a Collection Note by a field name that only its fields have', () => {
    const notes = [note({ collection: 'customers', text: 'plain' })];
    expect(searchCatalog(base({ notes, query: 'xyz', databases: [], collectionsByDatabase: new Map() })).total).toBe(0);
  });

  it('matches a field Note by its field path too, as a name match', () => {
    const notes = [note({ collection: 'customers', field: 'order.total', text: 'sum' }), note({ id: 'x', collection: 'ordering', text: 'sum' })];
    const { matches } = searchCatalog(base({ notes, collectionsByDatabase: new Map(), databases: [] }));
    expect(matches).toStrictEqual([
      { kind: 'collection', database: 'shop', collection: 'ordering', matchedIn: 'name', note: { text: 'sum' } },
      { kind: 'field', database: 'shop', collection: 'customers', field: 'order.total', matchedIn: 'name', note: { text: 'sum' } },
    ]);
  });

  it('matches both ends of a rule, naming the most specific part that matched', () => {
    const rules = [
      rule({ sourceCollection: 'orders', sourceField: 'customer_id', targetCollection: 'customers', targetField: '_id' }),
      rule({ sourceCollection: 'lines', sourceField: 'order_id', targetCollection: 'orders', targetField: '_id' }),
    ];
    const { matches } = searchCatalog(base({ query: 'order', rules, collectionsByDatabase: new Map(), databases: [] }));
    expect(matches.map((m) => [m.kind, m.collection, m.field ?? null, m.matchedIn])).toEqual([
      ['collection', 'orders', null, 'reference'],
      ['field', 'lines', 'order_id', 'reference'],
    ]);
  });

  it('names the database of a rule end when only that matched', () => {
    const rules = [rule({ sourceDb: 'archive', sourceCollection: 'a', sourceField: 'b', targetDb: 'archive', targetCollection: 'c', targetField: 'd' })];
    const { matches } = searchCatalog(base({ query: 'archi', rules, collectionsByDatabase: new Map(), databases: [] }));
    expect(matches).toStrictEqual([{ kind: 'database', database: 'archive', matchedIn: 'reference' }]);
  });

  it('reports one match for a name found twice, and attaches the Note of the target', () => {
    const notes = [note({ collection: 'Orders', text: 'plain' })];
    const rules = [rule({ sourceCollection: 'Orders' })];
    const { matches } = searchCatalog(base({ notes, rules, databases: [], collectionsByDatabase: new Map([['shop', ['Orders']]]) }));
    const named = matches.filter((m) => m.matchedIn === 'name');
    expect(named).toHaveLength(1);
    expect(named[0]!.note).toStrictEqual({ text: 'plain' });
  });

  it('keeps one match per place and way it matched', () => {
    const notes = [note({ collection: 'Orders', text: 'order lines' })];
    const { matches, total } = searchCatalog(base({ notes, databases: [], collectionsByDatabase: new Map([['shop', ['Orders']]]) }));
    expect(total).toBe(2);
    expect(matches.map((m) => m.matchedIn)).toEqual(['name', 'note']);
  });

  it('narrows to one database, its Notes and rules included', () => {
    const notes = [note({ dbName: 'shop', text: 'order' }), note({ id: 'o', dbName: 'orders_db', text: 'order' })];
    const rules = [rule({ sourceDb: 'shop', targetDb: 'shop' }), rule({ sourceDb: 'zeta', sourceCollection: 'orders', targetDb: 'zeta', targetCollection: 'orders' })];
    const { matches } = searchCatalog(base({ database: 'shop', notes, rules }));
    expect(new Set(matches.map((m) => m.database))).toEqual(new Set(['shop']));
    expect(matches.length).toBeGreaterThan(0);
  });

  it('returns at most 50 matches and the total before the cut', () => {
    const collections = Array.from({ length: 70 }, (_, i) => `ord${String(i).padStart(2, '0')}`);
    const { matches, total } = searchCatalog(base({ databases: [], collectionsByDatabase: new Map([['shop', collections]]) }));
    expect(MAX_MATCHES).toBe(50);
    expect(matches).toHaveLength(50);
    expect(total).toBe(70);
    expect(matches[0]!.collection).toBe('ord00');
    expect(matches.at(-1)!.collection).toBe('ord49');
  });

  it('returns nothing, and a zero total, when nothing matches', () => {
    expect(searchCatalog(base({ query: 'zzzz' }))).toStrictEqual({ matches: [], total: 0 });
  });

  it('cuts every name it returns at 256 characters', () => {
    const long = `ord${'x'.repeat(300)}`;
    const { matches } = searchCatalog(base({ databases: [long], collectionsByDatabase: new Map([[long, [long]]]) }));
    for (const m of matches) {
      expect(m.database.length).toBe(256);
      if (m.collection !== undefined) expect(m.collection.length).toBe(256);
    }
  });

  it('orders databases before collections before fields, then by name', () => {
    const notes = [note({ collection: 'b', field: 'ord', text: 'x' })];
    const { matches } = searchCatalog(
      base({ notes, databases: ['ord2', 'ord1'], collectionsByDatabase: new Map([['shop', ['ord9', 'ord8']]]) }),
    );
    expect(matches.map((m) => m.kind + ':' + (m.field ?? m.collection ?? m.database))).toEqual([
      'database:ord1',
      'database:ord2',
      'collection:ord8',
      'collection:ord9',
      'field:ord',
    ]);
  });
});
