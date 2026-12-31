// X01 §9: every place that shows a date writes it in the zone picked in
// Settings, and rewrites it when the zone changes while it is on screen. What
// leaves the screen (a copy, a filter drop, a preset's stored value) stays UTC.
import React from 'react';
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { notifications } from '@mantine/notifications';
import { act, emptyWorkspaceActions, emptyWorkspaceMeta, fireEvent, render, screen, waitFor, within } from '../helpers/render';
import { connectionFixture, installAtelierMock, uninstallAtelierMock } from '../helpers/atelierMock';
import { backer, callRow, proposal } from '../helpers/agentProposalFixture';
import { agentState, token } from '../helpers/agentsWorkspace';
import { KOLKATA, MOMENT, MOMENT_IN, NEW_YORK, showDatesIn } from '../helpers/timeZone';
import { CollectionWorkspaceProvider } from '../../src/pages/Workspace/CollectionWorkspaceProvider';
import { TableView } from '../../src/pages/Workspace/views/TableView';
import { TreeView } from '../../src/pages/Workspace/views/TreeView';
import { JsonView } from '../../src/pages/Workspace/views/JsonView';
import { DocFieldTree } from '../../src/pages/Workspace/views/DocFieldTree';
import { RecentTab } from '../../src/pages/Workspace/views/RecentTab';
import { SavedTab } from '../../src/pages/Workspace/views/SavedTab';
import { DRAGGED_FIELD_MIME } from '../../src/pages/Workspace/builder';
import { JsonTree } from '../../src/pages/Workspace/Aggregation/JsonTree';
import { OutputPanel } from '../../src/pages/Workspace/Aggregation/OutputPanel';
import { CondValueEditor } from '../../src/pages/Workspace/CondValueEditor';
import { DeleteConfirm } from '../../src/pages/Workspace/DeleteConfirm';
import { DocumentEditor } from '../../src/pages/Workspace/DocumentEditor';
import { ReferenceDrawer } from '../../src/features/references/ReferenceDrawer';
import { ReferenceHoverPopover } from '../../src/features/references/ReferenceHoverPopover';
import { ConnectionExpandedTable } from '../../src/features/connections/ConnectionExpandedTable';
import { ActivityLogModal } from '../../src/pages/ActivityLogModal';
import { AuditLogModal } from '../../src/pages/AuditLogModal';
import { DetailPanel } from '../../src/pages/DetailPanel';
import { IndexesTab } from '../../src/pages/IndexesTab';
import { MonitorTab } from '../../src/pages/MonitorTab';
import { AboutUpdatesSection } from '../../src/features/updates/AboutUpdatesSection';
import { WhatsNewContext } from '../../src/features/updates/whatsNewContext';
import { AllActivityPage } from '../../src/features/agents/AllActivityPage';
import { AgentPage } from '../../src/features/agents/AgentPage';
import { AgentsHome } from '../../src/features/agents/AgentsHome';
import { AgentsSidebar } from '../../src/features/agents/AgentsSidebar';
import { ConnectAgentPanel } from '../../src/features/agents/ConnectAgentPanel';
import { ProposalReasons } from '../../src/features/agents/ProposalCard';
import { SessionPage } from '../../src/features/agents/SessionPage';
import { useAgentsTab } from '../../src/features/agents/useAgentsTab';
import { UpdateStateProvider } from '../../src/features/updates/UpdateStateProvider';
import { clearActivity, recordActivity } from '../../src/theme/activityLog';
import type {
  AgentSessionRow,
  AuditEntry,
  CollectionTabState,
  CondNode,
  IndexInfo,
  RecentQuery,
  ReferenceRule,
  ResultViewMode,
  SavedQuerySummary,
} from '@shared/types';

const DATE = { $date: MOMENT };
const DOC = { _id: 1, at: DATE };
const NY_TEXT = MOMENT_IN[NEW_YORK];
const KOLKATA_TEXT = MOMENT_IN[KOLKATA];

