import { describe, it, expect } from 'vitest';
import {
  READING_WINDOW_MS,
  USED_NOW_WINDOW_MS,
  agentsStatusText,
  connectionRows,
  filterConnectionRows,
  nextSort,
  sortConnectionRows,
  foldActivity,
  homeStatusLine,
  markFailed,
  markRead,
  lastCallText,
  privilegePill,
  setupSteps,
  showSetup,
  usedNowText,
} from '../../src/features/agents/homeModel';
import { needsYouBySession, needsYouCount, needsYouItems, needsYouLabel, requestMeta } from '../../src/features/agents/needsYou';
import { ago, clock, dayWord, elapsedShort } from '../../src/features/agents/agentsTime';
import { backer, proposal } from '../helpers/agentProposalFixture';
import type { AgentConnectionRequest, AgentSessionInfo } from '@shared/types';

const NOW = Date.parse('2026-11-27T12:00:00.000Z');
const minutesAgo = (m: number) => new Date(NOW - m * 60_000).toISOString();

const session = (over: Partial<AgentSessionInfo>): AgentSessionInfo => ({
  id: 's1',
  tokenId: 't1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  clientVersion: '2.0.1',
  folder: '~/Projects/shop-api',
  startedAt: minutesAgo(30),
  callCount: 0,
  refusedCount: 0,
  failedCount: 0,
  lastCallAt: null,
  ...over,
});

const request = (over: Partial<AgentConnectionRequest> = {}): AgentConnectionRequest => ({
  sessionId: 's1',
  tokenName: 'laptop-claude',
  clientName: 'claude-code',
  folder: '~/Projects/shop-api',
  connectionId: 'c-shop',
  connectionName: 'Shop (prod)',
  firstAt: minutesAgo(3),
  lastAt: minutesAgo(2),
  count: 1,
  lastTool: 'find',
  database: 'shop',
  collection: 'orders',
  lastOutcome: 'refused',
  ...over,
});

describe('agentsTime', () => {
  it('ago steps from just now through minutes, hours, days and weeks to a date', () => {
    expect(ago(minutesAgo(0.5), NOW, undefined)).toBe('just now');
    expect(ago(minutesAgo(1), NOW, undefined)).toBe('1m ago');
    expect(ago(minutesAgo(59), NOW, undefined)).toBe('59m ago');
    expect(ago(minutesAgo(60), NOW, undefined)).toBe('1h ago');
    expect(ago(minutesAgo(60 * 23), NOW, undefined)).toBe('23h ago');
    expect(ago(minutesAgo(60 * 24), NOW, undefined)).toBe('1d ago');
    expect(ago(minutesAgo(60 * 24 * 6), NOW, undefined)).toBe('6d ago');
    expect(ago(minutesAgo(60 * 24 * 7), NOW, undefined)).toBe('1w ago');
    expect(ago(minutesAgo(60 * 24 * 34), NOW, undefined)).toBe('4w ago');
    // Past five weeks: the local date, in the machine's locale (agents-time-local-date.spec.ts pins the zone).
    expect(ago(minutesAgo(60 * 24 * 35), NOW, undefined)).toBe(new Date(NOW - 35 * 24 * 60 * 60_000).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }));
    expect(ago(new Date(NOW + 60_000).toISOString(), NOW, undefined)).toBe('just now');
  });

  it('ago and the others give the fallback or nothing for a missing or bad time', () => {
    expect(ago(null, NOW, undefined, '—')).toBe('—');
    expect(ago('nope', NOW, undefined, '—')).toBe('—');
    expect(ago(undefined, NOW, undefined)).toBe('');
    expect(elapsedShort(null, NOW)).toBe('');
    expect(clock('nope', undefined)).toBe('');
    expect(dayWord(undefined, NOW, undefined)).toBe('');
  });

  it('elapsedShort reads minutes, hours and days', () => {
    expect(elapsedShort(minutesAgo(0.9), NOW)).toBe('just now');
    expect(elapsedShort(minutesAgo(1), NOW)).toBe('1 min');
    expect(elapsedShort(minutesAgo(34), NOW)).toBe('34 min');
    expect(elapsedShort(minutesAgo(60), NOW)).toBe('1 h');
    expect(elapsedShort(minutesAgo(60 * 24 - 1), NOW)).toBe('23 h');
    expect(elapsedShort(minutesAgo(60 * 24), NOW)).toBe('1 d');
  });

  it('clock and dayWord read local calendar time', () => {
    const local = (d: number, h: number, m: number) => new Date(2026, 10, d, h, m).toISOString();
    const now = new Date(2026, 10, 27, 15, 0).getTime();
    expect(clock(local(27, 9, 5), undefined)).toBe('09:05');
    expect(clock(local(27, 23, 40), undefined)).toBe('23:40');
    expect(dayWord(local(27, 0, 1), now, undefined)).toBe('today');
    expect(dayWord(local(26, 23, 59), now, undefined)).toBe('yesterday');
    expect(dayWord(local(25, 12, 0), now, undefined)).toBe('Nov 25');
    expect(dayWord(new Date(2026, 0, 3, 12).toISOString(), now, undefined)).toBe('Jan 3');
  });
});

