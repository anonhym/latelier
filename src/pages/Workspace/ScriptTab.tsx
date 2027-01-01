import React, { memo, type ReactNode } from 'react';
import { RUN_LABEL } from './runLabel';
import type {
  ScriptTab as ScriptTabModel,
  ScriptTabState,
  ScriptRunResultWire,
  ResultViewMode,
  CollectionTabState,
} from '@shared/types';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { logFailure } from '../../utils/rendererLog';
import { invalidateSampleSchemaCache } from '../../features/fieldSuggestions/sources/sampleSchemaSource';
import { forgetUndoOn } from './undoStore';
import { invalidateSchemaEnumCache } from '../../features/fieldSuggestions/sources/schemaEnumSource';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';
import { Button, Group, Select, Text, TextInput, Tooltip } from '@mantine/core';
import { ScriptEditor } from '../../components/LazyScriptEditor';
import { PaneState } from '../../components/PaneState';
import { ejsonStringify } from '../../utils/ejson';
import { isRecord } from '../../utils/displayValue';
import { ownSet } from '../../utils/ownProperty';
import { ResultViewer } from './ResultViewer';
import { confirmDestructive } from '../../utils/confirm';
import { CONFIRM_DESTRUCTIVE_PREF_KEY, scanDestructive } from './scriptDestructiveScan';
import { useElementHeight } from '../../hooks/useElementHeight';
import { ScriptSaveControls, type SavedScriptActions } from './ScriptSaveControls';
import { useScriptSave } from './useScriptSave';
import { endScriptRun, scriptRunToken, startScriptRun, useScriptRunning } from './scriptRuns';
import { consumeTabRequest, subscribeTabRequests, tabRequested } from './tabRequest';
import { DEFAULT_SCRIPT_TIMEOUT_MS } from '../../state/savedScript';
import { useResizableSplit, MIN_RESULT_HEIGHT, MAX_RESULT_HEIGHT } from './useResizableSplit';
import { CollectionWorkspaceProvider } from './CollectionWorkspaceProvider';
import type {
  CollectionWorkspaceActions,
  CollectionWorkspaceMeta,
} from './context';

const MAX_TIME_OPTIONS: ReadonlyArray<{ label: string; value: number }> = [
  { label: '15 s', value: 15_000 },
  { label: '60 s', value: 60_000 },
  { label: '5 min', value: 5 * 60_000 },
  { label: 'No limit', value: 24 * 60 * 60_000 },
];

/** W12 §8.1: the output panel opens at 30% of the tab's height. */
const DEFAULT_RESULT_FRACTION = 0.3;
/** Used until the tab has been laid out (and in jsdom, which lays nothing out). */
const FALLBACK_RESULT_HEIGHT = 240;

interface ScriptTabProps {
  tab: ScriptTabModel;
  /** The connection's default database: what a blank DB field runs on, so
   *  completions follow the run. */
  defaultDb?: string;
  /** Names the Connection in the destructive-script confirmation. */
  connectionName?: string;
  /** Patches this tab, whichever is in front by then: a run or a save can land after a tab switch. */
  onPatch: (patch: Partial<ScriptTabState>) => void;
  savedScripts: SavedScriptActions;
}

