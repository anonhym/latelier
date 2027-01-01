import React from 'react';
import { ActionIcon } from '@mantine/core';
import {
  List,
  useDynamicRowHeight,
  useListRef,
  type RowComponentProps,
} from 'react-window';
import { useRovingFocus } from '../../../hooks/useRovingFocus';
import { ContextMenu } from '../../../components/ContextMenu';
import { anchorForRow, anchorFromRect, isContextMenuKey, isDeleteKey, isEditKey } from '../../../utils/contextMenuKey';
import { I } from '../../../icons';
import { isRecord, shownText, toDisplayValue, valueToClipboardText } from '../../../utils/displayValue';
import type { ReferenceRule } from '@shared/types';
import { ownGet } from '../../../utils/ownProperty';
import { useCollectionWorkspace, useCollectionWorkspaceScope } from '../context';
import { parseFilter } from '../filterTree';
import { useResultSelection } from '../resultSelection';
import { DocFieldTree, DOC_FIELD_TREE_GRID_TEMPLATE, type FieldMenuOpenPayload } from './DocFieldTree';
import { getDocId, getFullDocId } from './docId';
import { deriveColumns, orderFields } from './tableColumns';
import { hiddenFieldNames, projectionHider, redactHidden, type FieldHider } from '../projection';
import { RowTooltip } from '../../../components/RowTooltip';
import { SelectToggle } from './SelectToggle';
import { DocIdLabel } from './DocIdLabel';
import { copyDocument, copyShortcutOf } from './copyShortcut';
import { useCopyFormat } from './useCopyFormat';
import { useDocMenu } from './useDocMenu';
import { useScrollMemory } from './useScrollMemory';
import { docMenuItems, fieldMenuItems } from './menuItems';
import { allExpandablePaths } from './docFieldFlatten';
import { enterFields } from './enterFields';
import { useAddToFilter } from './useAddToFilter';
import { useCopiedFlash } from './useCopiedFlash';
import { useResultCopyOrigin } from './useResultCopyOrigin';
import { useDeepPaths } from './useDeepPaths';
import { summaryPairs } from '../../../features/rowSummary/rowSummaryDraft';
import { useRowSummary } from '../../../features/rowSummary/useRowSummary';
import { useTimeZone } from '../../../state/timeZone';

interface TreeViewProps {
  documents: unknown[];
  /** Per-row expand state, keyed by docId. Defaults to an empty (fully collapsed) object. */
  expandedRows?: Record<string, boolean>;
  onSelect: (doc: unknown) => void;
  onRowExpand: (docId: string, expanded: boolean) => void;
  /** Map from dotted source-field path to the matching reference rule. */
  refsByField?: Map<string, ReferenceRule>;
  onRefHover?: (rule: ReferenceRule, value: unknown, rect: DOMRect) => void;
  onRefHoverLeave?: () => void;
  onRefOpen?: (rule: ReferenceRule, field: string, value: unknown) => void;
}

function getPreviewFields(
  doc: unknown,
  override?: string[] | null,
): Array<[string, unknown]> {
  if (!isRecord(doc)) return [];
  if (override != null) return summaryPairs(doc, override);
  const allKeys = Object.keys(doc).filter((k) => k !== '_id');
  return allKeys.slice(0, 4).map((k) => [k, doc[k]]);
}

/** Rendered height of the FIELD|VALUE|TYPE header; drives the sticky overlay's slide-off. */
const STICKY_HEADER_HEIGHT = 22;

const PREVIEW_VALUE_MAX_CHARS = 25;
const PREVIEW_KEY_WIDTH = 64;
const PREVIEW_PAIR_WIDTH = 190;

function truncatePreviewValue(s: string): string {
  return s.length > PREVIEW_VALUE_MAX_CHARS
    ? s.slice(0, PREVIEW_VALUE_MAX_CHARS) + '…'
    : s;
}

interface CollapsedRowPreviewProps {
  doc: unknown;
  previewFields?: string[] | null;
}

