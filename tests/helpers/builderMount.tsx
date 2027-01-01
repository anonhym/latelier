// Mounts the Workspace on one collection tab with the builder open, so a row's
// edits round-trip through the real drawer and the tab's saved state.
import { vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import Workspace from '../../src/pages/Workspace';
import { render } from './render';
import { installAtelierMock } from './atelierMock';
import type { CollectionTabState, WorkspaceTab } from '@shared/types';
import type { IpcApi } from '@shared/ipc';

const now = '2026-11-18T12:00:00.000Z';

type Overrides = NonNullable<Parameters<typeof installAtelierMock>[0]>;

export function lastQuery(updateSpy: ReturnType<typeof vi.fn>): string | undefined {
  for (let i = updateSpy.mock.calls.length - 1; i >= 0; i--) {
    const patch = (updateSpy.mock.calls[i]?.[1] as { state?: Partial<CollectionTabState> } | undefined)?.state;
    if (patch && 'queryRaw' in patch) return patch.queryRaw;
  }
  return undefined;
}

export async function mountBuilder(
  queryRaw: string,
  { docs = [], prefs }: { docs?: Record<string, unknown>[]; prefs?: Overrides['prefs'] } = {},
) {
  const state: CollectionTabState = {
    view: 'Tree',
    builder: { projection: [], sort: '', limit: '' },
    queryRaw,
    page: 0,
    pageSize: 50,
    activeBuilderTab: 'Builder',
    lastRun: { documents: [], durationMs: 0, ranAt: now },
  };
  const tab: WorkspaceTab = {
    id: 't1',
    kind: 'collection',
    connectionId: 'c1',
    dbName: 'mydb',
    collection: 'users',
    position: 0,
    isActive: true,
    openedAt: now,
    pinned: false,
    state,
  };
  const updateSpy = vi.fn(async () => tab);
  installAtelierMock({
    tabs: {
      list: async () => [tab],
      setActive: async (id) => ({ id }),
      update: updateSpy as unknown as IpcApi['tabs']['update'],
    },
    conn: {
      list: async () => [
        {
          id: 'c1',
          name: 'Local',
          color: '#1A6835',
          host: 'localhost',
          port: 27017,
          connectionType: 'standard' as const,
          readOnly: false,
          status: 'connected' as const,
        },
      ],
    },
    query: {
      find: vi.fn(async () => ({ documents: [], durationMs: 1, hasMore: false })),
      count: async () => ({ count: 0 }),
    },
    meta: { sampleSchema: vi.fn(async () => ({ docs })) as unknown as IpcApi['meta']['sampleSchema'] },
    ...(prefs ? { prefs } : {}),
  });
  render(
    <MemoryRouter initialEntries={['/workspace']}>
      <Workspace />
    </MemoryRouter>,
  );
  return updateSpy;
}
