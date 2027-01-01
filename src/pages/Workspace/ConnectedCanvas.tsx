import React from 'react';
import { Button, UnstyledButton } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { ownGet } from '../../utils/ownProperty';
import type { DbInfo } from '@shared/ipc';
import type { ConnectionSummary } from '@shared/types';
import { api } from '../../api/atelier';
import { isEmptyServer, SYSTEM_DBS } from '../../features/sampleData/addSampleData';
import { SAMPLE_DB } from '../../features/sampleData/sampleDataset';
import { logFailure } from '../../utils/rendererLog';
import { CreateCollectionDrawer } from './CreateCollectionDrawer';
import { ImportDialog } from './ImportDialog';
import type { ConnectionCache } from './navigatorTreeReducer';

const MAX_ROWS = 8;

interface ConnectedCanvasProps {
  connection: ConnectionSummary;
  /** The navigator's cache for `connection`; what is missing is loaded from here. */
  cache: ConnectionCache | undefined;
  loadDbs: (connectionId: string) => unknown;
  loadColls: (connectionId: string, dbName: string, opts?: { stats?: boolean }) => unknown;
  onOpen: (input: { connectionId: string; dbName: string; collection: string }) => void;
  onSearch: () => void;
  /** Opens the sample data confirmation for `connection`. */
  onAddSampleData: () => void;
  /** A collection was created here, or filled: list its database again. */
  onDatabaseChanged: (dbName: string) => void;
}

/**
 * Whether the server is known to hold no database of the user's. The cached
 * listing leaves the system databases out, so an empty one reads the same on a
 * new server and for a user who may not list its databases: one whole listing
 * tells them apart. An answer belongs to the listing it was asked about.
 */
function useEmptyServer(connectionId: string, cache: ConnectionCache | undefined, skip: boolean): boolean {
  const [emptyListing, setEmptyListing] = React.useState<DbInfo[] | null>(null);
  const dbs = cache?.dbs ?? null;
  const ask = !skip && !cache?.err && dbs?.length === 0;
  React.useEffect(() => {
    if (!ask) return;
    let live = true;
    api.meta.listDatabases({ connectionId, includeSystem: true }).then(
      (all) => {
        if (live && isEmptyServer(all.map((d) => d.name))) setEmptyListing(dbs);
      },
      (err: unknown) => logFailure('checking for an empty server', err),
    );
    return () => {
      live = false;
    };
  }, [ask, connectionId, dbs]);
  return ask && emptyListing === dbs;
}

/**
 * A Connection open and no tab in front (W01 §14.7): a few of its collections
 * to open in one click, and the palette for the rest.
 */
