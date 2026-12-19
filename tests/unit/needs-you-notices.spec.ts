// What needs the user outside the window (X30 §8): the count behind the dock
// badge, and which new items notify.
import { describe, expect, it } from 'vitest';
import { needsYouCount, needsYouEntries, notificationText, notificationsFor, type NeedsYouEntry } from '../../electron/agent/needsYou';

const req = (connectionId: string, over: Partial<{ connectionName: string; tokenName: string | null; lastAt: string }> = {}) => ({
  connectionId,
  connectionName: 'Shop (prod)',
  tokenName: 'laptop-claude' as string | null,
  lastAt: '2026-12-01T10:00:00.000Z',
  ...over,
});
const proposal = (id: string, status: 'pending' | 'later' | 'accepted' | 'declined' | 'expired' | 'obsolete', tokenName: string | null = 'laptop-claude') => ({
  id,
  status,
  backers: [{ tokenName }],
});

describe('needsYouEntries and needsYouCount', () => {
  it('is empty when nothing is open', () => {
    expect(needsYouEntries([], [])).toEqual([]);
    expect(needsYouCount([], [])).toBe(0);
  });

  it('counts one per Connection however many sessions asked, plus each pending Proposal', () => {
    const requests = [req('c1'), req('c1', { lastAt: '2026-12-01T10:05:00.000Z' }), req('c2')];
    const proposals = [proposal('p1', 'pending'), proposal('p2', 'pending')];
    expect(needsYouCount(requests, proposals)).toBe(4);
  });

  it('does not count a Proposal that is set aside or decided', () => {
    const proposals = [proposal('a', 'later'), proposal('b', 'accepted'), proposal('c', 'declined'), proposal('d', 'expired'), proposal('e', 'obsolete'), proposal('f', 'pending')];
    expect(needsYouEntries([], proposals).map((e) => e.key)).toEqual(['proposal:f']);
  });

  it('keys a Connection by its id and a Proposal by its id, so the two never collide', () => {
    expect(needsYouEntries([req('x')], [proposal('x', 'pending')]).map((e) => e.key).sort((a, b) => a.localeCompare(b))).toEqual([
      'connection:x',
      'proposal:x',
    ]);
  });

  it('names a Connection entry by its newest request', () => {
    const entries = needsYouEntries(
      [req('c1', { tokenName: 'old', lastAt: '2026-12-01T09:00:00.000Z' }), req('c1', { tokenName: 'new', lastAt: '2026-12-01T10:00:00.000Z' }), req('c1', { tokenName: 'older', lastAt: '2026-12-01T08:00:00.000Z' })],
      [],
    );
    expect(entries).toEqual([{ key: 'connection:c1', kind: 'connection', agent: 'new', connectionName: 'Shop (prod)' }]);
  });

  it('keeps the first request met when two share a time', () => {
    const t = '2026-12-01T10:00:00.000Z';
    expect(needsYouEntries([req('c1', { tokenName: 'first', lastAt: t }), req('c1', { tokenName: 'second', lastAt: t })], [])[0]!.agent).toBe('first');
  });

  it('describes a Proposal entry as a proposal with no Connection name', () => {
    expect(needsYouEntries([], [proposal('p1', 'pending')])).toEqual([{ key: 'proposal:p1', kind: 'proposal', agent: 'laptop-claude', connectionName: '' }]);
  });

  it('names an Agent that has no name "An Agent", for a request and for a Proposal', () => {
    const [connection, filed] = needsYouEntries([req('c1', { tokenName: null })], [proposal('p1', 'pending', null)]);
    expect(connection!.agent).toBe('An Agent');
    expect(filed!.agent).toBe('An Agent');
    expect(needsYouEntries([req('c1', { tokenName: '' })], [])[0]!.agent).toBe('An Agent');
  });

  it('counts each Query request as an item of its own, keyed apart from the others (X30 §20.4)', () => {
    const queries = [
      { id: 'x', tokenName: 'laptop-claude', database: 'shop', collection: 'orders' },
      { id: 'q2', tokenName: null, database: 'shop', collection: 'orders' },
    ];
    expect(needsYouCount([req('x')], [proposal('x', 'pending')], [], queries)).toBe(4);
    expect(needsYouEntries([], [], [], queries)).toEqual([
      { key: 'query:x', kind: 'query', agent: 'laptop-claude', connectionName: '', namespace: 'shop.orders' },
      { key: 'query:q2', kind: 'query', agent: 'An Agent', connectionName: '', namespace: 'shop.orders' },
    ]);
  });

  it('names a Proposal by its first backer, and tolerates one with no backer', () => {
    const p = { id: 'p1', status: 'pending' as const, backers: [{ tokenName: 'first' }, { tokenName: 'second' }] };
    expect(needsYouEntries([], [p])[0]!.agent).toBe('first');
    expect(needsYouEntries([], [{ id: 'p2', status: 'pending' as const, backers: [] }])[0]!.agent).toBe('An Agent');
  });
});