const CollapsedRowPreview = React.memo(function CollapsedRowPreview({
  doc,
  previewFields,
}: CollapsedRowPreviewProps) {
  const timeZone = useTimeZone();
  const preview = React.useMemo(
    () => getPreviewFields(doc, previewFields),
    [doc, previewFields],
  );
  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        alignItems: 'center',
        // Beside the id (W06 §2: `[shortId] [key value …]`); `flex: 1` keeps the
        // row actions pinned right.
        justifyContent: 'flex-start',
        gap: 'var(--atelier-gap-sm)',
        overflow: 'hidden',
        flexWrap: 'nowrap',
        minWidth: 0,
      }}
    >
      {preview.map(([field, val]) => {
        const dv = toDisplayValue(val);
        const rendered =
          dv.type === 'string'
            ? `"${truncatePreviewValue(dv.display)}"`
            : dv.type === 'date'
              ? // Never cut: the zone is at the end.
                shownText(dv, timeZone)
              : truncatePreviewValue(dv.display);
        return (
          <span
            key={field}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 'var(--atelier-gap-xs)',
              fontSize: 'var(--atelier-fs-xs)',
              color: 'var(--atelier-text-muted)',
              minWidth: 0,
              overflow: 'hidden',
              // A fixed pair width, with the key in a fixed column of its own, so the
              // same field sits at the same x on every row (W06 §8.12).
              flex: `0 0 ${PREVIEW_PAIR_WIDTH}px`,
            }}
          >
            <span
              data-testid="tree-preview-key"
              style={{
                color: 'var(--atelier-text-ghost)',
                flex: `0 0 ${PREVIEW_KEY_WIDTH}px`,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
              title={field}
            >
              {field}
            </span>
            <span
              style={{
                color: 'var(--atelier-text)',
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {rendered}
            </span>
          </span>
        );
      })}
    </div>
  );
});

interface DocRowProps {
  documents: unknown[];
  expandedRows: Record<string, boolean>;
  /** Selected row indices (T0.4 — index-based, shared across Table/Tree/JSON). */
  indices: Set<number>;
  /**
   * #60 — the row `useRovingFocus`'s `highlightIndex` currently names, or
   * `-1` when the tree doesn't have focus. Compared against a row's own
   * `index` to decide whether it paints the active-row outline — a
   * different channel from `indices` (selection), so a row can be active,
   * selected, both, or neither, and each combination reads distinctly.
   */
  activeIndex: number;
  /**
   * The row whose action buttons stay in the Tab order: the roving index
   * itself, which unlike `activeIndex` above keeps naming a row while the
   * tree lacks focus. Tabbing from the tree then reaches only this row's
   * actions, so a 50-row page is one tab stop plus one row, not 250.
   */
  tabStopIndex: number;
  deepPaths: Set<string>;
  copiedPath: string | null;
  previewFields?: string[] | null;
  // Which top-level keys the projection keeps off the wire; the expanded tree
  // leaves them out of each document, while every action still gets the original.
  hide: FieldHider | null;
  refsByField?: Map<string, ReferenceRule>;
  onRowExpand: (docId: string, expanded: boolean) => void;
  onEditDoc: (doc: unknown) => void;
  // Opens the document's menu anchored to the "More actions" button.
  onOpenRowMenu: (
    doc: unknown,
    anchor: { x: number; y: number },
    focus?: { returnFocusTo?: HTMLElement | null },
  ) => void;
  onSelect: (doc: unknown) => void;
  onToggleSelect: (index: number) => void;
  toggleDeepPath: (path: string) => void;
  setDeepPaths: (paths: string[], expanded: boolean) => void;
  handleCopy: (path: string, value: unknown, fieldPath?: string) => void;
  handleOpenMenu: (payload: FieldMenuOpenPayload) => void;
  onRefHover?: (rule: ReferenceRule, value: unknown, rect: DOMRect) => void;
  onRefHoverLeave?: () => void;
  onRefOpen?: (rule: ReferenceRule, field: string, value: unknown) => void;
  // #20 — stable per-row DOM id so the tree's `aria-activedescendant` (set
  // by `useRovingFocus` in the component below) always names a real element.
  rowId: (index: number) => string;
  // #20 — found in review: a click needs to make the clicked row the roving
  // index too, or the next Arrow key jumps from wherever the highlight was
  // sitting rather than from the row just clicked.
  setActiveIndex: (index: number) => void;
}