describe('homeStatusLine', () => {
  const base = { enabled: true, bridgeInstalled: true, sessions: [] as AgentSessionInfo[] };

  it('reads off, then bridge, then the live count', () => {
    expect(homeStatusLine({ ...base, enabled: false })).toBe('Agent Access is off');
    expect(homeStatusLine({ ...base, enabled: false, bridgeInstalled: false })).toBe('Agent Access is off');
    expect(homeStatusLine({ ...base, bridgeInstalled: false })).toBe('Bridge not installed');
    expect(homeStatusLine(base)).toBe('Agent Access is on · no live sessions');
  });

  it('counts sessions and distinct Agents', () => {
    expect(homeStatusLine({ ...base, sessions: [session({})] })).toBe('Agent Access is on · 1 live session from 1 Agent');
    expect(
      homeStatusLine({
        ...base,
        sessions: [session({ id: 'a' }), session({ id: 'b' }), session({ id: 'c', tokenId: 't2' })],
      }),
    ).toBe('Agent Access is on · 3 live sessions from 2 Agents');
  });
});

describe('setupSteps', () => {
  it('ticks each step from its own input, and shows while any is open', () => {
    const steps = setupSteps({ enabled: true, anyShared: false, anySessionEver: true });
    expect(steps.map((s) => [s.id, s.label, s.done])).toEqual([
      ['enable', 'Turn on Agent Access', true],
      ['share', 'Share a Connection', false],
      ['connect', 'Connect an Agent', true],
    ]);
    expect(showSetup(steps)).toBe(true);
    expect(showSetup(setupSteps({ enabled: true, anyShared: true, anySessionEver: true }))).toBe(false);
    expect(showSetup(setupSteps({ enabled: false, anyShared: true, anySessionEver: true }))).toBe(true);
  });
});

describe('foldActivity', () => {
  it('keeps the newest call per Connection and per session, in any row order', () => {
    const a = foldActivity([
      { connectionId: 'c1', sessionId: 's1', ts: minutesAgo(10), outcome: 'ok' },
      { connectionId: 'c1', sessionId: 's1', ts: minutesAgo(1), outcome: 'NOT_OPEN' },
      { connectionId: 'c1', sessionId: 's2', ts: minutesAgo(4), outcome: 'ok' },
      { connectionId: 'c1', sessionId: 's1', ts: minutesAgo(8), outcome: 'ok' },
      { connectionId: null, sessionId: 's9', ts: minutesAgo(0), outcome: 'ok' },
      { connectionId: 'c2', sessionId: null, ts: minutesAgo(3), outcome: 'ok' },
    ]);
    expect([...a.keys()]).toEqual(['c1', 'c2']);
    const c1 = a.get('c1')!;
    expect(c1.lastAt).toBe(minutesAgo(1));
    expect(c1.lastOutcome).toBe('NOT_OPEN');
    expect(c1.recent.get('s1')).toBe(minutesAgo(1));
    expect(c1.recent.get('s2')).toBe(minutesAgo(4));
    expect(a.get('c2')!.recent.size).toBe(0);
  });

  it('keeps the first of two calls at the same instant', () => {
    const a = foldActivity([
      { connectionId: 'c1', sessionId: 's1', ts: minutesAgo(2), outcome: 'ok' },
      { connectionId: 'c1', sessionId: 's1', ts: minutesAgo(2), outcome: 'BUSY' },
    ]);
    expect(a.get('c1')!.lastOutcome).toBe('ok');
    const later = foldActivity([{ connectionId: 'c1', sessionId: 's1', ts: minutesAgo(2), outcome: 'BUSY' }], a);
    expect(later.get('c1')!.lastOutcome).toBe('ok');
  });

  it('folds into an earlier map without changing it, and an older row never wins', () => {
    const first = foldActivity([{ connectionId: 'c1', sessionId: 's1', ts: minutesAgo(2), outcome: 'ok' }]);
    const next = foldActivity([{ connectionId: 'c1', sessionId: 's1', ts: minutesAgo(9), outcome: 'BUSY' }], first);
    expect(next.get('c1')!.lastAt).toBe(minutesAgo(2));
    expect(next.get('c1')!.lastOutcome).toBe('ok');
    expect(next.get('c1')!.recent.get('s1')).toBe(minutesAgo(2));
    const newer = foldActivity([{ connectionId: 'c1', sessionId: 's3', ts: minutesAgo(0), outcome: 'BUSY' }], first);
    expect(newer.get('c1')!.lastOutcome).toBe('BUSY');
    expect(first.get('c1')!.recent.has('s3')).toBe(false);
    expect(first.get('c1')!.lastOutcome).toBe('ok');
  });
});