function ScriptTabInner({ tab, defaultDb, connectionName, onPatch, savedScripts }: ScriptTabProps) {
  const T = themeVars;
  const running = useScriptRunning(tab.id);
  const [collections, setCollections] = React.useState<readonly string[]>([]);

  const state = tab.state;
  const scriptSave = useScriptSave(tab, onPatch);
  // Mirrors main's resolveDbName for a run with a blank field; keep the
  // `'test'` fallback in sync with MongoPool.resolveDbName.
  const effectiveDb = state.dbName?.trim() || defaultDb || 'test';
  const [rootRef, rootHeight] = useElementHeight<HTMLDivElement>();
  const defaultHeight =
    rootHeight === null
      ? FALLBACK_RESULT_HEIGHT
      : Math.min(MAX_RESULT_HEIGHT, Math.max(MIN_RESULT_HEIGHT, Math.round(rootHeight * DEFAULT_RESULT_FRACTION)));
  // A stored height wins over the default.
  const persistedHeight = state.resultPanelHeight ?? defaultHeight;
  const { resultPanelHeight, onResizeStart, onKeyDown: onResizeKeyDown } = useResizableSplit({
    persistedHeight,
    hasContent: true,
    collapsedHeight: persistedHeight,
    onCommit: (h) => onPatch({ resultPanelHeight: h }),
  });

  React.useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const rows = await api.meta.listCollections({
          connectionId: tab.connectionId,
          dbName: effectiveDb,
        });
        if (!cancelled) setCollections(rows.map((r) => r.name));
      } catch (err) {
        // Completion falls back to no collection names; the script still runs.
        console.warn('[script] could not list collections for completion', err);
        if (!cancelled) setCollections([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab.connectionId, effectiveDb]);

  const execute = React.useCallback(async () => {
    // Null when the editor's Cmd+Enter keymap and the tab-level handler both
    // fire on the same keypress: the second finds the first's run.
    const token = startScriptRun(tab.id);
    if (token === null) return;
    try {
      const result: ScriptRunResultWire = await api.script.run({
        connectionId: tab.connectionId,
        dbName: state.dbName || undefined,
        source: state.source,
        cancelToken: token,
        maxTimeMs: state.maxTimeMs,
      });
      onPatch({ lastResult: result, lastError: undefined });
    } catch (err) {
      const e = isIpcError(err)
        ? { code: err.code, message: err.message }
        : { code: 'INTERNAL', message: String(err) };
      onPatch({ lastError: e, lastResult: undefined });
    } finally {
      // A script can write to any collection of its Connection and the
      // renderer can't tell which, so drop the whole Connection's
      // field-suggestion samples — also when the run threw, since it may have
      // written before that.
      invalidateSampleSchemaCache(tab.connectionId);
      invalidateSchemaEnumCache(tab.connectionId);
      // For the same reason, no collection's older undo there is its last change any more.
      forgetUndoOn(tab.connectionId);
      endScriptRun(tab.id);
    }
  }, [tab.id, tab.connectionId, state.source, state.dbName, state.maxTimeMs, onPatch]);

  // The scan is a courtesy (W12 §8.4): it only reads the source as text. It runs
  // on every Run path — button, ⌘↵ in the editor, ⌘↵ anywhere in the tab and
  // "Run again" — because they all come through here.
  const confirmingRef = React.useRef(false);
  const runScript = React.useCallback(async () => {
    if (scriptRunToken(tab.id) !== null || confirmingRef.current) return;
    confirmingRef.current = true;
    try {
      let enabled: boolean | null = null;
      try {
        enabled = await api.prefs.get<boolean>(CONFIRM_DESTRUCTIVE_PREF_KEY);
      } catch (err) {
        // An unreadable setting must not switch the guard off.
        logFailure('read confirm-destructive setting', err);
      }
      const hits = enabled === false ? [] : scanDestructive(state.source);
      if (hits.length > 0) {
        const ok = await confirmDestructive({
          title: 'Run this script?',
          body: (
            <>
              <Text size="sm">
                This script calls {hits.join(', ')} on {connectionName ?? 'this Connection'}.
              </Text>
              <Text size="xs" c="dimmed" mt="xs">
                This is a check of the script's text, not a guarantee: a call built at run time is not seen.
              </Text>
            </>
          ),
          confirmLabel: 'Run anyway',
          focusCancel: true,
        });
        if (!ok) return;
      }
    } finally {
      confirmingRef.current = false;
    }
    await execute();
  }, [tab.id, state.source, connectionName, execute]);

  // The palette's Run (W20 §6) is this tab's own Run, confirmation included.
  const runRequested = React.useSyncExternalStore(subscribeTabRequests, () => tabRequested('runScript', tab.id));
  React.useEffect(() => {
    if (!runRequested || !tabRequested('runScript', tab.id)) return;
    consumeTabRequest('runScript', tab.id);
    void runScript();
  }, [runRequested, tab.id, runScript]);

  const cancelScript = React.useCallback(() => {
    const token = scriptRunToken(tab.id);
    if (token === null) return;
    void api.script.cancel({ token }).catch((err) => {
      logFailure('script cancel', err);
      notify.error(getErrorMessage(err, 'The script could not be cancelled.'), {
        title: 'Cancel failed',
      });
    });
  }, [tab.id]);

  const onSourceChange = React.useCallback(
    (next: string) => {
      onPatch({ source: next });
    },
    [onPatch],
  );

  const onTitleChange = React.useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onPatch({ title: e.target.value });
    },
    [onPatch],
  );

  const onDbNameChange = React.useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onPatch({ dbName: e.target.value });
    },
    [onPatch],
  );

  const onMaxTimeChange = React.useCallback(
    (value: string | null) => {
      if (value === null) return;
      onPatch({ maxTimeMs: Number(value) });
    },
    [onPatch],
  );

  // Runs regardless of editor focus; `startScriptRun` stops a double-fire with the editor's own keymap.
  const onTabKeyDown = (e: React.KeyboardEvent) => {
    // React bubbles a portal's keys here too: the save dialog and the Saved
    // scripts list are the tab's children, and ⌘↵ there must not run the script.
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (!(e.metaKey || e.ctrlKey)) return;
    if (e.key === 'Enter') {
      e.preventDefault();
      void runScript();
    } else if (e.key.toLowerCase() === 's' && !e.shiftKey && !e.altKey) {
      e.preventDefault();
      scriptSave.save();
    }
  };

  return (
    // S6848 accepted, not fixed. `onKeyDown` with no `onClick`, `role` or
    // `tabIndex`: the Run and Save shortcuts are caught as they bubble from
    // the title input or the editor, both of which are natively focusable, so
    // this div is never a focus target and cannot be mistaken for a control.
    // The rule's stated harm — that a keyboard user cannot reach the handler —
    // is inverted here: focus is already inside by design. Both offered fixes
    // make it worse: `role="button"` on a container holding inputs is invalid
    // nested-interactive ARIA, and a bare `tabIndex={0}` adds a tab stop that
    // does nothing.
    <div
      ref={rootRef}
      onKeyDown={onTabKeyDown}
      style={{
        display: 'flex',
        flexDirection: 'column',
        height: '100%',
        background: T.surface,
      }}
    >
      {/* Toolbar */}
      {/* Wraps at the window's minimum width, where one row would squeeze Run and Timeout out of reading. */}
      <Group
        gap={themeVars.gapSm}
        style={{
          padding: '6px 12px',
          borderBottom: `1px solid ${T.border}`,
          background: T.surface,
          flexShrink: 0,
        }}
      >
        <TextInput
          value={state.title}
          onChange={onTitleChange}
          placeholder="Script"
          variant="unstyled"
          size="xs"
          style={{ flex: '0 1 200px' }}
          styles={{ input: { fontWeight: 500, fontSize: T.fsMd } }}
        />
        <span style={{ fontSize: T.fsXs, color: T.textMuted }}>Database</span>
        <TextInput
          value={state.dbName ?? ''}
          onChange={onDbNameChange}
          placeholder="(use default)"
          size="xs"
          style={{ width: 140 }}
        />
        <span style={{ fontSize: T.fsXs, color: T.textMuted }}>Timeout</span>
        <Select
          value={String(state.maxTimeMs ?? DEFAULT_SCRIPT_TIMEOUT_MS)}
          onChange={onMaxTimeChange}
          data={MAX_TIME_OPTIONS.map((o) => ({ label: o.label, value: String(o.value) }))}
          size="xs"
          allowDeselect={false}
          withCheckIcon={false}
          style={{ width: 120 }}
        />
        <Group gap={themeVars.gapSm} wrap="nowrap" ml="auto">
          <ScriptSaveControls tabId={tab.id} connectionId={tab.connectionId} save={scriptSave} actions={savedScripts} />
          {running ? (
            <Button variant="outline" color="red" size="compact-xs" onClick={cancelScript}>
              Cancel
            </Button>
          ) : (
            <Tooltip label={RUN_LABEL} withArrow>
              <Button
                variant="filled"
                size="compact-xs"
                onClick={runScript}
                data-testid="script-run-btn"
                leftSection={I.play}
              >
                Run
              </Button>
            </Tooltip>
          )}
        </Group>
      </Group>

      {/* Editor */}
      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        <ScriptEditor
          value={state.source}
          onChange={onSourceChange}
          onRun={runScript}
          readOnly={running}
          testId="script-editor"
          ariaLabel="Script editor"
          collections={collections}
          connectionId={tab.connectionId}
          dbName={effectiveDb}
          scriptHelp
        />
      </div>

      {/* Resize handle. */}
      <div
        onMouseDown={onResizeStart}
        onKeyDown={onResizeKeyDown}
        tabIndex={0}
        className="resize-separator"
        style={{
          height: 4,
          cursor: 'ns-resize',
          background: T.border,
          flexShrink: 0,
        }}
        aria-label="Resize result panel"
        aria-valuenow={resultPanelHeight}
        aria-valuemin={MIN_RESULT_HEIGHT}
        aria-valuemax={MAX_RESULT_HEIGHT}
        role="separator"
      />

      {/* Result panel */}
      <div
        style={{
          height: resultPanelHeight,
          overflow: 'auto',
          borderTop: `1px solid ${T.border}`,
          background: T.surface,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <ScriptResultPanel
          tabId={tab.id}
          running={running}
          lastResult={state.lastResult}
          lastError={state.lastError}
          resultView={state.resultView ?? 'JSON'}
          resultColumns={state.resultColumns}
          resultExpandedRows={state.resultExpandedRows}
          onPatch={onPatch}
          onRun={() => void runScript()}
        />
      </div>
    </div>
  );
}

interface ScriptResultPanelProps {
  tabId: string;
  running: boolean;
  lastResult?: ScriptRunResultWire;
  lastError?: { code: string; message: string };
  resultView: ResultViewMode;
  resultColumns?: Record<string, { width: number }>;
  resultExpandedRows?: Record<string, boolean>;
  onPatch: (patch: Partial<ScriptTabState>) => void;
  onRun: () => void;
}

function ScriptResultPanel({
  tabId,
  onRun,
  running,
  lastResult,
  lastError,
  resultView,
  resultColumns,
  resultExpandedRows,
  onPatch,
}: ScriptResultPanelProps) {
  const T = themeVars;
  // `"null"` (string) means an explicit null result, still worth rendering;
  // hooks must run unconditionally, so this stays above the early returns.
  const valueJson = lastResult?.valueJson ?? null;
  const value = React.useMemo(
    () => (valueJson !== null ? safeJsonParse(valueJson) : null),
    [valueJson],
  );

  if (running) {
    return (
      <div
        style={{
          padding: 10,
          fontSize: T.fsSm,
          color: T.textMuted,
          fontStyle: 'italic',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        }}
      >
        Running…
      </div>
    );
  }

  const runAgain = (
    <Button variant="default" size="xs" onClick={onRun}>
      Run again
    </Button>
  );

  if (lastError) {
    return (
      <PaneState
        tone="error"
        title="The script failed"
        detail={`${lastError.code}: ${lastError.message}`}
        actions={runAgain}
      />
    );
  }

  // Before a first run the panel only says how to start one.
  if (!lastResult) {
    return (
      <div
        style={{
          padding: '6px 12px',
          fontSize: T.fsXs,
          color: T.textMuted,
          display: 'flex',
          alignItems: 'center',
          height: '100%',
        }}
      >
        Output appears here · {formatShortcut('⌘↵', isMacRenderer())} to run
      </div>
    );
  }

  const printed = lastResult.printBuffer;

  if (lastResult.valueJson === null && printed.length === 0) {
    return (
      <PaneState
        title="The script returned nothing"
        detail={`It ran in ${lastResult.durationMs} ms, printed nothing, and its last line has no value.`}
        actions={runAgain}
      />
    );
  }

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        gap: T.gapSm,
        height: '100%',
        minHeight: 0,
      }}
    >
      <div
        style={{
          color: T.textMuted,
          fontSize: T.fsXs,
          padding: '6px 10px 0',
          fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
          flexShrink: 0,
        }}
      >
        {lastResult.durationMs} ms
      </div>

      {/* Guard on the wire field, not the parsed `value`, so an explicit
          `null` result (`valueJson === "null"`) still renders. */}
      {lastResult.valueJson !== null && (
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
          <ResultValueView
            tabId={tabId}
            value={value}
            resultView={resultView}
            resultColumns={resultColumns}
            resultExpandedRows={resultExpandedRows}
            onPatch={onPatch}
          />
        </div>
      )}

      {printed.length > 0 && (
        <details open style={{ padding: '0 10px 10px', flexShrink: 0 }}>
          <summary
            style={{
              color: T.textMuted,
              cursor: 'pointer',
              fontSize: T.fsXs,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          >
            print output ({printed.length} chars)
          </summary>
          <pre
            style={{
              margin: '4px 0 0',
              whiteSpace: 'pre-wrap',
              wordBreak: 'break-word',
              color: T.textMuted,
              fontSize: T.fsSm,
              fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            }}
          >
            {printed}
          </pre>
        </details>
      )}
    </div>
  );
}