function DocRowImpl({
  index,
  style,
  documents,
  expandedRows,
  indices,
  activeIndex,
  tabStopIndex,
  deepPaths,
  copiedPath,
  previewFields,
  hide,
  refsByField,
  onRowExpand,
  onEditDoc,
  onOpenRowMenu,
  onSelect,
  onToggleSelect,
  toggleDeepPath,
  setDeepPaths,
  handleCopy,
  handleOpenMenu,
  onRefHover,
  onRefHoverLeave,
  onRefOpen,
  rowId,
  setActiveIndex,
}: RowComponentProps<DocRowProps>) {
  const { meta, actions: { openEdit } } = useCollectionWorkspaceScope();
  const isView = !!meta.isView;
  const timeZone = useTimeZone();
  const doc = documents[index];
  const docId = getFullDocId(doc);
  const shortId = getDocId(doc, timeZone);
  const isExpanded = !!ownGet(expandedRows, docId);
  // Stable identity per (doc, hidden set), so the field tree keeps its memo.
  const shownDoc = React.useMemo(() => redactHidden(doc, hide) as Record<string, unknown>, [doc, hide]);
  const isSelected = indices.has(index);
  const isActive = index === activeIndex;
  // Same rule as the Table view's actions: shown on hover, on the active row or
  // with focus inside. Hidden by opacity alone, so their space stays reserved and
  // Tab still reaches them; a mouse over one has already hovered the row.
  const [rowHovered, setRowHovered] = React.useState(false);
  const [actionsFocused, setActionsFocused] = React.useState(false);
  const actionsVisible = rowHovered || isActive || actionsFocused;
  const buttonTabIndex = index === tabStopIndex ? undefined : -1;

  const handleRowClick = (e: React.MouseEvent) => {
    setActiveIndex(index);
    if (e.metaKey || e.ctrlKey) {
      onToggleSelect(index);
      onSelect(doc);
    } else {
      toggleDoc(e.altKey);
    }
  };
  // `⌥` flips the document and every nested field below it together.
  const toggleDoc = (subtree: boolean) => {
    if (subtree && isRecord(doc)) setDeepPaths(allExpandablePaths(doc, docId), !isExpanded);
    onRowExpand(docId, !isExpanded);
  };

  return (
    <div
      // Test hook for the T0.4 cross-view selection repaint (asserted in
      // selection-shared.spec.tsx) — cheaper and less brittle than
      // asserting on the inline background/borderLeft style strings.
      data-selected={isSelected}
      style={{
        ...style,
        borderBottom: '1px solid var(--atelier-border)',
        background: isSelected ? 'var(--atelier-accent-soft)' : 'transparent',
        borderLeft: isSelected
          ? '3px solid var(--atelier-accent)'
          : '3px solid transparent',
      }}
    >
      {/* Collapsed row. No `tabIndex` at all — #20 originally left
          `tabIndex={-1}` here, but review found that any declared
          `tabIndex` (negative included) is enough to make an element
          click-focusable per the HTML focusing-steps algorithm, even though
          it's excluded from *sequential* (Tab) focus. A click was leaving
          real DOM focus on the row, so the next Arrow/Home/End reached the
          tree's own `onKeyDown` with `e.target` = this row rather than the
          tree, and its own-target guard swallowed it. Removing `tabIndex`
          lets a click's focusing steps walk up to the nearest focusable
          ancestor — the tree itself — instead, which is what makes this
          row's own former Enter/Space handler dead code (a keydown can only
          ever target an element that can hold real focus): deleted, along
          with the guard it needed, in favour of the tree-level handling in
          `TreeView` below, which now also gets a plain click's
          `setActiveIndex(index)` so the next Arrow continues from the row
          just clicked. */}
      <div
        onClick={handleRowClick}
        onContextMenu={(e) => {
          e.preventDefault();
          onOpenRowMenu(
            doc,
            { x: e.clientX, y: e.clientY },
            { returnFocusTo: e.currentTarget.closest<HTMLElement>('[role="tree"]') },
          );
        }}
        onMouseEnter={() => setRowHovered(true)}
        onMouseLeave={() => setRowHovered(false)}
        id={rowId(index)}
        role="treeitem"
        aria-expanded={isExpanded}
        title="Click to expand · ⌘/Ctrl+click to select"
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: 'var(--atelier-gap-sm)',
          padding: '4px 12px',
          cursor: 'pointer',
          fontSize: 'var(--atelier-fs-sm)',
          minHeight: 32,
          userSelect: 'none',
          // #60 — sighted-visible counterpart to `aria-activedescendant`.
          // Inset outline, a different channel from the selected
          // background/left-border above it, so active-and-selected still
          // reads as both.
          outline: isActive ? '2px solid var(--atelier-accent)' : undefined,
          outlineOffset: isActive ? '-2px' : undefined,
        }}
      >
        <SelectToggle
          selected={isSelected}
          docLabel={getDocId(doc, timeZone)}
          tabIndex={buttonTabIndex}
          onToggle={() => {
            onToggleSelect(index);
            setActiveIndex(index);
          }}
        />
        {/* Space on the focused row toggles it too (the tree's own key handler). */}
        <ActionIcon
          variant="subtle"
          color="gray"
          size={24}
          tabIndex={buttonTabIndex}
          c="var(--atelier-text-ghost)"
          onClick={(e) => {
            e.stopPropagation();
            toggleDoc(e.altKey);
          }}
          aria-label={isExpanded ? 'Collapse document' : 'Expand document'}
          title={`${isExpanded ? 'Collapse document' : 'Expand document'} (Space)`}
          style={{
            flexShrink: 0,
            transform: isExpanded ? 'rotate(0deg)' : 'rotate(-90deg)',
            transition: 'transform 120ms',
          }}
        >
          {I.chevD}
        </ActionIcon>

        <DocIdLabel doc={doc} />

        {/* The redacted document: a saved Row Summary may name a field the projection or Fields list hides. */}
        <CollapsedRowPreview
          doc={shownDoc}
          previewFields={previewFields}
        />

        <div
          data-testid="tree-row-actions"
          onFocus={() => setActionsFocused(true)}
          onBlur={() => setActionsFocused(false)}
          style={{ display: 'flex', gap: 'var(--atelier-gap-xs)', flexShrink: 0, opacity: actionsVisible ? 1 : 0 }}
        >
          <RowTooltip label={isView ? 'View document' : 'Edit document'}>
            <ActionIcon
              variant="default"
              size={24}
              tabIndex={buttonTabIndex}
              c="var(--atelier-text-muted)"
              onClick={(e) => {
                e.stopPropagation();
                onEditDoc(doc);
              }}
              aria-label={`${isView ? 'View' : 'Edit'} document ${shortId}`}
            >
              {I.edit}
            </ActionIcon>
          </RowTooltip>
          <RowTooltip label="More actions">
            <ActionIcon
              variant="default"
              size={24}
              tabIndex={buttonTabIndex}
              c="var(--atelier-text-muted)"
              onClick={(e) => {
                e.stopPropagation();
                const viaKeyboard = e.detail === 0;
                onOpenRowMenu(doc, anchorFromRect(e.currentTarget.getBoundingClientRect()), {
                  returnFocusTo: viaKeyboard ? e.currentTarget : undefined,
                });
              }}
              aria-label={`More actions for document ${shortId}`}
            >
              {I.more}
            </ActionIcon>
          </RowTooltip>
        </div>
      </div>

      {/* Expanded fields — recursive. The FIELD|VALUE|TYPE column header
          sits at the top of the doc's expansion. A JS-driven overlay in the
          TreeView pins a clone of this header to the top of the
          scroll viewport while the expanded section is in view — needed
          because react-window v2 positions rows with `transform: translateY`,
          which prevents native `position: sticky` from escaping the row.
          `DocFieldTree` owns its own `role="tree"`/`data-expanded-doc-section`
          wrapper (the sticky-header effect below still finds it by that
          attribute) and, since #20, its own roving-focus tab stop. */}
      {isExpanded && isRecord(doc) && (
        <DocFieldTree
          doc={shownDoc}
          docId={docId}
          expandedPaths={deepPaths}
          onToggle={toggleDeepPath}
          onSetPaths={setDeepPaths}
          onOpenInEditor={(fieldPath) => openEdit(doc, fieldPath)}
          copiedPath={copiedPath}
          onCopy={handleCopy}
          onOpenMenu={handleOpenMenu}
          refsByField={refsByField}
          onRefHover={onRefHover}
          onRefHoverLeave={onRefHoverLeave}
          onRefOpen={onRefOpen}
        />
      )}
    </div>
  );
}