describe('usedNowText and lastCallText', () => {
  const live = [
    { id: 's1', tokenName: 'laptop-claude' },
    { id: 's2', tokenName: 'cursor-work' },
    { id: 's3', tokenName: 'laptop-claude' },
  ];

  it('lists the live sessions that called within five minutes, names sorted and distinct', () => {
    const activity = foldActivity([
      { connectionId: 'c', sessionId: 's1', ts: minutesAgo(1), outcome: 'ok' },
      { connectionId: 'c', sessionId: 's2', ts: new Date(NOW - USED_NOW_WINDOW_MS).toISOString(), outcome: 'ok' },
      { connectionId: 'c', sessionId: 's3', ts: new Date(NOW - USED_NOW_WINDOW_MS - 1).toISOString(), outcome: 'ok' },
      { connectionId: 'c', sessionId: 'ended', ts: minutesAgo(0), outcome: 'ok' },
    ]).get('c');
    expect(usedNowText(activity, live, NOW)).toBe('2 sessions · cursor-work, laptop-claude');
    expect(usedNowText(activity, live.slice(0, 1), NOW)).toBe('1 session · laptop-claude');
    expect(usedNowText(activity, [], NOW)).toBe('—');
    expect(usedNowText(undefined, live, NOW)).toBe('—');
  });

  it('reads the last call, refused or not, or never', () => {
    expect(lastCallText(undefined, NOW, undefined)).toBe('never');
    const ok = foldActivity([{ connectionId: 'c', sessionId: null, ts: minutesAgo(2), outcome: 'ok' }]).get('c');
    expect(lastCallText(ok, NOW, undefined)).toBe('2m ago');
    const paused = foldActivity([{ connectionId: 'c', sessionId: null, ts: minutesAgo(2), outcome: 'INPUT_REQUIRED' }]).get('c');
    expect(lastCallText(paused, NOW, undefined)).toBe('2m ago');
    const refused = foldActivity([{ connectionId: 'c', sessionId: null, ts: minutesAgo(2), outcome: 'NOT_OPEN' }]).get('c');
    expect(lastCallText(refused, NOW, undefined)).toBe('refused · 2m ago');
    const failed = foldActivity([{ connectionId: 'c', sessionId: null, ts: minutesAgo(2), outcome: 'TIMEOUT' }]).get('c');
    expect(lastCallText(failed, NOW, undefined)).toBe('failed · 2m ago');
    const future = foldActivity([{ connectionId: 'c', sessionId: null, ts: minutesAgo(2), outcome: 'FUTURE_CODE' }]).get('c');
    expect(lastCallText(future, NOW, undefined)).toBe('failed · 2m ago');
  });

  it('says it could not read, never "never", for a Connection whose log failed', () => {
    const failed = markFailed(new Map(), 'c').get('c');
    expect(lastCallText(failed, NOW, undefined)).toBe('could not read');
    expect(usedNowText(failed, live, NOW)).toBe('—');
  });
});

describe('a failed read of a Connection log', () => {
  const row = { connectionId: 'c', sessionId: 's1', ts: minutesAgo(2), outcome: 'ok' };

  it('keeps a call already folded in, and a later failed marker never overwrites it', () => {
    const known = foldActivity([row]);
    expect(markFailed(known, 'c')).toEqual(known);
  });

  it('a call that arrives live ends the failure', () => {
    const failed = markFailed(new Map(), 'c');
    const folded = foldActivity([row], failed).get('c')!;
    expect(folded.failed).toBeUndefined();
    expect(lastCallText(folded, NOW, undefined)).toBe('2m ago');
  });

  it('retrying drops the failed record only, so fresh rows fold in as a first read', () => {
    const failed = markFailed(new Map(), 'c');
    expect(markRead(failed, 'c').has('c')).toBe(false);
    const healthy = foldActivity([row]);
    expect(markRead(healthy, 'c')).toBe(healthy);
  });
});