interface ResultValueViewProps {
  tabId: string;
  value: unknown;
  resultView: ResultViewMode;
  resultColumns?: Record<string, { width: number }>;
  resultExpandedRows?: Record<string, boolean>;
  onPatch: (patch: Partial<ScriptTabState>) => void;
}

/**
 * Renders the script's last-expression value. Branches by shape:
 *   - Array → reuse the existing result views (Tree/JSON/Table) with a toggle.
 *   - Single record → reuse JsonView with a one-element array; no toggle.
 *   - Anything else (scalar, null, undefined) → small inline pre.
 */
function ResultValueView({
  tabId,
  value,
  resultView,
  resultColumns,
  resultExpandedRows,
  onPatch,
}: ResultValueViewProps) {
  const T = themeVars;
  // Stabilize the one-doc-fallback array reference across renders (as long
  // as `value` itself is unchanged) — `ResultViewer`'s selection context now
  // resets whenever its `documents` reference changes (T0.4), so a fresh
  // `[value]` literal on every render would reset-loop instead of only
  // resetting when the script result actually changes.
  const singleDocArray = React.useMemo(() => [value], [value]);

  if (Array.isArray(value)) {
    return (
      <ArrayResultView
        tabId={tabId}
        documents={value}
        resultView={resultView}
        resultColumns={resultColumns}
        resultExpandedRows={resultExpandedRows}
        onPatch={onPatch}
      />
    );
  }

  if (isRecord(value)) {
    // One-doc fallback: render as a single-element JsonView card so users
    // get the same EJSON-aware highlighting they see for collection docs.
    return (
      <div style={{ flex: 1, minHeight: 0 }}>
        <ScriptResultProvider tabId={tabId} documents={singleDocArray} view="JSON">
          <ResultViewer>
            <ResultViewer.Json />
          </ResultViewer>
        </ScriptResultProvider>
      </div>
    );
  }

  // Scalars, null, undefined, etc.
  return (
    <pre
      style={{
        margin: 0,
        padding: '0 10px',
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-word',
        fontSize: T.fsSm,
        fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
        color: T.text,
      }}
    >
      {prettyPrint(value)}
    </pre>
  );
}