describe('Note Proposals', () => {
  const note = (id: string, status: 'pending' | 'later', tokenName: string | null) => ({ id, status, tokenName });

  it('adds one entry per pending Note Proposal and none for one set aside', () => {
    const entries = needsYouEntries([], [], [note('n1', 'pending', 'laptop-claude'), note('n2', 'later', 'laptop-claude')]);
    expect(entries).toEqual([{ key: 'note-proposal:n1', kind: 'note-proposal', agent: 'laptop-claude', connectionName: '' }]);
  });

  it('names an Agent with no name "An Agent"', () => {
    expect(needsYouEntries([], [], [note('n1', 'pending', null)])[0]!.agent).toBe('An Agent');
    expect(needsYouEntries([], [], [note('n1', 'pending', '')])[0]!.agent).toBe('An Agent');
  });

  it('counts them with the requests and Proposals', () => {
    expect(needsYouCount([req('c1')], [proposal('p1', 'pending', 'a')], [note('n1', 'pending', 'a'), note('n2', 'later', 'a')])).toBe(3);
  });

  it('notifies a new one in its own words', () => {
    const entry = needsYouEntries([], [], [note('n1', 'pending', 'laptop-claude')]);
    expect(notificationsFor(new Set(), entry, false, true)).toEqual([{ key: 'note-proposal:n1', title: "L'Atelier", body: 'laptop-claude proposes Notes' }]);
  });
});

describe('notificationsFor', () => {
  const connection: NeedsYouEntry = { key: 'connection:c1', kind: 'connection', agent: 'laptop-claude', connectionName: 'Shop (prod)' };
  const filed: NeedsYouEntry = { key: 'proposal:p1', kind: 'proposal', agent: 'laptop-claude', connectionName: '' };

  it('notifies each new item once, in the two wordings', () => {
    expect(notificationsFor(new Set(), [connection, filed], false, true)).toEqual([
      { key: 'connection:c1', title: "L'Atelier", body: 'laptop-claude asks you to open Shop (prod)' },
      { key: 'proposal:p1', title: "L'Atelier", body: 'laptop-claude proposes a Reference Rule' },
    ]);
  });

  it('words a Query request by its Agent and namespace, and stands alone without one', () => {
    const query: NeedsYouEntry = { key: 'query:q1', kind: 'query', agent: 'laptop-claude', connectionName: '', namespace: 'shop.orders' };
    const bare: NeedsYouEntry = { key: 'query:q2', kind: 'query', agent: 'laptop-claude', connectionName: '', namespace: '\u0007' };
    const none: NeedsYouEntry = { key: 'query:q3', kind: 'query', agent: 'laptop-claude', connectionName: '' };
    expect(notificationsFor(new Set(), [query, bare, none], false, true).map((n) => n.body)).toEqual([
      'laptop-claude wants to show you a query on shop.orders',
      'laptop-claude wants to show you a query on a collection',
      'laptop-claude wants to show you a query on a collection',
    ]);
  });

  it('notifies only what was not there before', () => {
    expect(notificationsFor(new Set(['connection:c1']), [connection, filed], false, true).map((n) => n.key)).toEqual(['proposal:p1']);
    expect(notificationsFor(new Set(['connection:c1', 'proposal:p1']), [connection, filed], false, true)).toEqual([]);
  });

  it('notifies nothing while the window has focus', () => {
    expect(notificationsFor(new Set(), [connection, filed], true, true)).toEqual([]);
  });

  it('notifies nothing while the preference is off', () => {
    expect(notificationsFor(new Set(), [connection, filed], false, false)).toEqual([]);
  });

  it('notifies nothing when there is nothing', () => {
    expect(notificationsFor(new Set(), [], false, true)).toEqual([]);
  });

  it('cuts a long name and drops control characters, so a banner shows text and nothing else', () => {
    const long: NeedsYouEntry = { key: 'connection:c2', kind: 'connection', agent: `a\nb${'x'.repeat(100)}`, connectionName: 'Shop\u0007(prod)' };
    const [notice] = notificationsFor(new Set(), [long], false, true);
    expect(notice!.body).toBe(`a b${'x'.repeat(56)}… asks you to open Shop (prod)`);
  });

  it('falls back to wording that stands alone when a name is only control characters', () => {
    const odd: NeedsYouEntry = { key: 'connection:c3', kind: 'connection', agent: '\n\t', connectionName: '\u0001' };
    expect(notificationsFor(new Set(), [odd], false, true)[0]!.body).toBe('An Agent asks you to open a Connection');
  });
});

describe('notificationText', () => {
  it('leaves a name that fits as it is, at its exact length limit', () => {
    expect(notificationText('x'.repeat(60))).toBe('x'.repeat(60));
    expect(notificationText('x'.repeat(61))).toBe(`${'x'.repeat(59)}…`);
  });

  it('turns every control character into a space and trims the ends', () => {
    expect(notificationText('\u0000 a\u001fb\u007fc \n')).toBe('a b c');
    expect(notificationText('a\u0001\u0002\u0003b')).toBe('a b');
  });

  it('drops bidi overrides and zero-width characters, which a plain control filter misses', () => {
    expect(notificationText('a\u202Ebc\u200Bd\u2066e')).toBe('a bc d e');
    expect(notificationText('x\u2028y\u2029z')).toBe('x y z');
  });

  it('never splits an emoji at the cut', () => {
    const cut = notificationText(`${'x'.repeat(58)}😀😀😀`);
    expect(cut).toBe(`${'x'.repeat(58)}😀…`);
    expect([...cut]).toHaveLength(60);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('keeps sixty emoji whole', () => {
    expect(notificationText('😀'.repeat(60))).toBe('😀'.repeat(60));
  });

  it('escapes markup so a banner that parses it shows the text', () => {
    expect(notificationText('<b>Tom & "Jerry"</b>')).toBe('&lt;b&gt;Tom &amp; "Jerry"&lt;/b&gt;');
    const [n] = notificationsFor(new Set(), [{ key: 'k', kind: 'connection', agent: '<img src=x>', connectionName: 'a&b' }], false, true);
    expect(n!.body).toBe('&lt;img src=x&gt; asks you to open a&amp;b');
  });
});