describe('connectionRows with a failed read', () => {
  it('marks the cell failed and not a link, unlike a Connection with no call', () => {
    const rows = connectionRows({
      connections: [
        { id: 'a', name: 'A', status: 'connected', shareWithAgents: true },
        { id: 'b', name: 'B', status: 'connected', shareWithAgents: true },
      ],
      state: { privilege: {}, sessions: [], connectionRequests: [] },
      activity: markFailed(new Map(), 'a'),
      now: NOW,
      timeZone: undefined,
    });
    expect(rows[0]).toMatchObject({ lastCall: 'could not read', lastCallFailed: true, hasCall: false });
    expect(rows[1]).toMatchObject({ lastCall: 'never', lastCallFailed: false, hasCall: false });
  });
});

describe('connectionRows', () => {
  const connections = [
    { id: 'c-arch', name: 'Archive 2023', status: 'disconnected' as const, shareWithAgents: false },
    { id: 'c-rep', name: 'Reports replica', status: 'connected' as const, shareWithAgents: false },
    { id: 'c-shop', name: 'Shop (prod)', status: 'disconnected' as const, shareWithAgents: true },
    { id: 'c-local', name: 'Local dev', status: 'connected' as const, shareWithAgents: true },
    { id: 'c-ana', name: 'analytics', status: 'connecting' as const },
  ];

  const rowsOf = (list: Parameters<typeof connectionRows>[0]['connections']) =>
    connectionRows({ connections: list, state: { privilege: {}, sessions: [], connectionRequests: [] }, activity: new Map(), now: NOW, timeZone: undefined });

  it('lists shared first, then by name, with each status', () => {
    const rows = connectionRows({
      connections,
      state: { privilege: {}, sessions: [], connectionRequests: [] },
      activity: new Map(),
      now: NOW,
      timeZone: undefined,
    });
    expect(rows.map((r) => [r.name, r.shared, r.open, r.status, r.tone, r.showOpen])).toEqual([
      ['Local dev', true, true, 'Open · reachable', 'ok', false],
      ['Shop (prod)', true, false, 'Not open', 'warn', true],
      ['analytics', false, false, 'Connecting…', 'neutral', false],
      ['Archive 2023', false, false, 'Closed · not shared', 'neutral', true],
      ['Reports replica', false, true, 'Open · not shared', 'neutral', false],
    ]);
    expect(rows.every((r) => r.askedBy.length === 0 && r.usedNowBy === '—' && r.lastCall === 'never' && !r.hasCall)).toBe(true);
  });

  it('says a failed connect is an Error, shared or not, and offers Open again on it', () => {
    const rows = rowsOf([
      { id: 'e1', name: 'Broken shared', status: 'error', shareWithAgents: true },
      { id: 'e2', name: 'Broken private', status: 'error', shareWithAgents: false },
    ]);
    expect(rows.map((r) => [r.name, r.open, r.status, r.tone, r.showOpen])).toEqual([
      ['Broken shared', false, 'Error', 'warn', true],
      ['Broken private', false, 'Error', 'warn', true],
    ]);
  });

  it('says a connect in flight is Connecting…, shared or not, and offers no Open while it runs', () => {
    const rows = rowsOf([
      { id: 'k1', name: 'Slow shared', status: 'connecting', shareWithAgents: true },
      { id: 'k2', name: 'Slow private', status: 'connecting', shareWithAgents: false },
    ]);
    expect(rows.map((r) => [r.status, r.tone, r.showOpen])).toEqual([
      ['Connecting…', 'neutral', false],
      ['Connecting…', 'neutral', false],
    ]);
  });

  it('offers Open on a closed Connection whether or not it is shared, and on an unknown one', () => {
    const rows = rowsOf([
      { id: 'u1', name: 'Never connected', status: 'unknown', shareWithAgents: false },
      { id: 'u2', name: 'Shared closed', status: 'disconnected', shareWithAgents: true },
    ]);
    expect(rows.map((r) => [r.name, r.status, r.showOpen])).toEqual([
      ['Shared closed', 'Not open', true],
      ['Never connected', 'Closed · not shared', true],
    ]);
  });

  it('names the Agents that asked for a Connection, and carries privilege and activity', () => {
    const rows = connectionRows({
      connections,
      state: {
        privilege: { 'c-local': { kind: 'read-only', roles: [] } },
        sessions: [session({ id: 's1' })],
        connectionRequests: [request(), request({ sessionId: 's2', tokenName: null }), request({ sessionId: 's3' })],
      },
      activity: foldActivity([{ connectionId: 'c-local', sessionId: 's1', ts: minutesAgo(1), outcome: 'ok' }]),
      now: NOW,
      timeZone: undefined,
    });
    const shop = rows.find((r) => r.id === 'c-shop')!;
    expect(shop.askedBy).toEqual(['laptop-claude', 'an Agent']);
    const local = rows.find((r) => r.id === 'c-local')!;
    expect(local.privilege).toEqual({ kind: 'read-only', roles: [] });
    expect(local.usedNowBy).toBe('1 session · laptop-claude');
    expect(local.lastCall).toBe('1m ago');
    // Only a Connection an Agent has called opens activity from its Last Agent call cell.
    expect(local.hasCall).toBe(true);
    expect(rows.filter((r) => r.hasCall).map((r) => r.id)).toEqual(['c-local']);
    expect(local.askedBy).toEqual([]);
  });
});

