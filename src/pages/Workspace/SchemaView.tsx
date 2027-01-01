import React from 'react';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { ActionIcon, Button, Loader, Tooltip } from '@mantine/core';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import type { FilterNode, SchemaSampleEntry, SchemaTabState } from '@shared/types';
import { SCHEMA_SAMPLE_MAX } from '@shared/defaults';
import { ContextMenu, type ContextMenuState } from '../../components/ContextMenu';
import { summarizeSchema, fieldDisplay } from './schemaSummary';
import { sampleValues } from './schemaValues';
import { dropSchemaValues, startSchemaSample, useSchemaValues } from './schemaValueStore';
import { SchemaValuesPanel } from './SchemaValuesPanel';
import { isSecretFieldPath } from '../../utils/secretFieldPath';
import { onlyLiteral, pathRefusal } from './literalField';
import { useConnectionFamily } from '../../features/connections/useConnectionFamily';
import { NoteEditor } from '../../features/notes/NoteEditor';
import { COLLECTION_NOTE_LABEL, NOTES_HEADING, NOT_SEEN_HEADING } from '../../features/notes/noteCopy';
import { fieldNotes, noteFor, normalizeSamplePath, notesNotSeen } from '../../features/notes/noteLookup';
import { useConnectionNotes } from '../../features/notes/notesStore';

interface Props {
  /** Keys the sampled values held in memory. */
  tabId: string;
  connectionId: string;
  dbName: string;
  collection: string;
  state: SchemaTabState;
  /** `tabId` names the tab patched: a sample can answer after another took the screen. */
  onPatch: (patch: Partial<SchemaTabState>, tabId?: string) => void;
  /** Adds the field to the Documents filter, running nothing. Omitted: no such menu item. */
  onFilterField?: (path: string, segmentations?: string[][]) => void;
  /** Adds one sampled value to the Documents filter, running nothing. Omitted: no such button. */
  onFilterValue?: (node: FilterNode) => void;
  /** Opens the create-index drawer on the field. Omitted (a view, a Read-Only Connection): no such menu item. */
  onCreateIndex?: (path: string) => void;
}

// Bounded by `meta:sampleSchema`'s zod max: a larger size is refused with
// VALIDATION before the service runs (see SCHEMA_SAMPLE_MAX).
const SAMPLE_SIZE_OPTIONS = [50, 100, SCHEMA_SAMPLE_MAX];