interface ArrayResultViewProps {
  tabId: string;
  documents: unknown[];
  resultView: ResultViewMode;
  resultColumns?: Record<string, { width: number }>;
  resultExpandedRows?: Record<string, boolean>;
  onPatch: (patch: Partial<ScriptTabState>) => void;
}

function ArrayResultView({
  tabId,
  documents,
  resultView,
  resultColumns,
  resultExpandedRows,
  onPatch,
}: ArrayResultViewProps) {
  const T = themeVars;
  // O(N) scan; memoized so unrelated parent re-renders don't re-walk a
  // large result array on every keystroke.
  const allRecords = React.useMemo(
    () => documents.length > 0 && documents.every(isRecord),
    [documents],
  );
  // Tree and Table only make sense for record arrays; coerce to JSON if
  // the user persisted a different mode but the new result is non-records.
  const effectiveView: ResultViewMode = allRecords ? resultView : 'JSON';

  const setView = React.useCallback(
    (v: ResultViewMode) => onPatch({ resultView: v }),
    [onPatch],
  );

  const onColumnResize = React.useCallback(
    (field: string, width: number) => {
      const next = { ...(resultColumns ?? {}) };
      // Field names come straight from script output records, so `field`
      // can legally be `__proto__`. Plain `next[field] = { width }` would
      // go through `Object.prototype`'s `__proto__` setter — and since the
      // assigned value here is itself an object, the setter doesn't just
      // no-op, it re-parents `next` onto `{ width }`. `ownSet` always
      // creates a real own key instead.
      ownSet(next, field, { width });
      onPatch({ resultColumns: next });
    },
    [resultColumns, onPatch],
  );

  const onRowExpand = React.useCallback(
    (docId: string, expanded: boolean) => {
      const next = { ...(resultExpandedRows ?? {}) };
      if (expanded) ownSet(next, docId, true);
      else delete next[docId];
      onPatch({ resultExpandedRows: next });
    },
    [resultExpandedRows, onPatch],
  );

  const views: ResultViewMode[] = ['Tree', 'JSON', 'Table'];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0 }}>
      {/* View toggle */}
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: themeVars.gapXs,
          padding: '0 10px 4px',
          flexShrink: 0,
        }}
      >
        {views.map((v) => {
          const enabled = allRecords || v === 'JSON';
          const active = effectiveView === v;
          return (
            <Tooltip
              key={v}
              label={enabled ? v : `${v} requires an array of documents`}
              withArrow
              disabled={enabled}
            >
              <Button
                variant={active ? 'light' : 'subtle'}
                color={active ? 'violet' : 'gray'}
                size="compact-xs"
                onClick={() => enabled && setView(v)}
                disabled={!enabled}
                styles={{ root: { fontSize: T.fsXs, fontWeight: active ? 600 : 400 } }}
              >
                {v}
              </Button>
            </Tooltip>
          );
        })}
        <span style={{ marginLeft: 8, fontSize: T.fsXs, color: T.textMuted }}>
          {documents.length} {documents.length === 1 ? 'doc' : 'docs'}
        </span>
      </div>

      <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
        {/* reuse demonstration. ScriptTab composes the same
            <ResultViewer> slots the Workspace uses, against a read-only
            synthetic provider. No bespoke TreeView/JsonView/TableView
            wrapping needed. */}
        <ScriptResultProvider
          tabId={tabId}
          documents={documents}
          view={effectiveView}
          columns={resultColumns}
          expandedRows={resultExpandedRows}
        >
          <ResultViewer>
            {effectiveView === 'Tree' && (
              <ResultViewer.Tree onRowExpand={onRowExpand} />
            )}
            {effectiveView === 'JSON' && <ResultViewer.Json />}
            {effectiveView === 'Table' && (
              <ResultViewer.Table onColumnResize={onColumnResize} onRowExpand={onRowExpand} />
            )}
          </ResultViewer>
        </ScriptResultProvider>
      </div>
    </div>
  );
}