describe('privilegePill', () => {
  it('reads each privilege result as a pill', () => {
    expect(privilegePill(undefined)).toBeNull();
    expect(privilegePill({ kind: 'read-only', roles: [] })).toEqual({ label: 'read-only', tone: 'ok' });
    expect(privilegePill({ kind: 'beyond-read', roles: ['readWrite'] })).toEqual({ label: 'can write', tone: 'warn' });
    expect(privilegePill({ kind: 'no-auth', roles: [] })).toEqual({ label: 'cannot verify', tone: 'warn' });
    expect(privilegePill({ kind: 'failed', roles: [] })).toEqual({ label: 'cannot verify', tone: 'warn' });
  });
});

describe('needsYou', () => {
  it('counts open Connection requests for the badge, with its accessible text', () => {
    expect(needsYouCount(null, [])).toBe(0);
    // Two Connections asked for: two items. (Sessions asking for one Connection count once: needs-you.spec.ts.)
    expect(needsYouCount({ connectionRequests: [request(), request({ sessionId: 's2', connectionId: 'c-logs' })] }, [])).toBe(2);
    expect(needsYouLabel(1)).toBe('1 Agent request');
    expect(needsYouLabel(3)).toBe('3 Agent requests');
  });

  it('builds the meta line from what was reported', () => {
    expect(requestMeta(request(), NOW, undefined)).toBe('claude-code · ~/Projects/shop-api · 2m ago · find on shop.orders');
    expect(requestMeta(request({ clientName: null, folder: null, collection: null }), NOW, undefined)).toBe('2m ago · find on shop');
    expect(requestMeta(request({ database: null, collection: null }), NOW, undefined)).toBe(
      'claude-code · ~/Projects/shop-api · 2m ago · find',
    );
    expect(requestMeta(request({ database: null }), NOW, undefined)).toBe('claude-code · ~/Projects/shop-api · 2m ago · find on orders');
  });

  it('lists every request newest first, naming an unnamed Agent', () => {
    const items = needsYouItems(
      {
        connectionRequests: [
          request({ sessionId: 'old', lastAt: minutesAgo(9) }),
          request({ sessionId: 'new', lastAt: minutesAgo(1), tokenName: null, lastOutcome: 'waiting' }),
        ],
      },
      NOW,
      undefined,
      [],
      [],
    );
    expect(items.map((i) => [i.kind === 'connection-request' ? i.sessionId : null, i.agent, i.kind === 'connection-request' ? i.outcome : null])).toEqual([
      ['new', 'An Agent', 'waiting'],
      ['old', 'laptop-claude', 'refused'],
    ]);
    expect(items[0]).toMatchObject({
      kind: 'connection-request',
      key: 'new\u0000c-shop',
      connectionId: 'c-shop',
      connectionName: 'Shop (prod)',
      client: 'claude-code',
      at: minutesAgo(1),
      meta: 'claude-code · ~/Projects/shop-api · 1m ago · find on shop.orders',
    });
    expect(needsYouItems(null, NOW, undefined, [], [])).toEqual([]);
  });

  it('counts requests per session', () => {
    const by = needsYouBySession(
      { connectionRequests: [request(), request({ connectionId: 'c2' }), request({ sessionId: 's2' })] },
      [],
    );
    expect(by.get('s1')).toBe(2);
    expect(by.get('s2')).toBe(1);
    expect(needsYouBySession(null, []).size).toBe(0);
  });

  it('counts the Query requests of each session, beside its Connection requests (X30 §20)', () => {
    const query = (id: string, sessionId: string) => ({
      id,
      sessionId,
      tokenName: 'laptop-claude',
      clientName: null,
      folder: null,
      connectionId: 'c1',
      connectionName: 'Shop',
      database: 'shop',
      collection: 'orders',
      kind: 'find' as const,
      reason: null,
      createdAt: minutesAgo(1),
    });
    const by = needsYouBySession({ connectionRequests: [request()], queryRequests: [query('q1', 's1'), query('q2', 's3')] }, []);
    expect([...by.entries()]).toEqual([
      ['s1', 2],
      ['s3', 1],
    ]);
  });

  it('counts the pending Proposals each session backs, beside its requests', () => {
    const by = needsYouBySession({ connectionRequests: [request()] }, [
      proposal({ id: 'p1', backers: [backer({ sessionId: 's1' }), backer({ tokenId: 't2', sessionId: 's2' }), backer({ tokenId: 't3', sessionId: null })] }),
      proposal({ id: 'p2', status: 'later', backers: [backer({ sessionId: 's1' })] }),
    ]);
    expect([...by.entries()]).toEqual([
      ['s1', 2],
      ['s2', 1],
    ]);
  });
});