let writeText: ReturnType<typeof vi.fn<(text: string) => Promise<void>>>;
beforeEach(() => {
  writeText = vi.fn(async () => undefined);
  // jsdom has no clipboard of its own, so removing this one afterwards restores it.
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
});
afterEach(() => {
  act(() => notifications.clean());
  uninstallAtelierMock();
  delete (navigator as { clipboard?: Clipboard }).clipboard;
  vi.restoreAllMocks();
});

const pageText = () => document.body.textContent ?? '';

/** Expects `text(zone)` on screen in New York, then in Kolkata once the zone changes under the same mount. */
async function followsTheZone(text: (zone: string) => string, read: () => string = pageText) {
  expect(text(NEW_YORK)).not.toBe(text(KOLKATA));
  await waitFor(() => expect(read()).toContain(text(NEW_YORK)));
  expect(read()).not.toContain(text(KOLKATA));
  await showDatesIn(KOLKATA);
  expect(read()).toContain(text(KOLKATA));
  expect(read()).not.toContain(text(NEW_YORK));
}
const standard = (zone: string) => MOMENT_IN[zone as keyof typeof MOMENT_IN];
const localeDateTime = (zone: string) => new Date(MOMENT).toLocaleString(undefined, { timeZone: zone });
const localeTime = (zone: string) => new Date(MOMENT).toLocaleTimeString(undefined, { timeZone: zone });
const titles = () => [...document.querySelectorAll('[title]')].map((el) => el.getAttribute('title')).join('\n');

function inWorkspace(view: ResultViewMode, children: React.ReactNode, state: Partial<CollectionTabState> = {}) {
  return (
    <CollectionWorkspaceProvider
      state={{
        view,
        builder: { projection: [], sort: '', limit: '' },
        queryRaw: '{}',
        page: 0,
        pageSize: 50,
        activeBuilderTab: 'Builder',
        ...state,
      }}
      actions={emptyWorkspaceActions()}
      meta={emptyWorkspaceMeta()}
    >
      {children}
    </CollectionWorkspaceProvider>
  );
}

beforeEach(() => showDatesIn(NEW_YORK));