export function ConnectedCanvas({
  connection,
  cache,
  loadDbs,
  loadColls,
  onOpen,
  onSearch,
  onAddSampleData,
  onDatabaseChanged,
}: ConnectedCanvasProps) {
  const T = themeVars;
  // A file is imported into a collection, so on an empty server one is created first.
  const [creating, setCreating] = React.useState<'collection' | 'import' | null>(null);
  const [importTarget, setImportTarget] = React.useState<{ dbName: string; collection: string } | null>(null);
  const empty = useEmptyServer(connection.id, cache, connection.readOnly);
  // User databases first: admin/config/local are rarely where the work is.
  const dbs = React.useMemo(
    () => [...(cache?.dbs ?? [])].sort((a, b) => Number(SYSTEM_DBS.has(a.name)) - Number(SYSTEM_DBS.has(b.name))),
    [cache?.dbs],
  );
  const rows: { dbName: string; name: string; count?: number; cached?: boolean }[] = [];
  for (const db of dbs) {
    for (const c of (cache && ownGet(cache.colls, db.name)) ?? []) {
      if (rows.length < MAX_ROWS) rows.push({ dbName: db.name, name: c.name, count: c.documentCount, cached: c.countsCached });
    }
  }

  // Load only as far as the list needs: one database's collections at a time
  // until eight are known. Each database is asked once, so a failed read
  // does not retry in a loop.
  const asked = React.useRef(new Set<string>());
  // The sweep lists names only, so the databases these rows come from are read
  // once with their figures; the cached ones show (marked) until those land.
  const statted = React.useRef(new Set<string>());
  const id = connection.id;
  React.useEffect(() => {
    if (!cache?.dbs) {
      if (!cache?.dbsLoading && !cache?.err && !asked.current.has('')) {
        asked.current.add('');
        loadDbs(id);
      }
      return;
    }
    for (const dbName of new Set(rows.map((r) => r.dbName))) {
      if (statted.current.has(dbName) || ownGet(cache.collsLoading, dbName)) continue;
      statted.current.add(dbName);
      loadColls(id, dbName, { stats: true });
    }
    if (rows.length >= MAX_ROWS || Object.values(cache.collsLoading).some(Boolean)) return;
    const next = dbs.find((d) => !ownGet(cache.colls, d.name) && !asked.current.has(d.name));
    if (next) {
      asked.current.add(next.name);
      statted.current.add(next.name);
      loadColls(id, next.name);
    }
  });

  // The offer goes away once the server holds something, and takes the focused
  // button with it: the first collection is the next thing to act on.
  const listRef = React.useRef<HTMLUListElement>(null);
  const wasEmpty = React.useRef(false);
  const hasRows = rows.length > 0;
  React.useEffect(() => {
    if (empty) wasEmpty.current = true;
    if (!hasRows || !wasEmpty.current || creating || importTarget) return;
    wasEmpty.current = false;
    if (document.activeElement === document.body) listRef.current?.querySelector('button')?.focus();
  }, [empty, hasRows, creating, importTarget]);

  return (
    <div style={{ width: '100%', maxWidth: 560, margin: '0 auto', padding: '48px 16px' }}>
      <div style={{ fontSize: T.fsMd, fontWeight: 600, color: T.text, marginBottom: empty ? 4 : 12 }}>
        {connection.name} is connected
      </div>
      {empty && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: T.gapLg, fontSize: T.fsSm, color: T.textMuted }}>
          <div>There are no databases on this server yet.</div>
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: T.gapXl,
              padding: 16,
              background: T.surface,
              border: `1px solid ${T.border}`,
              borderRadius: T.r,
            }}
          >
            <div style={{ flex: 1 }}>
              <div style={{ fontSize: T.fsMd, fontWeight: 600, color: T.text }}>Try it with sample data</div>
              <div style={{ marginTop: 4, lineHeight: 1.5 }}>
                A small shop with 500 orders, 50 customers and 30 products, in a new database called{' '}
                <code style={{ fontFamily: 'var(--atelier-font-mono, "JetBrains Mono", monospace)' }}>{SAMPLE_DB}</code>.
                Drop it whenever you like.
              </div>
            </div>
            <Button variant="default" size="xs" onClick={onAddSampleData}>
              Add sample data…
            </Button>
          </div>
          <div style={{ display: 'flex', gap: T.gapSm }}>
            <Button variant="default" size="xs" onClick={() => setCreating('collection')}>
              Create a collection
            </Button>
            <Button variant="default" size="xs" onClick={() => setCreating('import')}>
              Import a file
            </Button>
          </div>
        </div>
      )}
      {rows.length > 0 && (
        <ul ref={listRef} aria-label="Collections" style={{ listStyle: 'none', margin: '0 0 16px', padding: 0 }}>
          {rows.map((r) => (
            <li key={`${r.dbName}\u0000${r.name}`}>
              <UnstyledButton
                onClick={() => onOpen({ connectionId: id, dbName: r.dbName, collection: r.name })}
                style={{
                  display: 'flex',
                  width: '100%',
                  gap: T.gapSm,
                  padding: '6px 8px',
                  borderRadius: 4,
                  fontSize: T.fsSm,
                  color: T.text,
                }}
              >
                <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  <span style={{ color: T.textMuted }}>{r.dbName}.</span>
                  {r.name}
                </span>
                {r.count !== undefined && (
                  <span
                    title={r.cached ? 'As of the last time this database was opened' : undefined}
                    style={{ color: T.textMuted, fontSize: T.fsXs }}
                  >
                    {r.cached ? '~' : ''}
                    {r.count.toLocaleString()}
                  </span>
                )}
              </UnstyledButton>
            </li>
          ))}
        </ul>
      )}
      {!empty && (
        <Button variant="default" size="xs" onClick={onSearch}>
          Search collections {formatShortcut('⌘P', isMacRenderer())}
        </Button>
      )}
      {creating && (
        <CreateCollectionDrawer
          connectionId={id}
          note={
            creating === 'import'
              ? 'A file is imported into a collection. Name a new one for it, then choose the file.'
              : undefined
          }
          onCancel={() => setCreating(null)}
          onCreated={({ dbName, name }) => {
            if (creating === 'import') setImportTarget({ dbName, collection: name });
            setCreating(null);
            onDatabaseChanged(dbName);
          }}
        />
      )}
      {importTarget && (
        <ImportDialog
          connectionId={id}
          dbName={importTarget.dbName}
          collection={importTarget.collection}
          onClose={() => setImportTarget(null)}
          onImported={() => onDatabaseChanged(importTarget.dbName)}
          onPartialImport={() => onDatabaseChanged(importTarget.dbName)}
          onUndone={() => onDatabaseChanged(importTarget.dbName)}
        />
      )}
    </div>
  );
}