describe('agentsStatusText', () => {
  it('is null with no live session, reading or not', () => {
    expect(agentsStatusText([], false)).toBeNull();
    expect(agentsStatusText([], true)).toBeNull();
  });

  it('counts Agents, not sessions, and says Agent for one', () => {
    expect(agentsStatusText([{ tokenId: 't1' }], false)).toBe('1 Agent connected');
    expect(agentsStatusText([{ tokenId: 't1' }, { tokenId: 't1' }], false)).toBe('1 Agent connected');
    expect(agentsStatusText([{ tokenId: 't1' }, { tokenId: 't2' }], false)).toBe('2 Agents connected');
  });

  it('adds " · reading" while one is reading', () => {
    expect(agentsStatusText([{ tokenId: 't1' }, { tokenId: 't2' }], true)).toBe('2 Agents connected · reading');
  });

  it('reads for five seconds', () => {
    expect(READING_WINDOW_MS).toBe(5_000);
  });
});

describe('filterConnectionRows, sortConnectionRows and nextSort', () => {
  const r = (name: string, open: boolean, lastCallAt: number) => ({ name, open, lastCallAt });
  const rows = [r('Beta', false, 0), r('alpha', true, 5), r('Gamma', true, 9)];

  it('filters by name, ignoring case and outer spaces; blank keeps all', () => {
    expect(filterConnectionRows(rows, '  AL ').map((x) => x.name)).toEqual(['alpha']);
    expect(filterConnectionRows(rows, '   ')).toHaveLength(3);
    expect(filterConnectionRows(rows, 'zzz')).toEqual([]);
  });

  it('sorts by name, open first, or most recent call first, and flips on desc', () => {
    expect(sortConnectionRows(rows, { key: 'name', dir: 'asc' }).map((x) => x.name)).toEqual(['alpha', 'Beta', 'Gamma']);
    expect(sortConnectionRows(rows, { key: 'name', dir: 'desc' }).map((x) => x.name)).toEqual(['Gamma', 'Beta', 'alpha']);
    expect(sortConnectionRows(rows, { key: 'status', dir: 'asc' }).map((x) => x.name)).toEqual(['alpha', 'Gamma', 'Beta']);
    expect(sortConnectionRows(rows, { key: 'lastCall', dir: 'asc' }).map((x) => x.name)).toEqual(['Gamma', 'alpha', 'Beta']);
    expect(sortConnectionRows(rows, null).map((x) => x.name)).toEqual(['Beta', 'alpha', 'Gamma']);
  });

  it('cycles asc, desc, none and restarts on another column', () => {
    const a = nextSort(null, 'name');
    expect(a).toEqual({ key: 'name', dir: 'asc' });
    const d = nextSort(a, 'name');
    expect(d).toEqual({ key: 'name', dir: 'desc' });
    expect(nextSort(d, 'name')).toBeNull();
    expect(nextSort(d, 'status')).toEqual({ key: 'status', dir: 'asc' });
  });
});