export function SchemaView({
  tabId,
  connectionId,
  dbName,
  collection,
  state,
  onPatch,
  onFilterField,
  onFilterValue,
  onCreateIndex,
}: Props) {
  const T = themeVars;
  const [menu, setMenu] = React.useState<ContextMenuState | null>(null);
  const { notes, loaded: notesLoaded, error: notesError, reload: reloadNotes } = useConnectionNotes(connectionId);
  // An editor opened before the read settled would take an existing Note for a new one, and a save could then write a Family Note over the local row.
  const notesReady = notesLoaded && notesError === null;
  const family = useConnectionFamily(connectionId);
  // A row's menu asks its Note editor to open by bumping that row's signal.
  const [openSignals, setOpenSignals] = React.useState<Record<string, number>>({});
  const openMenu = (path: string, x: number, y: number, returnFocusTo: HTMLElement | null) => {
    const items: ContextMenuState['items'] = [];
    const notePath = normalizeSamplePath(path);
    const hasNote = noteFor(notes, dbName, collection, notePath, true) !== undefined;
    items.push({
      kind: 'item',
      label: hasNote ? 'Edit note' : 'Add note',
      onClick: () => setOpenSignals((s) => ({ ...s, [notePath]: (s[notePath] ?? 0) + 1 })),
    });
    const segmentations = state.entries?.find((e) => e.path === path)?.segmentations;
    if (onFilterField) {
      items.push({ kind: 'item', label: 'Filter by this field', onClick: () => onFilterField(path, segmentations) });
    }
    // An index on `_id` always exists.
    if (onCreateIndex && path !== '_id') {
      const refused = pathRefusal('index', path, onlyLiteral(segmentations) ? segmentations?.[0] : undefined);
      items.push({
        kind: 'item',
        label: 'Create index on this field',
        disabled: refused !== undefined,
        disabledTitle: refused,
        onClick: () => onCreateIndex(path),
      });
    }
    setMenu({ x, y, items, returnFocusTo });
  };
  const [sampling, setSampling] = React.useState(false);
  const values = useSchemaValues(tabId, state.ranAt);
  // Which rows are open: every row starts closed, and none of this is saved.
  const [openRows, setOpenRows] = React.useState<ReadonlySet<string>>(() => new Set());
  const toggleRow = (path: string) =>
    setOpenRows((prev) => {
      const next = new Set(prev);
      const key = `${tabId}\0${path}`;
      if (!next.delete(key)) next.add(key);
      return next;
    });
  // A tab persisted before the bound came down can carry 250/500/1000.
  const sampleSize = Math.min(state.sampleSize, SCHEMA_SAMPLE_MAX);

  const runSample = React.useCallback(async () => {
    if (!connectionId || !dbName || !collection) return;
    setSampling(true);
    const startedAt = performance.now();
    const sample = startSchemaSample(tabId, connectionId);
    try {
      const { docs } = await api.meta.sampleSchema({
        connectionId,
        dbName,
        collection,
        size: sampleSize,
      });
      // Leaving the view and coming back asks again; only the newest answer counts.
      if (!sample.isNewest()) return;
      const entries = summarizeSchema(docs);
      const ranAt = new Date().toISOString();
      sample.keep(ranAt, sampleValues(docs));
      onPatch({
        entries,
        sampledCount: docs.length,
        sampledOf: sampleSize,
        ranAt,
        durationMs: Math.round(performance.now() - startedAt),
        errorMessage: undefined,
      }, tabId);
    } catch (e) {
      if (!sample.isNewest()) return;
      const message = isIpcError(e) ? e.message : getErrorMessage(e, String(e));
      dropSchemaValues(tabId);
      onPatch({
        entries: [],
        sampledCount: 0,
        sampledOf: sampleSize,
        ranAt: new Date().toISOString(),
        durationMs: Math.round(performance.now() - startedAt),
        errorMessage: message,
      }, tabId);
    } finally {
      setSampling(false);
    }
  }, [tabId, connectionId, dbName, collection, sampleSize, onPatch]);

  // Auto-sample on first open. We intentionally do not re-sample on tab
  // switches: the user explicitly hits Resample to update, since each sample
  // hits Mongo and may be slow on large collections.
  const sampledOnce = React.useRef(false);
  React.useEffect(() => {
    if (sampledOnce.current) return;
    sampledOnce.current = true;
    if (state.entries) return;
    // Defer to a microtask so we don't trigger setState inside the effect's
    // synchronous body — `runSample` flips `sampling` immediately, which
    // would cascade a render before the parent has finished mounting.
    queueMicrotask(() => {
      void runSample();
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const entries = state.entries ?? [];
  // Before a sample, or after one that failed, no Note can be said to be missing from it.
  const sampledAtAll = !!state.ranAt && !state.errorMessage;
  const allFieldNotes = fieldNotes(notes, dbName, collection, true);
  const leftover = sampledAtAll
    ? notesNotSeen(allFieldNotes, entries.map((e) => e.path))
    : allFieldNotes;

  // `flex: 'none'` + `overflow: 'visible'`: this now sits stacked below
  // IndexesTab inside StructureView's own single scroller (W16 Tier 2, ADR
  // 0003) rather than filling a flex parent with its own internal scroll.
  // See the matching note in IndexesTab.tsx.
  return (
    <div
      role="region"
      aria-label="Schema"
      data-structure-section="Schema"
      tabIndex={-1}
      style={{ flex: 'none', display: 'flex', flexDirection: 'column', overflow: 'visible' }}
    >
      <div
        style={{
          padding: '8px 14px',
          borderBottom: `1px solid ${T.border}`,
          background: T.surface,
          fontSize: T.fsSm,
        }}
      >
        <div style={{ fontSize: T.fsXs, fontWeight: 600, color: T.textMuted, marginBottom: 2 }}>
          {COLLECTION_NOTE_LABEL}
        </div>
        {notesReady && (
          <NoteEditor
            connectionId={connectionId}
            family={family}
            target={{ dbName, collection }}
            note={noteFor(notes, dbName, collection, '', true)}
            subject={`${dbName}.${collection}`}
          />
        )}
        {notesError !== null && (
          <div role="alert" style={{ color: T.warn, fontSize: T.fsXs }}>
            {notesError}{' '}
            <Button variant="subtle" size="compact-xs" onClick={() => void reloadNotes()}>
              Try again
            </Button>
          </div>
        )}
        {!notesReady && notesError === null && (
          <div role="status" aria-label="Loading notes">
            <Loader size="xs" />
          </div>
        )}
      </div>
      {/* Header */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: themeVars.gapSm,
          padding: '8px 14px',
          borderBottom: `1px solid ${T.border}`,
          background: T.surface,
          flexShrink: 0,
          fontSize: T.fsSm,
        }}
      >
        <div style={{ fontWeight: 600, color: T.text }}>Schema</div>
        <div style={{ color: T.textMuted, flex: 1 }}>
          {state.ranAt ? (
            <>
              Sampled {state.sampledCount ?? 0}
              {state.sampledOf !== undefined && ` of ${state.sampledOf}`} documents
              {typeof state.durationMs === 'number' && (
                <span style={{ color: T.textMuted }}> · {state.durationMs}ms</span>
              )}
            </>
          ) : (
            <span style={{ color: T.textMuted }}>Not sampled yet.</span>
          )}
        </div>
        <label style={{ color: T.textMuted, display: 'inline-flex', gap: themeVars.gapXs, alignItems: 'center' }}>
          <span>Sample size</span>
          <select
            aria-label="Sample size"
            value={sampleSize}
            onChange={(e) => onPatch({ sampleSize: Number(e.target.value) })}
            disabled={sampling}
            style={{
              padding: '3px 6px',
              border: `1px solid ${T.border}`,
              borderRadius: T.rs,
              background: T.surfaceRaised,
              color: T.text,
              fontSize: T.fsSm,
            }}
          >
            {SAMPLE_SIZE_OPTIONS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={I.sync}
          disabled={sampling}
          onClick={() => void runSample()}
        >
          {sampling ? 'Sampling…' : state.ranAt ? 'Resample' : 'Sample'}
        </Button>
      </div>

      {state.errorMessage && (
        <div
          role="alert"
          style={{
            padding: '6px 14px',
            fontSize: T.fsSm,
            color: T.warn,
            background: T.surface,
            borderBottom: `1px solid ${T.border}`,
          }}
        >
          {state.errorMessage}
        </div>
      )}

      {/* Field list */}
      <div style={{ overflow: 'visible' }}>
        {entries.length === 0 ? (
          // A failed sample already says so in the banner above; "No fields
          // found" would claim the collection is empty when we never read it.
          (sampling || !state.errorMessage) && (
            <div
              style={{
                padding: '40px 14px',
                textAlign: 'center',
                color: T.textMuted,
                fontSize: T.fsSm,
              }}
            >
              {sampling
                ? 'Sampling…'
                : state.ranAt
                  ? 'No fields found in the sample.'
                  : 'Click Sample to sample documents.'}
            </div>
          )
        ) : (
          <table
            style={{
              width: '100%',
              borderCollapse: 'collapse',
              fontSize: T.fsSm,
            }}
          >
            <thead>
              <tr style={{ position: 'sticky', top: 0, background: T.surface, zIndex: 1 }}>
                <th scope="col" style={cellHead(T)}>Field</th>
                <th scope="col" style={{ ...cellHead(T), minWidth: 220 }}>Note</th>
                <th scope="col" style={cellHead(T)}>Types</th>
                <th scope="col" style={{ ...cellHead(T), width: 90, textAlign: 'right' }}>Distinct</th>
                <th scope="col" style={cellHead(T)}>Range</th>
                <th scope="col" style={{ ...cellHead(T), width: 150 }}>Frequency</th>
                {/* The row menu always holds Add or Edit note, so its keyboard trigger is always there. */}
                <th scope="col" aria-label="Actions" style={{ ...cellHead(T), width: 32 }} />
              </tr>
            </thead>
            <tbody>
              {entries.map((e) => (
                <SchemaRow
                  key={e.path}
                  entry={e}
                  open={openRows.has(`${tabId}\0${e.path}`)}
                  onToggle={opensValues(e, entries, values) ? toggleRow : undefined}
                  panel={
                    <SchemaValuesPanel
                      path={e.path}
                      values={values}
                      sampling={sampling}
                      onResample={() => void runSample()}
                      onFilterValue={onFilterValue}
                    />
                  }
                  onMenu={openMenu}
                  note={
                    notesReady ? (
                      <NoteEditor
                        connectionId={connectionId}
                        family={family}
                        target={{ dbName, collection, field: normalizeSamplePath(e.path) }}
                        note={noteFor(notes, dbName, collection, normalizeSamplePath(e.path), true)}
                        subject={e.path}
                        addLabel="Add note"
                        compact
                        openSignal={openSignals[normalizeSamplePath(e.path)] ?? 0}
                      />
                    ) : null
                  }
                />
              ))}
            </tbody>
          </table>
        )}
      </div>
      {notesReady && leftover.length > 0 && (
        <div style={{ borderTop: `1px solid ${T.border}`, padding: '8px 14px' }}>
          <div style={{ fontSize: T.fsXs, fontWeight: 600, color: T.textMuted, marginBottom: 4 }}>
            {sampledAtAll ? NOT_SEEN_HEADING : NOTES_HEADING}
          </div>
          <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: T.gapSm }}>
            {leftover.map((n) => (
              <li key={n.id} style={{ display: 'flex', gap: T.gapSm, alignItems: 'flex-start' }}>
                <code style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace', fontSize: T.fsSm, minWidth: 140 }}>
                  {n.field}
                </code>
                <div style={{ flex: 1 }}>
                  <NoteEditor
                    connectionId={connectionId}
                    family={family}
                    target={{ dbName, collection, field: n.field }}
                    note={n}
                    subject={n.field}
                    compact
                  />
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}
      {menu && <ContextMenu menu={menu} onClose={() => setMenu(null)} />}
    </div>
  );
}

/**
 * Whether a row has values of its own to open: an object, or a list of
 * objects, shows them on its fields' rows instead. A secret-named field opens
 * to say they are hidden.
 */
function opensValues(
  entry: SchemaSampleEntry,
  entries: readonly SchemaSampleEntry[],
  values: ReadonlyMap<string, unknown> | undefined,
): boolean {
  const types = Object.keys(entry.types);
  if (types.some((t) => t !== 'object' && t !== 'array')) return true;
  if (!types.includes('array')) return false;
  // A list can hold scalars beside the documents whose fields have rows of their own.
  return (
    isSecretFieldPath(entry.path) ||
    values?.has(entry.path) === true ||
    !entries.some((e) => e.path.startsWith(`${entry.path}.`))
  );
}

function SchemaRow({
  entry,
  open,
  onToggle,
  panel,
  onMenu,
  note,
}: {
  entry: SchemaSampleEntry;
  open: boolean;
  /** Absent: the row has no values to open. */
  onToggle?: (path: string) => void;
  /** Shown under the row while it is open. */
  panel: React.ReactNode;
  /** The row's Note editor. */
  note: React.ReactNode;
  onMenu: (path: string, x: number, y: number, returnFocusTo: HTMLElement | null) => void;
}) {
  const T = themeVars;
  const { depth, name } = fieldDisplay(entry.path);
  const percent = Math.round(entry.frequency * 100);
  const totalCount = Object.values(entry.types).reduce((a, b) => a + b, 0);
  const sortedTypes = Object.entries(entry.types).sort((a, b) => b[1] - a[1]);
  return (
    <>
    <tr
      style={{ borderBottom: `1px solid ${T.border}` }}
      onContextMenu={(e) => {
        // A right-click inside a Note's textarea (or any text field) keeps the native cut/copy/paste menu.
        const t = e.target;
        if (t instanceof HTMLElement && t.closest('input, textarea, [contenteditable=""], [contenteditable="true"]')) return;
        e.preventDefault();
        onMenu(entry.path, e.clientX, e.clientY, null);
      }}
    >
      <td style={{ ...cellBody(T), paddingLeft: 12 + depth * 16 }}>
        {onToggle ? (
          <button
            type="button"
            aria-expanded={open}
            aria-label={`Values of ${entry.path}`}
            onClick={() => onToggle(entry.path)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: T.gapXs,
              padding: 0,
              border: 'none',
              background: 'none',
              color: 'inherit',
              font: 'inherit',
              cursor: 'pointer',
            }}
          >
            <span aria-hidden style={{ width: 12, display: 'inline-flex' }}>
              {open ? I.chevD : I.chevR}
            </span>
            <code title={entry.path} style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace' }}>
              {name}
            </code>
          </button>
        ) : (
          <code
            title={entry.path}
            style={{ fontFamily: 'ui-monospace, SFMono-Regular, monospace', paddingLeft: `calc(12px + ${T.gapXs})` }}
          >
            {name}
          </code>
        )}
      </td>
      <td style={cellBody(T)}>{note}</td>
      <td style={cellBody(T)}>
        <div style={{ display: 'flex', gap: T.gapXs, flexWrap: 'wrap' }}>
          {sortedTypes.map(([type, count]) => (
            <span
              key={type}
              title={`${count} document${count === 1 ? '' : 's'}`}
              style={{
                padding: '1px 6px',
                fontSize: T.fsXs,
                fontWeight: 500,
                borderRadius: T.rx,
                background: typeBg(T, type),
                color: typeFg(T, type),
                border: `1px solid ${T.border}`,
              }}
            >
              {type}
              {totalCount > 0 && count < totalCount && (
                <span style={{ marginLeft: 4, color: T.textGhost, fontWeight: 400 }}>
                  {Math.round((count / totalCount) * 100)}%
                </span>
              )}
            </span>
          ))}
        </div>
      </td>
      <td style={{ ...cellBody(T), textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>
        {entry.distinct ?? '—'}
      </td>
      <td style={{ ...cellBody(T), fontVariantNumeric: 'tabular-nums' }}>
        {entry.numeric
          ? `${formatNumber(entry.numeric.min)} – ${formatNumber(entry.numeric.max)} · avg ${formatNumber(entry.numeric.avg)}`
          : '—'}
      </td>
      <td style={cellBody(T)}>
        <div style={{ display: 'flex', alignItems: 'center', gap: T.gapSm }}>
          <div style={{ width: 80, height: 6, borderRadius: 3, background: T.surfaceRaised, flex: 'none' }}>
            <div
              data-testid="frequency-bar"
              style={{ width: `${percent}%`, height: '100%', borderRadius: 3, background: T.accent }}
            />
          </div>
          <span style={{ color: T.textMuted, fontVariantNumeric: 'tabular-nums' }}>{percent}%</span>
        </div>
      </td>
      <td style={cellBody(T)}>
        <Tooltip label="Field actions">
          <ActionIcon
            variant="subtle"
            size="xs"
            aria-label={`Actions for ${entry.path}`}
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              onMenu(entry.path, r.left, r.bottom, e.currentTarget);
            }}
          >
            {I.more}
          </ActionIcon>
        </Tooltip>
      </td>
    </tr>
    {open && onToggle && (
      <tr>
        <td colSpan={7} style={{ ...cellBody(T), paddingLeft: 30 + depth * 16, borderBottom: `1px solid ${T.border}` }}>
          {panel}
        </td>
      </tr>
    )}
    </>
  );
}

function formatNumber(n: number): string {
  return n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function cellHead(T: typeof themeVars): React.CSSProperties {
  return {
    textAlign: 'left',
    padding: '6px 12px',
    fontSize: T.fsXs,
    fontWeight: 600,
    color: T.textMuted,
    borderBottom: `1px solid ${T.border}`,
  };
}

function cellBody(T: typeof themeVars): React.CSSProperties {
  return {
    padding: '6px 12px',
    color: T.text,
    verticalAlign: 'top',
  };
}

function typeBg(T: typeof themeVars, type: string): string {
  if (type === 'null' || type === 'undefined') return T.surfaceRaised;
  if (type === 'objectid' || type === 'date') return T.accentSoft;
  return T.surfaceRaised;
}

function typeFg(T: typeof themeVars, type: string): string {
  if (type === 'null' || type === 'undefined') return T.textGhost;
  if (type === 'objectid' || type === 'date') return T.accentInk;
  return T.text;
}