function noop() {}

// Actions are stable (frozen) — they're constants, not closures. Building
// once at module scope keeps the provider value identity stable across
// every ScriptTab render so memoised view subtrees don't re-render on
// editor keystrokes.
const SCRIPT_RESULT_ACTIONS: CollectionWorkspaceActions = Object.freeze({
  patch: noop,
  patchWith: noop,
  run: noop,
  cancel: noop,
  openEdit: noop,
  openDelete: noop,
  openDeleteAll: noop,
  openUpdateAll: noop,
  openInsert: noop,
  openSave: noop,
}) as CollectionWorkspaceActions;

const scriptResultMeta = (tabId: string): CollectionWorkspaceMeta => ({
  connectionId: '',
  dbName: '',
  collection: '',
  tabId,
  isLoading: false,
  isReadOnly: true,
});

/**
 * Wraps script result views in a read-only CollectionWorkspaceProvider so
 * TreeView / JsonView / TableView see a valid context. ScriptTab doesn't
 * support edit/delete/insert/save — the actions are no-ops, `isReadOnly` is
 * set so future leaves can short-circuit destructive UI.
 */
function ScriptResultProvider({
  documents,
  view,
  columns,
  expandedRows,
  tabId,
  children,
}: {
  tabId: string;
  documents: unknown[];
  view: ResultViewMode;
  columns?: Record<string, { width: number }>;
  expandedRows?: Record<string, boolean>;
  children: ReactNode;
}) {
  const state = React.useMemo<CollectionTabState>(
    () => ({
      view,
      builder: { projection: [], sort: '', limit: '' },
      queryRaw: '{}',
      page: 0,
      pageSize: documents.length,
      activeBuilderTab: 'Builder',
      columns,
      expandedRows,
      lastRun: {
        documents,
        durationMs: 0,
        ranAt: new Date(0).toISOString(),
      },
    }),
    [view, columns, expandedRows, documents],
  );
  const meta = React.useMemo(() => scriptResultMeta(tabId), [tabId]);
  return (
    <CollectionWorkspaceProvider
      state={state}
      actions={SCRIPT_RESULT_ACTIONS}
      meta={meta}
    >
      {children}
    </CollectionWorkspaceProvider>
  );
}

// Memoized so unrelated Workspace re-renders don't re-render the editor
// or its result panel. Tab state and onPatch are both stable from the
// Workspace side.
export const ScriptTab = memo(ScriptTabInner);

function safeJsonParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return s;
  }
}

function prettyPrint(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value !== 'object') return String(value);
  try {
    return ejsonStringify(value, 2);
  } catch {
    return JSON.stringify(value, null, 2);
  }
}