describe('query results', () => {
  const table = (docs: unknown[]) => render(inWorkspace('Table', <TableView documents={docs} onColumnResize={vi.fn()} onRowExpand={vi.fn()} />));

  it('Table cell', async () => {
    table([DOC]);
    await followsTheZone(standard);
  });

  it('Table: copying and dragging a cell give the UTC value, whatever is shown', async () => {
    table([DOC]);
    const cell = screen.getByTitle(/Drag to add "at/);
    expect(cell.textContent).toContain(NY_TEXT);

    const setData = vi.fn();
    fireEvent.dragStart(cell, { dataTransfer: { setData, setDragImage: vi.fn(), effectAllowed: '' } });
    const payload = setData.mock.calls.find(([mime]) => mime === DRAGGED_FIELD_MIME)![1] as string;
    expect(payload).toContain(MOMENT);
    expect(payload).not.toContain('EST');

    fireEvent.contextMenu(cell);
    fireEvent.click(await screen.findByText('Copy value'));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(MOMENT));
  });

  it('the full-value popover: shows the zone, copies UTC', async () => {
    table([DOC]);
    const cell = screen.getByTitle(/Drag to add "at/);
    fireEvent.mouseEnter(cell);
    fireEvent.click(within(cell).getByRole('button', { name: 'Expand cell value' }));
    const dialog = await screen.findByRole('dialog', { name: 'Full value' });
    await followsTheZone(standard, () => dialog.textContent ?? '');
    fireEvent.click(within(dialog).getByRole('button', { name: /^Copy/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(MOMENT));
  });

  it('the ids listed before a delete', async () => {
    installAtelierMock();
    render(
      <DeleteConfirm
        connectionId="c1"
        dbName="shop"
        collection="orders"
        connectionName="Shop"
        source="selection"
        docs={[{ _id: DATE }, { _id: 2 }]}
        onClose={vi.fn()}
        onDeleted={vi.fn()}
      />,
    );
    await followsTheZone(standard, () => screen.getByRole('list', { name: 'Documents to delete' }).textContent ?? '');
  });

  it("a date _id: the name of the row's actions in Table, the visible id and its tooltip in Tree", async () => {
    const day = (zone: string) => standard(zone).slice(0, 10);
    const { unmount } = table([{ _id: DATE, n: 1 }]);
    const names = () => [...document.querySelectorAll('[aria-label]')].map((el) => el.getAttribute('aria-label')).join('\n');
    await followsTheZone((zone) => `More actions for document ${day(zone)}`, names);
    unmount();

    await showDatesIn(NEW_YORK);
    render(inWorkspace('Tree', <TreeView documents={[{ _id: DATE, n: 1 }]} onSelect={vi.fn()} onRowExpand={vi.fn()} />));
    expect(screen.getByTitle(NY_TEXT).textContent).toBe(`${NY_TEXT.slice(0, 12)}…`);
    await followsTheZone(standard, titles);
  });

  it('Tree: the collapsed preview', async () => {
    render(inWorkspace('Tree', <TreeView documents={[DOC]} onSelect={vi.fn()} onRowExpand={vi.fn()} />));
    await followsTheZone(standard);
  });

  it('the expanded field tree', async () => {
    render(<DocFieldTree doc={DOC} docId="d" expandedPaths={new Set()} onToggle={vi.fn()} copiedPath={null} onCopy={vi.fn()} onOpenMenu={vi.fn()} />);
    await followsTheZone(standard);
  });

  it('JSON: shell form carries the offset; Canonical EJSON and copies do not', async () => {
    const view = render(inWorkspace('JSON', <JsonView documents={[DOC]} />));
    fireEvent.click(screen.getByRole('button', { name: /^Copy .* for document/ }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(writeText.mock.calls[0]![0]).toContain(MOMENT);
    await followsTheZone((zone) => (zone === NEW_YORK ? 'ISODate("2026-11-17T22:01:24.000-05:00")' : 'ISODate("2026-11-18T08:31:24.000+05:30")'));

    view.rerender(inWorkspace('JSON', <JsonView documents={[DOC]} />, { jsonDisplay: 'canonical' }));
    expect(pageText()).toContain(MOMENT);
    expect(pageText()).not.toContain('+05:30');
  });
});

describe('aggregation results', () => {
  const panel = (view: ResultViewMode) =>
    render(
      <OutputPanel
        stacked={false}
        height={260}
        view={view}
        lastRun={{ ranAt: MOMENT, stageCounts: {}, stageSamples: {}, rows: [{ at: new Date(MOMENT), nested: { at: new Date(MOMENT) } }], durationMs: 5 }}
        outputStale={false}
        running={false}
        pipelineName={null}
        outputUnordered={false}
        stage={null}
        onRunToStage={vi.fn()}
        onHeightChange={vi.fn()}
        onHeightCommit={vi.fn()}
        onViewChange={vi.fn()}
        onSaveAsCollection={vi.fn()}
        onSaveAsView={vi.fn()}
        onRun={vi.fn()}
        runBlockedReason={null}
        source={{ connectionId: 'c1', dbName: 'shop', collection: 'orders' }}
      />,
    );

  it.each(['Table', 'Tree'] as const)('%s: a date cell follows the zone; a document holding one stays EJSON', async (view) => {
    panel(view);
    await followsTheZone(standard);
    expect(pageText()).toContain(`{"at":{"$date":"${MOMENT}"}}`);
  });

  it('JSON stays EJSON in UTC', () => {
    panel('JSON');
    expect(pageText()).toContain(MOMENT);
    expect(pageText()).not.toContain('EST');
  });

  it('the value tree', async () => {
    render(<JsonTree value={{ at: DATE }} />);
    await followsTheZone(standard);
  });
});

describe('the Query Builder', () => {
  const editor = (node: Partial<CondNode>) => {
    const onPatch = vi.fn();
    render(
      <CondValueEditor
        node={{ kind: 'cond', field: 'f', op: '$eq', valType: 'date', value: MOMENT, ...node }}
        readOnly={false}
        problem={undefined}
        onPatch={onPatch}
        onTypeChange={vi.fn()}
        suggestionContext={null}
        wide
        dim={undefined}
      />,
    );
    return onPatch;
  };

  it('the line under a date value', async () => {
    editor({});
    await followsTheZone(standard);
  });

  it('the creation date under an ObjectId', async () => {
    editor({ valType: 'objectid', value: '507f1f77bcf86cd799439011' });
    await followsTheZone((zone) => (zone === NEW_YORK ? 'created 2012-10-17 17:13:27 EDT' : 'created 2012-10-18 02:43:27 GMT+5:30'));
  });

  it('the date picker shows and reads the zone, and writes UTC', async () => {
    const onPatch = editor({});
    fireEvent.click(screen.getByRole('button', { name: 'Pick date' }));
    const input = (await screen.findByLabelText('Date and time')) as HTMLInputElement;
    await followsTheZone((zone) => (zone === NEW_YORK ? '2026-11-17T22:01' : '2026-11-18T08:31'), () => input.value);
    fireEvent.change(input, { target: { value: '2026-03-04T05:30' } });
    expect(onPatch.mock.lastCall![0]).toEqual({ value: '2026-03-04T00:00:00.000Z' });
  });

  it('Start of today is midnight in the zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: Date.parse(MOMENT) });
    try {
      const onPatch = editor({});
      fireEvent.click(screen.getByRole('button', { name: 'Pick date' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Start of today' }));
      expect(onPatch.mock.lastCall![0]).toEqual({ value: '2026-11-17T05:00:00.000Z' });
    } finally {
      vi.useRealTimers();
    }
  });
});

it('the Document Editor names the moment under a date, and leaves the typed text in UTC', async () => {
  installAtelierMock();
  render(<DocumentEditor mode="edit" connectionId="c1" dbName="shop" collection="orders" doc={DOC} onClose={vi.fn()} onSaved={vi.fn()} />);
  await followsTheZone((zone) => `Shown as: ${standard(zone)}`);
  expect(screen.getAllByRole('textbox').map((el) => (el as HTMLInputElement).value).join('\n')).toContain('2026-11-18T03:01:24');
});

describe('references', () => {
  const rule: ReferenceRule = {
    id: 'r1',
    owner: { familyId: 'fam-1' },
    sourceDb: 'app',
    sourceCollection: 'orders',
    sourceField: 'userId',
    targetDb: 'app',
    targetCollection: 'users',
    targetField: '_id',
    projection: [],
    enabled: true,
    displayTemplate: 'joined {at}',
    createdAt: MOMENT,
    updatedAt: MOMENT,
  };
  const found = { ruleId: 'r1', found: true, documents: [DOC], durationMs: 1 };

  it('the drawer: its fields and the display template', async () => {
    installAtelierMock({ refs: { resolve: async () => found } });
    render(
      <ReferenceDrawer
        stack={[{ id: 'f1', rule, value: 'u1', label: 'userId' }]}
        connectionId="c1"
        pinned={false}
        onPush={vi.fn()}
        onPop={vi.fn()}
        onClose={vi.fn()}
        onTogglePin={vi.fn()}
        width={320}
      />,
    );
    await followsTheZone((zone) => `joined ${standard(zone)}`);
    expect(screen.getAllByText(KOLKATA_TEXT, { exact: false }).length).toBeGreaterThan(1);
  });

  it('the drawer: a document picked from a list keeps a UTC label with the tab, and shows the zone in the trail', async () => {
    installAtelierMock({ refs: { resolve: async () => ({ ...found, documents: [DOC, { _id: 2, at: DATE }] }) } });
    const pushed: string[] = [];
    function Drawer() {
      const [stack, setStack] = React.useState<React.ComponentProps<typeof ReferenceDrawer>['stack']>([{ id: 'f1', rule, value: 'u1', label: 'userId' }]);
      return (
        <ReferenceDrawer
          stack={stack}
          connectionId="c1"
          pinned={false}
          onPush={(f) => {
            pushed.push(f.label);
            setStack((s) => [...s, f]);
          }}
          onPop={vi.fn()}
          onClose={vi.fn()}
          onTogglePin={vi.fn()}
          width={320}
        />
      );
    }
    render(<Drawer />);
    fireEvent.click((await screen.findAllByText(`joined ${NY_TEXT}`))[0]!);
    expect(pushed).toEqual([`joined ${MOMENT_IN.UTC}`]);
    await followsTheZone((zone) => `userId›joined ${standard(zone)}`);
  });

  it('the hover preview', async () => {
    render(<ReferenceHoverPopover rule={rule} anchorRect={new DOMRect()} result={found} loading={false} error={null} />);
    await followsTheZone(standard);
  });
});

describe('lists and logs', () => {
  const conn = connectionFixture({ id: 'c1', name: 'Shop', status: 'connected', lastUsedAt: MOMENT, defaultDb: 'shop' });

  it('Recent: the tooltip of a run and of an Agent call', async () => {
    const run = {
      id: 'r1',
      connectionId: 'c1',
      dbName: 'shop',
      collection: 'orders',
      kind: 'find',
      payload: { kind: 'find', builder: { projection: [], sort: '', limit: '' }, queryRaw: '{"a":1}' },
      ranAt: MOMENT,
      durationMs: 1,
    } as RecentQuery;
    installAtelierMock({
      recent: { list: async () => [run] },
      agentAccess: { listCalls: async (q) => (q.tool === 'find' ? [callRow({ id: 'k', ts: MOMENT, connectionId: 'c1', database: 'shop', collection: 'orders' })] : []) },
    });
    render(<RecentTab connectionId="c1" dbName="shop" collection="orders" onRunHere={vi.fn()} onLoad={vi.fn()} onAgentActivity={vi.fn()} onAgentSession={vi.fn()} />);
    await screen.findByTestId('recent-agent-row');
    await screen.findByTestId('recent-row');
    await followsTheZone(standard, titles);
    expect(titles().split(KOLKATA_TEXT)).toHaveLength(3);
  });

  it('Saved: the day a query was updated', async () => {
    const saved: SavedQuerySummary = { id: 'q1', connectionId: 'c1', dbName: 'shop', collection: 'orders', kind: 'find', name: 'Unpaid', updatedAt: MOMENT };
    installAtelierMock({ saved: { list: async () => [saved] } });
    render(<SavedTab connectionId="c1" dbName="shop" collection="orders" onRunHere={vi.fn()} onOpenInTab={vi.fn()} />);
    await followsTheZone((zone) => new Date(MOMENT).toLocaleDateString(undefined, { timeZone: zone }));
  });

  it('Connections: the tooltip of the last use', async () => {
    installAtelierMock();
    render(
      <ConnectionExpandedTable
        connections={[conn]}
        initialQuery=""
        returnFocusTo={null}
        onClose={vi.fn()}
        onConnect={vi.fn()}
        onManage={vi.fn()}
        onEdit={vi.fn()}
        onDelete={vi.fn()}
        onDisconnect={vi.fn()}
        onAdd={vi.fn()}
        onImport={vi.fn()}
        tabCountFor={() => 0}
        onDeleteMany={vi.fn(async () => undefined)}
      />,
    );
    await followsTheZone(standard, titles);
  });

  it('collection details: the tooltip of the last change', async () => {
    installAtelierMock({
      mongo: { status: async (id) => ({ id, status: 'connected' }), onStatus: () => () => {} },
      meta: {
        listDatabases: async () => [{ name: 'shop', sizeOnDisk: 1, empty: false }],
        listCollections: async () => [{ name: 'orders', type: 'collection' as const, capped: false, lastModified: MOMENT }],
      },
    });
    render(
      <MemoryRouter>
        <DetailPanel selected={conn} loading={false} onDelete={vi.fn()} onDisconnect={vi.fn()} />
      </MemoryRouter>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Collections' }));
    await screen.findByRole('table', { name: 'Collections in shop' });
    await followsTheZone(standard, titles);
  });

  it('Indexes: since when uses are counted', async () => {
    const index: IndexInfo = {
      name: '_id_',
      key: [{ field: '_id', direction: 1 }],
      isIdIndex: true,
      unique: false,
      sparse: false,
      hidden: false,
      version: 2,
      sizeBytes: 1,
      usage: { ops: 12, since: MOMENT },
    };
    installAtelierMock({ index: { list: async () => [index] } });
    render(<IndexesTab connectionId="c1" dbName="shop" collection="orders" />);
    await screen.findByText('_id_');
    expect(titles()).toContain(`since ${localeDateTime(NEW_YORK)}`);
    fireEvent.click(screen.getByText('_id_'));
    await followsTheZone((zone) => `since ${localeDateTime(zone)}`);
    expect(titles()).toContain(`since ${localeDateTime(KOLKATA)}`);
  });

  it('Monitor: when a slow operation ran', async () => {
    installAtelierMock({
      meta: { listDatabases: async () => [{ name: 'shop', sizeOnDisk: 0, empty: false }] },
      admin: {
        currentOp: async () => ({ ops: [] }),
        profileStatus: async () => ({ level: 1 as const, slowms: 20 }),
        profileTail: async () => ({ docs: [{ op: 'query', ns: 'shop.orders', millis: 3, ts: DATE }] }),
      },
    });
    render(<MonitorTab conn={conn} runtime={{ id: 'c1', status: 'connected' }} />);
    await followsTheZone(localeDateTime, () => screen.getByRole('region', { name: 'Profiler' }).textContent ?? '');
  });

  it('the activity log', async () => {
    clearActivity();
    recordActivity({ id: 'a1', level: 'error', title: 'T', message: 'boom', at: MOMENT });
    render(<ActivityLogModal onClose={vi.fn()} />);
    await followsTheZone(localeTime);
    clearActivity();
  });

  it('the audit log', async () => {
    const entry = {
      id: 'e1',
      connectionId: 'c1',
      dbName: 'shop',
      collection: 'orders',
      op: 'deleteMany',
      summary: { op: 'deleteMany', filter: '{}', deletedCount: 4 },
      outcome: 'ok',
      reversible: false,
      durationMs: 4,
      ranAt: MOMENT,
    } as AuditEntry;
    installAtelierMock({ conn: { list: async () => [conn] }, audit: { list: async () => [entry] } });
    render(<AuditLogModal initialConnectionId={null} onClose={vi.fn()} />);
    await followsTheZone(localeDateTime, () => within(screen.getByRole('dialog', { name: 'Audit log' })).queryByRole('table')?.textContent ?? '');
  });
});

it('About and updates: when the update was downloaded', async () => {
  installAtelierMock({
    updates: {
      getState: async () => ({
        status: 'ready' as const,
        version: '99.0.0',
        highlights: [],
        changeCount: null,
        releaseUrl: 'https://example.test',
        lastCheckedAt: MOMENT,
        downloadedAt: MOMENT,
      }),
      onState: () => () => {},
    },
  });
  render(
    <UpdateStateProvider>
      <WhatsNewContext.Provider value={{ open: vi.fn() }}>
        <AboutUpdatesSection />
      </WhatsNewContext.Provider>
    </UpdateStateProvider>,
  );
  await followsTheZone((zone) => (zone === NEW_YORK ? 'on 17 Nov 2026 at 22:01' : 'on 18 Nov 2026 at 08:31'));
});

describe('Agents mode', () => {
  const day = (zone: string) => (zone === NEW_YORK ? 'Nov 17' : 'Nov 18');
  const dayAndClock = (zone: string) => (zone === NEW_YORK ? 'Nov 17 22:01' : 'Nov 18 08:31');
  const date = (zone: string) => new Date(MOMENT).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: zone });
  const session: AgentSessionRow = {
    id: 's1',
    tokenId: 't1',
    tokenName: 'laptop',
    clientName: 'claude-code',
    clientVersion: '2',
    folder: null,
    startedAt: MOMENT,
    endedAt: MOMENT,
    endReason: 'client-closed',
    callCount: 3,
    refusedCount: 0,
    failedCount: 0,
    lastCallAt: MOMENT,
  };
  const state = agentState({ tokens: [token('t1', 'laptop', { createdAt: MOMENT, lastUsedAt: MOMENT })] });
  const call = callRow({ id: 'k', ts: MOMENT, connectionId: 'c1', sessionId: 's1' });
  const install = () =>
    installAtelierMock({
      agentAccess: {
        listSessions: async (q) => (q.before ? [] : [session]),
        getSession: async () => ({ session, olderId: null, newerId: null }),
        sessionReached: async () => [],
        listCalls: async (q) => (q.before ? [] : [call]),
        listCallFacets: async () => ({ connections: [], tools: [], agents: [] }),
        copySetup: async ({ id }) => ({ tokenId: id, copiedAt: MOMENT }),
        onCall: () => () => {},
      },
    });
  beforeEach(() => {
    install();
  });

  it('All activity: the time cell and its tooltip', async () => {
    render(<AllActivityPage page={{ kind: 'activity' }} state={state} connections={[]} onNavigate={vi.fn()} onOpenQuery={vi.fn()} />);
    await screen.findByTestId('activity-row');
    expect(titles()).toContain(localeDateTime(NEW_YORK));
    await followsTheZone(dayAndClock);
    expect(titles()).toContain(localeDateTime(KOLKATA));
  });

  it('an Agent: when it was created and last used, and its sessions', async () => {
    render(<AgentPage page={{ kind: 'agent', tokenId: 't1' }} state={state} onNavigate={vi.fn()} />);
    await followsTheZone(dayAndClock);
    expect(screen.getByTestId('agent-page-dates').textContent).toBe(`Created ${day(KOLKATA)} · last used ${date(KOLKATA)}`);
    expect(titles()).toContain(localeDateTime(KOLKATA));
  });

  it('a session: when it connected and ended', async () => {
    render(<SessionPage page={{ kind: 'session', sessionId: 's1', tokenId: 't1' }} state={state} openConnection={vi.fn()} onOpenQuery={vi.fn()} onNavigate={vi.fn()} />);
    const identity = await screen.findByTestId('session-identity');
    await waitFor(() => expect(identity.textContent).toContain('connected'));
    await followsTheZone((zone) => (zone === NEW_YORK ? '22:01' : '08:31'), () => screen.getByTestId('session-identity').textContent ?? '');
  });

  it('the sidebar: an ended session', async () => {
    render(<AgentsSidebar state={state} page={{ kind: 'agent', tokenId: 't1' }} onNavigate={vi.fn()} />);
    if (!pageText().includes('ended')) fireEvent.click(screen.getByRole('button', { name: 'Expand laptop' }));
    await followsTheZone((zone) => `ended · ${dayAndClock(zone)}`);
  });

  it('Home: the last Agent call on a Connection', async () => {
    render(
      <AgentsHome
        state={state}
        connections={[connectionFixture({ id: 'c1', name: 'Shop', shareWithAgents: true })]}
        activity={new Map([['c1', { lastAt: MOMENT, lastOutcome: 'ok', recent: new Map() }]])}
        onRetryActivity={vi.fn()}
        openConnection={vi.fn()}
        onNavigate={vi.fn()}
        onOpenQuery={vi.fn()}
      />,
    );
    await followsTheZone(date);
  });

  it('a Proposal: when each Agent backed it', async () => {
    render(<ProposalReasons proposal={proposal({ backers: [backer({ createdAt: MOMENT })] })} withBackers />);
    await followsTheZone(date);
    expect(titles()).toContain(localeDateTime(KOLKATA));
  });

  it('Connect an Agent: when the setup was copied', async () => {
    function Panel() {
      const tab = useAgentsTab();
      const { show } = tab;
      React.useEffect(() => show({ kind: 'connect', tokenId: 't1' }), [show]);
      return tab.open && tab.page.kind === 'connect' ? (
        <ConnectAgentPanel state={state} tokenId={tab.page.tokenId} drafts={tab.connectDrafts} onAction={tab.connectAction} onNavigate={vi.fn()} />
      ) : null;
    }
    render(<Panel />);
    fireEvent.click(await screen.findByRole('button', { name: /^Copy/ }));
    await followsTheZone((zone) => `clipboard at ${zone === NEW_YORK ? '22:01' : '08:31'}`);
  });
});