// X19 #82 — this used to be `React.memo(DocRowImpl, comparator)` with a
// careful docId-keyed comparator (selection, copy-flash, expansion, #60
// active row). Deleted: none of it ever ran, for the same reason as
// `TableView.tsx`'s `TableRowImpl` (see the comment there for the method) —
// react-window's `List` hands every rebuilt row a brand-new inline `style`
// object, so the comparator's mandatory `prev.style !== next.style` top
// guard returned `false` for every mounted row, every time.
//
// Measured before deleting, same rig as `TableView.tsx` (prod build, 500
// seeded docs, 1280x800 window, n=60-120 alternating ArrowDown/ArrowUp,
// throwaway e2e probe deleted after use): 16 rows mounted, median 0.2-0.3ms
// and p95 0.5-0.6ms per keypress — an order of magnitude under the 8.3ms
// half-frame line, unlike Table's borderline result. No re-render cost
// worth memoizing away here. Every mounted row re-rendering is also what
// makes selection, copy-flash, expansion, and #60's active-row outline
// repaint today; removing the memo is a no-op on behaviour.

export function TreeView({
  documents,
  expandedRows: expandedRowsProp,
  onSelect,
  onRowExpand,
  refsByField,
  onRefHover,
  onRefHoverLeave,
  onRefOpen,
}: TreeViewProps) {
  const { state, actions, meta } = useCollectionWorkspace();
  // Collapsed-row preview strip: the Fields control's column order, minus the
  // fields the projection keeps off the wire (W14 §11.4) — the same two
  // sources TableView reads. Neither set (a fresh tab) falls back to
  // `getPreviewFields`'s own per-doc default (that document's own first 4
  // keys), which is why this is `null` rather than `[]` in that case.
  const columnConfig = state.columnConfig;
  // Redacted per document, not by the column list's 50-document sample, so a
  // field first seen on a later row is hidden too.
  const hide = React.useMemo(
    () => projectionHider(state.builder, state.columnConfig?.hidden),
    [state.builder, state.columnConfig?.hidden],
  );
  const hasHidden = React.useMemo(() => hiddenFieldNames(documents, hide).length > 0, [documents, hide]);
  const hasFieldConfig = (columnConfig?.order?.length ?? 0) > 0 || hasHidden;
  // A saved Row Summary (this Connection's or its Family's) wins; with none the
  // strip is what it always was. It is independent of the Fields list: neither
  // reads the other.
  const { summary: rowSummary } = useRowSummary(meta.connectionId, meta.dbName, meta.collection);
  const rowSummaryFields = rowSummary?.fields ?? null;
  const previewFields = React.useMemo(() => {
    if (rowSummaryFields) return rowSummaryFields;
    if (!hasFieldConfig) return null;
    const derived = deriveColumns(documents);
    const ordered = orderFields(derived, columnConfig?.order);
    return ordered.filter((f) => f !== '_id' && !hide?.(f));
  }, [rowSummaryFields, hasFieldConfig, documents, columnConfig?.order, hide]);
  const onEditDoc = actions.openEdit;
  const onDeleteDoc = actions.openDelete;
  const canDelete = !meta.isView && !meta.isReadOnly;
  const onDuplicateDoc = actions.openDuplicate;
  // Falls back to local state when rendered standalone (no provider mounted).
  const selection = useResultSelection(documents);
  const { deepPaths, toggleDeepPath, setDeepPathsExpanded } = useDeepPaths(documents);
  const { copied: copiedPath, flash } = useCopiedFlash<string>(meta);
  const onResultCopy = useResultCopyOrigin(meta);
  const [contextMenu, setContextMenu] = React.useState<{
    x: number;
    y: number;
    fieldPath: string;
    segments?: string[];
    value: unknown;
    selected?: FieldMenuOpenPayload['selected'];
    // #68/#69 — `DocFieldTree` sets `returnFocusTo` on both the mouse and
    // keyboard open paths.
    returnFocusTo?: HTMLElement | null;
  } | null>(null);
  // Memoized so `?? {}` doesn't allocate a fresh object every render, which
  // would cascade into the rowProps useMemo below.
  const expandedRows = React.useMemo(
    () => expandedRowsProp ?? {},
    [expandedRowsProp],
  );

  const handleCopy = React.useCallback(
    (path: string, value: unknown, fieldPath?: string) => flash(valueToClipboardText(value), path, fieldPath),
    [flash],
  );

  // "More actions" per-row menu — Duplicate only, since Edit/Delete already
  // have their own always-visible buttons on this row. Separate from the
  // field-level `contextMenu` above: this one is doc-level (opened from the
  // row strip, not from inside an expanded field). Declared here, ahead of
  // handleOpenMenu below, so both open handlers can close the other menu.
  const { docMenu, openDocMenu, closeDocMenu } = useDocMenu();
  const [copyFormat] = useCopyFormat();

  // Expand all / Collapse all in the document's menu: the row and every
  // nested field below it.
  const setDocSubtree = React.useCallback(
    (doc: unknown, expanded: boolean) => {
      if (!isRecord(doc)) return;
      const id = getFullDocId(doc);
      onRowExpand(id, expanded);
      setDeepPathsExpanded(allExpandablePaths(doc, id), expanded);
    },
    [onRowExpand, setDeepPathsExpanded],
  );
  const handleExpandAll = React.useCallback((doc: unknown) => setDocSubtree(doc, true), [setDocSubtree]);
  const handleCollapseAll = React.useCallback((doc: unknown) => setDocSubtree(doc, false), [setDocSubtree]);

  const handleOpenMenu = React.useCallback(
    ({ anchor, fieldPath, segments, value, selected, returnFocusTo }: FieldMenuOpenPayload) => {
      // Symmetric with handleOpenRowMenu below: only one of the field-level
      // and doc-level menus should ever be open at once.
      closeDocMenu();
      setContextMenu({ ...anchor, fieldPath, segments, value, selected, returnFocusTo });
    },
    [closeDocMenu],
  );

  // Menu disables up front when the filter bar's text doesn't parse, rather
  // than showing a toast on click.
  const filterBarValid = React.useMemo(() => parseFilter(state.queryRaw).ok, [state.queryRaw]);

  // Shared with TableView; confirms whenever the Filter drawer is open.
  const handleAddToFilter = useAddToFilter({ state, actions });

  const closeContextMenu = React.useCallback(() => setContextMenu(null), []);

  const handleOpenRowMenu = React.useCallback(
    (...args: Parameters<typeof openDocMenu>) => {
      // Only one of the field-level and doc-level menus is ever open.
      setContextMenu(null);
      openDocMenu(...args);
    },
    [openDocMenu],
  );

  // Virtualize the outer doc list with react-window v2. Collapsed rows are
  // 33px (32 + the 1px divider, measured in Electron); expanded rows grow with field count. useDynamicRowHeight observes
  // each rendered row and caches its measured height — no manual ref wiring,
  // no library-side scroll correction on resize.
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: 33 });

  // #20 — the tree is the widget's single tab stop; see `TableView`'s
  // identical wiring (and `useRovingFocus`'s docstring) for why the scroll
  // has to happen synchronously with the index change.
  const listRef = useListRef(null);
  const { listKey, ...scrollMemory } = useScrollMemory('Tree');
  const roving = useRovingFocus({
    count: documents.length,
    idPrefix: 'tree-row-',
    resetKey: documents,
    scrollToIndex: (i) => listRef.current?.scrollToRow({ index: i, align: 'auto' }),
    rowHasControls: () => true,
  });
  const handleTreeKeyDown = React.useCallback(
    (e: React.KeyboardEvent) => {
      roving.onKeyDown(e);
      if (e.defaultPrevented) return;
      // Only Enter/Space typed while the tree itself has focus expands the
      // active row — one bubbling up from a nested button (expand/edit/
      // delete) is that control's own action. This guard used to be
      // mirrored on DocRow itself; that copy went when the rows stopped
      // being focusable, so this is now the only one.
      if (e.target !== e.currentTarget) return;
      if (copyShortcutOf(e) !== null) {
        if (documents.length === 0) return;
        e.preventDefault();
        void copyDocument(documents[roving.activeIndex], copyFormat, meta);
        return;
      }
      if (isContextMenuKey(e)) {
        if (documents.length === 0) return;
        e.preventDefault();
        // The active row may have been scrolled out and unmounted: anchor to
        // the list instead and bring the row back.
        const rowEl = document.getElementById(roving.rowId(roving.activeIndex));
        const anchor = anchorForRow(rowEl, listRef.current?.element ?? null);
        if (!anchor) return;
        if (!rowEl) listRef.current?.scrollToRow({ index: roving.activeIndex, align: 'auto' });
        handleOpenRowMenu(documents[roving.activeIndex], anchor, {
          returnFocusTo: listRef.current?.element ?? null,
        });
        return;
      }
      if (isEditKey(e)) {
        if (documents.length === 0) return;
        e.preventDefault();
        onEditDoc(documents[roving.activeIndex]);
        return;
      }
      if (isDeleteKey(e)) {
        // Views and read-only snapshots offer no delete, so the key is left alone.
        if (documents.length === 0 || !canDelete) return;
        e.preventDefault();
        onDeleteDoc(documents[roving.activeIndex]);
        return;
      }
      // → opens the active document and then enters its fields; ← closes it.
      // ⌥ does the document and every field below it (W06 §8.8).
      if ((e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.metaKey && !e.ctrlKey && !e.shiftKey) {
        if (documents.length === 0) return;
        e.preventDefault();
        const doc = documents[roving.activeIndex];
        const docId = getFullDocId(doc);
        const open = !!ownGet(expandedRows, docId);
        const paths = isRecord(doc) ? allExpandablePaths(doc, docId) : [];
        if (e.key === 'ArrowLeft') {
          if (!open) return;
          if (e.altKey) setDeepPathsExpanded(paths, false);
          onRowExpand(docId, false);
          return;
        }
        if (e.altKey) setDeepPathsExpanded(paths, true);
        if (!open) onRowExpand(docId, true);
        else enterFields(roving.rowId(roving.activeIndex));
        return;
      }
      // ⌘/Ctrl+Enter is Run (PanelBody's handler), never this row's action.
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) return;
      if (e.key !== 'Enter' && e.key !== ' ') return;
      if (documents.length === 0) return;
      if (e.key === ' ') e.preventDefault();
      const doc = documents[roving.activeIndex];
      const docId = getFullDocId(doc);
      onRowExpand(docId, !ownGet(expandedRows, docId));
    },
    // `roving` is a fresh object every render — depend on the members this
    // actually reads instead (same as `TableView`'s `handleGridKeyDown`).
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roving.onKeyDown, roving.activeIndex, roving.rowId, documents, expandedRows, onRowExpand, setDeepPathsExpanded, onEditDoc, onDeleteDoc, canDelete, copyFormat, handleOpenRowMenu, listRef],
  );

  // Memoize so react-window receives a stable rowProps reference. A fresh
  // object literal on every render would re-trigger every visible DocRow
  // (TableView already does this; TreeView and JsonView were the laggards).
  const rowProps = React.useMemo<DocRowProps>(
    () => ({
      documents,
      expandedRows,
      indices: selection.indices,
      activeIndex: roving.highlightIndex,
      tabStopIndex: roving.activeIndex,
      deepPaths,
      copiedPath,
      previewFields,
      hide,
      refsByField,
      onRowExpand,
      onEditDoc,
      onOpenRowMenu: handleOpenRowMenu,
      onSelect,
      onToggleSelect: selection.toggle,
      toggleDeepPath,
      setDeepPaths: setDeepPathsExpanded,
      handleCopy,
      handleOpenMenu,
      onRefHover,
      onRefHoverLeave,
      onRefOpen,
      rowId: roving.rowId,
      setActiveIndex: roving.setActiveIndex,
    }),
    [
      documents,
      expandedRows,
      selection.indices,
      selection.toggle,
      roving.highlightIndex,
      roving.activeIndex,
      deepPaths,
      copiedPath,
      previewFields,
      hide,
      refsByField,
      onRowExpand,
      onEditDoc,
      handleOpenRowMenu,
      onSelect,
      toggleDeepPath,
      setDeepPathsExpanded,
      handleCopy,
      handleOpenMenu,
      onRefHover,
      onRefHoverLeave,
      onRefOpen,
      roving.rowId,
      roving.setActiveIndex,
    ],
  );

  // JS-driven sticky header: react-window v2's `translateY` row positioning
  // breaks native `position: sticky` inside a row, so an overlay header is
  // pinned above the list instead while the scroll top lies inside an
  // expanded section. Queries the scroll container by class rather than
  // react-window's imperative handle, whose `element` getter isn't
  // populated until a second render.
  const wrapperRef = React.useRef<HTMLDivElement>(null);
  // null = hidden; 0 = fully pinned; negative = sliding off as the section's
  // bottom enters the header band, matching native sticky semantics.
  const [stickyHeaderOffset, setStickyHeaderOffset] = React.useState<
    number | null
  >(null);

  React.useEffect(() => {
    const scroller = wrapperRef.current?.querySelector<HTMLDivElement>(
      '.tree-view-no-scroll-anchor',
    );
    if (!scroller) return;
    let raf: number | null = null;
    const update = () => {
      raf = null;
      const containerTop = scroller.getBoundingClientRect().top;
      const sections = scroller.querySelectorAll<HTMLElement>(
        '[data-expanded-doc-section="true"]',
      );
      let offset: number | null = null;
      for (const section of sections) {
        const r = section.getBoundingClientRect();
        if (r.top < containerTop && r.bottom > containerTop) {
          const overshoot = r.bottom - containerTop;
          offset = overshoot >= STICKY_HEADER_HEIGHT
            ? 0
            : overshoot - STICKY_HEADER_HEIGHT;
          break;
        }
      }
      setStickyHeaderOffset(offset);
    };
    const onScroll = () => {
      if (raf != null) return;
      raf = requestAnimationFrame(update);
    };
    scroller.addEventListener('scroll', onScroll, { passive: true });
    update();
    return () => {
      scroller.removeEventListener('scroll', onScroll);
      if (raf != null) cancelAnimationFrame(raf);
    };
  }, [expandedRows, documents, deepPaths]);

  return (
    <>
      <div
        ref={wrapperRef}
        style={{
          flex: 1,
          minHeight: 0,
          display: 'flex',
          flexDirection: 'column',
          position: 'relative',
        }}
      >
        <List<DocRowProps>
          // react-window labels its own container `role="list"`, which leaves
          // the `role="treeitem"` rows below with no valid parent (axe's
          // aria-required-parent). `tree` is the one they need.
          role="tree"
          aria-label="Documents"
          // #20 — the tree is the widget's only tab stop; see `roving` above.
          listRef={listRef}
          key={listKey}
          {...scrollMemory}
          tabIndex={roving.containerProps.tabIndex}
          aria-activedescendant={roving.containerProps['aria-activedescendant']}
          onFocus={roving.containerProps.onFocus}
          onBlur={roving.containerProps.onBlur}
          onKeyDown={handleTreeKeyDown}
          onCopy={onResultCopy}
          className="tree-view-no-scroll-anchor"
          rowComponent={DocRowImpl}
          rowCount={documents.length}
          rowHeight={rowHeight}
          rowProps={rowProps}
          overscanCount={4}
          style={{
            flex: 1,
            minHeight: 0,
            overflowX: 'hidden',
            // Rows keep their place when the list starts or stops fitting.
            scrollbarGutter: 'stable',
          }}
        />
        {stickyHeaderOffset !== null && (
          <div
            aria-hidden="true"
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              right: 0,
              transform: `translateY(${stickyHeaderOffset}px)`,
              // Matches DocRow's 3px left border so the columns line up with in-row headers.
              borderLeft: '3px solid transparent',
              display: 'grid',
              gridTemplateColumns: DOC_FIELD_TREE_GRID_TEMPLATE,
              gap: 'var(--atelier-gap-md)',
              padding: '4px 12px',
              fontSize: 'var(--atelier-fs-xs)',
              fontWeight: 700,
              textTransform: 'uppercase',
              letterSpacing: 0.6,
              color: 'var(--atelier-text-ghost)',
              background: 'var(--atelier-surface-raised)',
              borderBottom: '1px solid var(--atelier-border)',
              zIndex: 2,
              pointerEvents: 'none',
            }}
          >
            <span>Field</span>
            <span>Value</span>
            <span>Type</span>
          </div>
        )}
      </div>
      {contextMenu && (
        <ContextMenu
          menu={{
            x: contextMenu.x,
            y: contextMenu.y,
            returnFocusTo: contextMenu.returnFocusTo,
            items: fieldMenuItems({
              fieldPath: contextMenu.fieldPath,
              segments: contextMenu.segments,
              value: contextMenu.value,
              hasValue: contextMenu.value !== undefined,
              selected: contextMenu.selected,
              isReadOnly: meta.isReadOnly,
              filterBarValid,
              onAddToFilter: handleAddToFilter,
              origin: meta,
            }),
          }}
          onClose={closeContextMenu}
        />
      )}
      {docMenu && (
        <ContextMenu
          menu={{
            x: docMenu.x,
            y: docMenu.y,
            returnFocusTo: docMenu.returnFocusTo,
            items: docMenuItems({
              doc: docMenu.doc,
              copyFormat,
              onEdit: onEditDoc,
              onDuplicate: onDuplicateDoc,
              onDelete: onDeleteDoc,
              onExpandAll: handleExpandAll,
              onCollapseAll: handleCollapseAll,
              isReadOnly: meta.isReadOnly,
              isView: meta.isView,
              origin: meta,
            }),
          }}
          onClose={closeDocMenu}
        />
      )}
    </>
  );
}
