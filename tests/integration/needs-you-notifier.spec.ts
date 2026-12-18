// The dock badge and the OS notification for what Needs you (X30 §8), over the
// real Agent Access service and Proposals. The Electron calls are injected.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { connectAgent, type AgentConnection } from '../helpers/agentSocket';
import { NeedsYouNotifier } from '../../electron/services/NeedsYouNotifier';
import { NOTIFY_OUTSIDE_WINDOW_KEY } from '../../electron/ipc/prefKeys';

describe('NeedsYouNotifier', () => {
  let h: AgentHarness;
  let open: AgentConnection;
  let closed: AgentConnection;
  let conn: string;
  let closedConn: string;
  let badges: number[];
  let notices: Array<{ title: string; body: string }>;
  let clicks: number;
  let focused: boolean;
  let platform: NodeJS.Platform;
  let warns: unknown[][];
  let socketPath: string;
  const agents: AgentConnection[] = [];

  beforeEach(async () => {
    h = createAgentHarness();
    conn = randomUUID();
    closedConn = randomUUID();
    h.addConnection(conn, 'prod', { shared: true, status: 'connected' });
    h.addConnection(closedConn, 'staging', { shared: true });
    const token = h.svc.addToken('laptop-claude');
    socketPath = await h.enable();
    open = await connectAgent(socketPath, token.token, { name: 'claude-code', version: '1.0' });
    closed = await connectAgent(socketPath, token.token, { name: 'cursor', version: '2.0' });
    agents.push(open, closed);
    badges = [];
    notices = [];
    clicks = 0;
    focused = false;
    platform = 'darwin';
    warns = [];
  });

  afterEach(async () => {
    for (const a of agents.splice(0)) await a.close().catch(() => undefined);
    await h.cleanup();
  });

  const closeHarness = async () => {
    for (const a of agents.splice(0)) await a.close().catch(() => undefined);
    await h.cleanup();
  };

  const notifier = () =>
    new NeedsYouNotifier({
      setBadgeCount: (n) => void badges.push(n),
      notify: (notice, onClick) => {
        notices.push(notice);
        onClick();
      },
      isFocused: () => focused,
      notifyEnabled: () => h.appState.get<boolean>(NOTIFY_OUTSIDE_WINDOW_KEY) === true,
      requests: () => h.svc.openConnectionRequests(),
      proposals: () => h.proposals.list({ status: 'open', limit: 200 }),
      noteProposals: () => h.noteProposals.list({ status: 'open' }),
      queries: () => h.svc.openQueryRequests(),
      onClick: () => void (clicks += 1),
      log: { warn: (...args) => void warns.push(args) },
      platform,
    });

  const propose = (field: string) =>
    open.client.callTool({
      name: 'propose_reference_rule',
      arguments: {
        connectionId: conn,
        sourceDb: 'shop',
        sourceCollection: 'orders',
        sourceField: field,
        targetDb: 'shop',
        targetCollection: 'customers',
        reason: 'values match',
      },
    });
  const proposeNotes = (field: string) =>
    open.client.callTool({
      name: 'submit_notes',
      arguments: { connectionId: conn, database: 'shop', collection: 'orders', notes: [{ field, text: 'Where the order is.' }] },
    });
  const showQuery = () =>
    open.client.callTool({ name: 'show_query', arguments: { connectionId: conn, database: 'shop', collection: 'orders', kind: 'find', filter: { n: 1 } } });
  const askToOpen = () => closed.client.callTool({ name: 'find', arguments: { connectionId: closedConn, database: 'shop', collection: 'orders' } });

  describe('the badge', () => {
    it('stays unset while nothing needs the user, and follows the count as items come and go', async () => {
      const n = notifier();
      n.refresh();
      expect(badges).toEqual([]);

      await propose('customerId');
      n.refresh();
      await propose('buyerId');
      n.refresh();
      await askToOpen();
      n.refresh();
      expect(badges).toEqual([1, 2, 3]);

      // Another call on the same Connection is still one entry.
      await askToOpen();
      n.refresh();
      expect(badges).toEqual([1, 2, 3]);

      h.svc.setShared(closedConn, false);
      n.refresh();
      expect(badges.at(-1)).toBe(2);
    });

    it('counts each Query request, and drops it once the user declines it (X30 §20.4)', async () => {
      const n = notifier();
      n.refresh();
      await showQuery();
      n.refresh();
      await propose('customerId');
      n.refresh();
      expect(badges).toEqual([1, 2]);
      h.svc.declineQueryRequest(h.svc.openQueryRequests()[0]!.id);
      n.refresh();
      expect(badges).toEqual([1, 2, 1]);
    });

    it('does not count a Proposal that was set aside, and counts it again when reopened', async () => {
      const n = notifier();
      n.refresh();
      await propose('customerId');
      n.refresh();
      const [p] = h.proposals.list({ status: 'open', limit: 10 });
      h.proposals.later(p!.id);
      n.refresh();
      expect(badges).toEqual([1, 0]);
      h.proposals.reopen(p!.id);
      n.refresh();
      expect(badges).toEqual([1, 0, 1]);
    });

    it('counts a pending Note Proposal, not one set aside, and never an Unreviewed Note', async () => {
      const n = notifier();
      n.refresh();
      await proposeNotes('status');
      n.refresh();
      const [p] = h.noteProposals.list({ status: 'open' });
      h.noteProposals.later(p!.id);
      n.refresh();
      h.noteProposals.reopen(p!.id);
      n.refresh();
      expect(badges).toEqual([1, 0, 1]);

      h.tokenRepo.setSaveNotesUnreviewed(h.svc.listTokens()[0]!.id, true);
      await open.client.callTool({
        name: 'submit_notes',
        arguments: { connectionId: conn, database: 'shop', collection: 'customers', notes: [{ field: 'email', text: 'How to reach them.' }] },
      });
      n.refresh();
      expect(h.notesRepo.listUnreviewed()).toHaveLength(1);
      expect(badges).toEqual([1, 0, 1]);
    });

    it('drops a Note Proposal from the count once a Note makes every line obsolete', async () => {
      const n = notifier();
      n.refresh();
      await proposeNotes('status');
      n.refresh();
      expect(badges).toEqual([1]);
      h.notes.write({ connectionId: conn }, { dbName: 'shop', collection: 'orders', field: 'status' }, 'Where the order is.', { reviewed: true, authorKind: 'user', authorTokenId: null, authorName: null });
      n.refresh();
      expect(badges).toEqual([1, 0]);
    });

    it('sets the count at launch from what is already there', async () => {
      await propose('customerId');
      notifier().refresh();
      expect(badges).toEqual([1]);
      expect(notices).toEqual([]);
    });

    it('never sets a badge on Windows, where there is none', async () => {
      platform = 'win32';
      const n = notifier();
      n.refresh();
      await propose('customerId');
      n.refresh();
      expect(badges).toEqual([]);
    });
  });

  describe('the notification', () => {
    it('tells which Agent wants to show a query on which collection', async () => {
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      const n = notifier();
      n.refresh();
      await showQuery();
      n.refresh();
      n.refresh();
      expect(notices).toEqual([{ title: "L'Atelier", body: 'laptop-claude wants to show you a query on shop.orders' }]);
    });

    it('is off until the user turns it on', async () => {
      const n = notifier();
      n.refresh();
      await propose('customerId');
      n.refresh();
      expect(notices).toEqual([]);
    });

    it('tells which Agent asks to open which Connection, and which proposes a rule, once each, and runs the click handler', async () => {
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      const n = notifier();
      n.refresh();
      await askToOpen();
      n.refresh();
      await propose('customerId');
      n.refresh();
      // A second look at the same items is not news.
      n.refresh();
      expect(notices).toEqual([
        { title: "L'Atelier", body: 'laptop-claude asks you to open staging' },
        { title: "L'Atelier", body: 'laptop-claude proposes a Reference Rule' },
      ]);
      expect(clicks).toBe(2);
    });

    it('tells which Agent proposes Notes', async () => {
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      const n = notifier();
      n.refresh();
      await proposeNotes('status');
      n.refresh();
      expect(notices).toEqual([{ title: "L'Atelier", body: 'laptop-claude proposes Notes' }]);
    });

    it('says nothing while the window has focus, and nothing later for what arrived then', async () => {
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      const n = notifier();
      n.refresh();
      focused = true;
      await propose('customerId');
      n.refresh();
      focused = false;
      n.refresh();
      expect(notices).toEqual([]);
    });

    it('says nothing for what arrived while the preference was off, even after it is turned on', async () => {
      const n = notifier();
      n.refresh();
      await propose('customerId');
      n.refresh();
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      n.refresh();
      expect(notices).toEqual([]);
    });

    it('says nothing for items that were open at launch, even with the preference on and the window in the background', async () => {
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      await propose('customerId');
      await askToOpen();
      const n = notifier();
      n.refresh();
      n.refresh();
      expect(notices).toEqual([]);
    });

    it('notifies again for an item that went away and came back', async () => {
      h.appState.set(NOTIFY_OUTSIDE_WINDOW_KEY, true);
      const n = notifier();
      n.refresh();
      await propose('customerId');
      n.refresh();
      const [p] = h.proposals.list({ status: 'open', limit: 10 });
      h.proposals.later(p!.id);
      n.refresh();
      h.proposals.reopen(p!.id);
      n.refresh();
      expect(notices).toHaveLength(2);
    });
  });

  describe('a look that triggers another look', () => {
    it('runs the second after the first, so the badge is set once per change and nothing is told twice', () => {
      const calls: number[] = [];
      let entries = 1;
      const tellings: string[] = [];
      const n: NeedsYouNotifier = new NeedsYouNotifier({
        setBadgeCount: (c) => void calls.push(c),
        notify: (notice) => void tellings.push(notice.body),
        isFocused: () => false,
        notifyEnabled: () => true,
        requests: () => [],
        // Reading the Proposals expires one, which announces itself and asks for another look.
        noteProposals: () => [],
        proposals: () => {
          const out = Array.from({ length: entries }, (_, i) => ({ id: `p${i}`, status: 'pending' as const, backers: [{ tokenName: 'a' }] }));
          if (entries === 2) {
            entries = 1;
            n.refresh();
          }
          return out;
        },
        onClick: () => undefined,
        log: { warn: () => undefined },
        platform: 'darwin',
      });
      n.refresh();
      entries = 2;
      n.refresh();
      expect(calls).toEqual([1, 2, 1]);
      expect(tellings).toEqual(['a proposes a Reference Rule']);
    });
  });

  describe('a request that expires', () => {
    it('is pushed, and the badge drops, when a state read finds it gone', async () => {
      let clock = Date.now();
      await closeHarness();
      h = createAgentHarness({ now: () => clock });
      const id = randomUUID();
      h.addConnection(id, 'staging', { shared: true });
      const t = h.svc.addToken('laptop-claude');
      const path = await h.enable();
      const a = await connectAgent(path, t.token, { name: 'cursor', version: '2.0' });
      agents.push(a);
      await a.client.callTool({ name: 'find', arguments: { connectionId: id, database: 'shop', collection: 'orders' } });
      const n = new NeedsYouNotifier({
        setBadgeCount: (c) => void badges.push(c),
        notify: () => undefined,
        isFocused: () => false,
        notifyEnabled: () => false,
        requests: () => h.svc.openConnectionRequests(),
        proposals: () => [],
        noteProposals: () => [],
        onClick: () => undefined,
        log: { warn: () => undefined },
        platform: 'darwin',
      });
      n.refresh();
      expect(badges).toEqual([1]);

      // Thirty minutes pass; the once-a-minute sweep has not run, but a read of the state finds the request gone.
      clock += 31 * 60 * 1000;
      const pushes = h.states.length;
      expect(h.svc.getState().connectionRequests).toEqual([]);
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(h.states.length).toBeGreaterThan(pushes);
      expect(h.states.at(-1)!.connectionRequests).toEqual([]);
      n.refresh();
      expect(badges).toEqual([1, 0]);
    });
  });

  describe('a look that throws', () => {
    it('is logged by class and does not reach the caller, and the next look works', () => {
      let fail = true;
      const warned: unknown[][] = [];
      const calls: number[] = [];
      const n = new NeedsYouNotifier({
        setBadgeCount: (c) => void calls.push(c),
        notify: () => undefined,
        isFocused: () => false,
        notifyEnabled: () => false,
        requests: () => [],
        noteProposals: () => [],
        proposals: () => {
          if (fail) throw new TypeError('secret detail');
          return [{ id: 'p', status: 'pending' as const, backers: [] }];
        },
        onClick: () => undefined,
        log: { warn: (...a) => void warned.push(a) },
        platform: 'darwin',
      });
      expect(() => n.refresh()).not.toThrow();
      expect(warned).toHaveLength(1);
      expect(JSON.stringify(warned)).not.toContain('secret detail');
      expect(JSON.stringify(warned)).toContain('TypeError');
      fail = false;
      n.refresh();
      expect(calls).toEqual([1]);
    });
  });
});
