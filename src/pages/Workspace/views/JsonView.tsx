import React from 'react';
import { ActionIcon } from '@mantine/core';
import {
  List,
  useDynamicRowHeight,
  useListRef,
  type RowComponentProps,
} from 'react-window';
import { I } from '../../../icons';
import { ejsonStringify } from '../../../utils/ejson';
import { docKey } from '../../../utils/displayValue';
import { tokenizeJson, type Token, type TokenKind } from '../../../utils/jsonHighlight';
import { copyToClipboard } from '../../../utils/clipboard';
import { COPY_ACTION_LABELS, formatDocsForCopy, toShownMongosh } from '../../../utils/copyFormat';
import { anchorForRow, anchorFromRect, isContextMenuKey, isDeleteKey, isEditKey } from '../../../utils/contextMenuKey';
import { useRovingFocus } from '../../../hooks/useRovingFocus';
import { useCollectionWorkspace } from '../context';
import { useResultSelection } from '../resultSelection';
import { getDocId } from './docId';
import { RowTooltip } from '../../../components/RowTooltip';
import { SelectToggle } from './SelectToggle';
import { ContextMenu } from '../../../components/ContextMenu';
import { docMenuItems } from './menuItems';
import { useResultCopyOrigin } from './useResultCopyOrigin';
import { useDocMenu } from './useDocMenu';
import { useScrollMemory } from './useScrollMemory';
import { useCopyFormat } from './useCopyFormat';
import { hiddenFieldNames, projectionHider, redactHidden, type FieldHider } from '../projection';
import { copyShortcutOf } from './copyShortcut';
import type { TimeZone } from '../../../utils/dateTime';
import { useTimeZone } from '../../../state/timeZone';

interface JsonViewProps {
  documents: unknown[];
}

function tokenColor(kind: TokenKind): string {
  switch (kind) {
    case 'key':     return 'var(--atelier-accent-ink)';
    case 'string':  return 'var(--atelier-color-string)';
    case 'number':  return 'var(--atelier-color-number)';
    case 'boolean': return 'var(--atelier-color-boolean)';
    case 'null':    return 'var(--atelier-text-ghost)';
    case 'ctor':    return 'var(--atelier-color-number)';
    case 'punct':   return 'var(--atelier-text-muted)';
    default:        return 'var(--atelier-text)';
  }
}

function tokenWeight(kind: TokenKind): React.CSSProperties['fontWeight'] {
  return kind === 'key' ? 600 : undefined;
}

// A node in the bracket-nesting tree over the flat token stream: either a
// single token, or a `{`/`[` ... `}`/`]` group holding its inner tokens as
// children (recursively, for nested groups). Building this tree is what lets
// a group collapse to a one-line summary without re-deriving JSON
// serialization — the existing tokenizer already did the formatting work.
type JsonNode =
  | { kind: 'leaf'; token: Token }
  | { kind: 'group'; id: number; open: Token; close: Token; children: JsonNode[]; entries: number };

function buildJsonTree(tokens: Token[]): JsonNode[] {
  let i = 0;
  let nextId = 0;
  function parseNodes(): JsonNode[] {
    const nodes: JsonNode[] = [];
    while (i < tokens.length) {
      const t = tokens[i]!;
      if (t.text === '}' || t.text === ']') break;
      if (t.text === '{' || t.text === '[') {
        const open = t;
        i++;
        const children = parseNodes();
        const close = tokens[i]!;
        i++;
        let commas = 0;
        let hasContent = false;
        for (const c of children) {
          if (c.kind === 'leaf') {
            if (c.token.text === ',') commas++;
            else if (!(c.token.kind === 'punct' && /^\s*$/u.test(c.token.text))) hasContent = true;
          } else {
            hasContent = true;
          }
        }
        nodes.push({ kind: 'group', id: nextId++, open, close, children, entries: hasContent ? commas + 1 : 0 });
        continue;
      }
      nodes.push({ kind: 'leaf', token: t });
      i++;
    }
    return nodes;
  }
  return parseNodes();
}

// The text a card renders. The card and the menu's Expand/Collapse all both
// read group ids off this one string, so they always agree on which `{`/`[`
// an id names.
function cardJsonText(doc: unknown, hide: FieldHider | null, canonical: boolean, timeZone: TimeZone): string {
  const visible = redactHidden(doc, hide);
  try {
    return canonical ? ejsonStringify(visible, 2) : toShownMongosh(visible, timeZone);
  } catch {
    return JSON.stringify(visible, null, 2);
  }
}

// Every foldable group below the document's own braces. Collapse all folds
// these and leaves the outer braces open, so the card still lists its
// top-level fields instead of shrinking to `{ …N }`.
function nestedFoldableIds(json: string, shell: boolean): number[] {
  const ids: number[] = [];
  const visit = (nodes: JsonNode[]) => {
    for (const n of nodes) {
      if (n.kind !== 'group') continue;
      if (n.entries > 0) ids.push(n.id);
      visit(n.children);
    }
  };
  for (const top of buildJsonTree(tokenizeJson(json, { shell }))) {
    if (top.kind === 'group') visit(top.children);
  }
  return ids;
}

function JsonToken({ token }: { token: Token }) {
  return (
    <span style={{ color: tokenColor(token.kind), fontWeight: tokenWeight(token.kind) }}>
      {token.text}
    </span>
  );
}

function JsonTreeNodes({
  nodes,
  docKey,
  collapsedKeys,
  onToggle,
  tabIndex,
}: {
  nodes: JsonNode[];
  docKey: string;
  collapsedKeys: Set<string>;
  onToggle: (key: string) => void;
  tabIndex: number;
}) {
  return (
    <>
      {nodes.map((node, i) => {
        if (node.kind === 'leaf') return <JsonToken key={i} token={node.token} />;
        // An empty `{}` / `[]` has nothing to fold, so it is plain text.
        if (node.entries === 0) {
          return (
            <React.Fragment key={i}>
              <JsonToken token={node.open} />
              <JsonTreeNodes
                nodes={node.children}
                docKey={docKey}
                collapsedKeys={collapsedKeys}
                onToggle={onToggle}
                tabIndex={tabIndex}
              />
              <JsonToken token={node.close} />
            </React.Fragment>
          );
        }
        const nodeKey = `${docKey}:${node.id}`;
        const collapsed = collapsedKeys.has(nodeKey);
        const toggle = (e: React.SyntheticEvent) => {
          e.stopPropagation();
          onToggle(nodeKey);
        };
        return (
          <React.Fragment key={i}>
            <span
              role="button"
              tabIndex={tabIndex}
              onClick={toggle}
              onKeyDown={(e) => {
                // ⌘/Ctrl+Enter is Run (PanelBody's handler), not a toggle.
                if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === ' ') {
                  e.preventDefault();
                  toggle(e);
                }
              }}
              aria-label={collapsed ? 'Expand' : 'Collapse'}
              aria-expanded={!collapsed}
              style={{ cursor: 'pointer' }}
            >
              {/* The chevron is an svg, so a text selection copied out of
                  the card never picks it up. */}
              <span
                aria-hidden="true"
                data-testid="json-fold-chevron"
                style={{
                  display: 'inline-flex',
                  verticalAlign: 'middle',
                  marginRight: 1,
                  color: 'var(--atelier-text-ghost)',
                  transform: collapsed ? 'rotate(-90deg)' : undefined,
                  transition: 'transform 120ms',
                  userSelect: 'none',
                }}
              >
                {I.chevDxs}
              </span>
              <JsonToken token={node.open} />
              {collapsed && (
                <span style={{ color: 'var(--atelier-text-ghost)', fontStyle: 'italic' }}>
                  {` …${node.entries} `}
                </span>
              )}
            </span>
            {!collapsed && (
              <JsonTreeNodes
                nodes={node.children}
                docKey={docKey}
                collapsedKeys={collapsedKeys}
                onToggle={onToggle}
                tabIndex={tabIndex}
              />
            )}
            <JsonToken token={node.close} />
          </React.Fragment>
        );
      })}
    </>
  );
}

// Collapse state is keyed by `${docKey}:${nodeId}` and owned by the caller
// (not local state here) so it survives a react-window row unmounting on
// scroll, and so a refreshed document at the same row index doesn't inherit
// another document's collapsed nodes.
export function HighlightedJson({
  json,
  docKey,
  collapsedKeys,
  onToggle,
  tabIndex = 0,
  shell = false,
}: {
  json: string;
  docKey: string;
  collapsedKeys: Set<string>;
  onToggle: (key: string) => void;
  /** `-1` takes the collapse toggles out of the Tab order (a JSON card that is not the roving row). */
  tabIndex?: number;
  /** The text is shell form (`ObjectId("…")`, unquoted keys), not JSON. */
  shell?: boolean;
}) {
  const tree = React.useMemo(() => buildJsonTree(tokenizeJson(json, { shell })), [json, shell]);

  return (
    <pre
      style={{
        margin: 0,
        fontFamily: 'monospace',
        fontSize: 'var(--atelier-fs-xs)',
        lineHeight: 1.5,
        whiteSpace: 'pre-wrap',
        wordBreak: 'break-all',
        color: 'var(--atelier-text)',
      }}
    >
      <JsonTreeNodes
        nodes={tree}
        docKey={docKey}
        collapsedKeys={collapsedKeys}
        onToggle={onToggle}
        tabIndex={tabIndex}
      />
    </pre>
  );
}

interface DocCardProps {
  doc: unknown;
  idx: number;
  isSelected: boolean;
  isCopied: boolean;
  // The row the list's roving focus names while the list has focus — a
  // different channel from selection, so a card can be either or both.
  isActive: boolean;
  // The roving row, which unlike `isActive` survives the list losing focus.
  // Only this card's buttons stay in the Tab order, so a page of cards is one
  // tab stop plus one card's controls.
  isTabStop: boolean;
  rowId: string;
  onActivate: (idx: number) => void;
  collapsedKeys: Set<string>;
  hide: FieldHider | null;
  onToggleCollapse: (key: string) => void;
  onToggle: (idx: number) => void;
  onCopy: (doc: unknown, idx: number) => void;
  onEdit: (doc: unknown) => void;
  // Opens the document's menu (Duplicate, Delete, …) from the `⋯` button.
  onOpenRowMenu: (
    doc: unknown,
    anchor: { x: number; y: number },
    focus?: { returnFocusTo?: HTMLElement | null },
  ) => void;
}

function DocCard({
  doc,
  idx,
  isSelected,
  isCopied,
  isActive,
  isTabStop,
  rowId,
  onActivate,
  collapsedKeys,
  hide,
  onToggleCollapse,
  onToggle,
  onCopy,
  onEdit,
  onOpenRowMenu,
}: DocCardProps) {
  const { state, meta } = useCollectionWorkspace();
  const timeZone = useTimeZone();
  const isView = !!meta.isView;
  const canonical = state.jsonDisplay === 'canonical';
  const buttonTabIndex = isTabStop ? undefined : -1;
  const [copyFormat] = useCopyFormat();
  const copyLabel = COPY_ACTION_LABELS[copyFormat];
  const json = React.useMemo(() => cardJsonText(doc, hide, canonical, timeZone), [doc, hide, canonical, timeZone]);

  // The card's actions show on hover, on focus within it and on the active
  // card (W06 §8.11), and stay for a selected one. Hidden by opacity alone, so
  // their space stays reserved and Tab still reaches them.
  const [hovered, setHovered] = React.useState(false);
  const [focusWithin, setFocusWithin] = React.useState(false);
  const actionsVisible = hovered || focusWithin || isActive || isSelected;

  // A plain click makes this the active card, so the next Arrow key moves
  // on from it. It does not touch selection — toggling on a plain click
  // surprised anyone who'd learned Table or Tree first. ⌘/Ctrl+click still
  // toggles it, matching the other two views; the visible checkbox below is
  // the plain-click-free way in.
  const handleCardClick = (e: React.MouseEvent) => {
    onActivate(idx);
    if (e.metaKey || e.ctrlKey) onToggle(idx);
  };

  return (
    <div
      onClick={handleCardClick}
      // `E` with one of this card's own buttons focused edits this card. `E`
      // on the list itself (the active card) is the list's handler; a key
      // typed on a button inside never reaches that one's own-target guard.
      // Only buttons live inside, so no typing reaches it.
      onKeyDown={(e) => {
        if (!isEditKey(e)) return;
        e.preventDefault();
        onEdit(doc);
      }}
      // `treeitem` of the list's `tree`, as Tree view rows are. Not `button`:
      // that role is "children presentational" in ARIA, and this card holds
      // real <button>s (the corner actions, and the JSON body's collapse
      // toggles), which axe's nested-interactive forbids inside one. No
      // Tab stop: `tabIndex={-1}` keeps the card out of the tab order (the
      // list owns the single stop and `aria-activedescendant`) but lets a
      // click focus it, so `onFocus` hands that focus straight to the list;
      // otherwise the next Arrow key would target the card and the list's
      // own-target guard would swallow it.
      id={rowId}
      role="treeitem"
      tabIndex={-1}
      onFocus={(e) => {
        setFocusWithin(true);
        if (e.target === e.currentTarget) e.currentTarget.closest<HTMLElement>('[role="tree"]')?.focus();
      }}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setFocusWithin(false);
      }}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      aria-label={`Document ${idx + 1}`}
      style={{
        border: `1px solid ${isSelected ? 'var(--atelier-accent-border)' : 'var(--atelier-border)'}`,
        borderRadius: 'var(--atelier-radius-sm)',
        background: isSelected ? 'var(--atelier-accent-soft)' : 'var(--atelier-surface-raised)',
        padding: '8px 10px',
        cursor: 'default',
        position: 'relative',
        outline: isActive ? '2px solid var(--atelier-accent)' : undefined,
        outlineOffset: isActive ? '-2px' : undefined,
      }}
    >
      <div
        data-testid="json-card-actions"
        style={{
          position: 'absolute',
          top: 6,
          right: 6,
          display: 'flex',
          gap: 'var(--atelier-gap-xs)',
          opacity: actionsVisible ? 1 : 0,
        }}
      >
        <SelectToggle
          selected={isSelected}
          docLabel={getDocId(doc, timeZone)}
          onToggle={() => onToggle(idx)}
          tabIndex={buttonTabIndex}
        />
        <RowTooltip label={copyLabel}>
          <ActionIcon
            variant="default"
            size="sm"
            c={isCopied ? 'var(--atelier-accent)' : 'var(--atelier-text-muted)'}
            onClick={(e) => {
              e.stopPropagation();
              onCopy(doc, idx);
            }}
            tabIndex={buttonTabIndex}
            aria-label={`${copyLabel} for document ${getDocId(doc, timeZone)}`}
          >
            {isCopied ? I.check : I.copy}
          </ActionIcon>
        </RowTooltip>
        <RowTooltip label={isView ? 'View document' : 'Edit document'}>
          <ActionIcon
            variant="default"
            size="sm"
            c="var(--atelier-text-muted)"
            onClick={(e) => {
              e.stopPropagation();
              onEdit(doc);
            }}
            tabIndex={buttonTabIndex}
            aria-label={`${isView ? 'View' : 'Edit'} document ${getDocId(doc, timeZone)}`}
          >
            {I.edit}
          </ActionIcon>
        </RowTooltip>
        <RowTooltip label="More actions">
          <ActionIcon
            variant="default"
            size="sm"
            c="var(--atelier-text-muted)"
            onClick={(e) => {
              e.stopPropagation();
              const viaKeyboard = e.detail === 0;
              onOpenRowMenu(doc, anchorFromRect(e.currentTarget.getBoundingClientRect()), {
                returnFocusTo: viaKeyboard ? e.currentTarget : undefined,
              });
            }}
            tabIndex={buttonTabIndex}
            aria-label={`More actions for document ${getDocId(doc, timeZone)}`}
          >
            {I.more}
          </ActionIcon>
        </RowTooltip>
      </div>
      <HighlightedJson
        json={json}
        docKey={docKey(doc, idx)}
        collapsedKeys={collapsedKeys}
        onToggle={onToggleCollapse}
        tabIndex={buttonTabIndex ?? 0}
        shell={!canonical}
      />
    </div>
  );
}

const MemoDocCard = React.memo(DocCard);

interface JsonRowProps {
  documents: unknown[];
  selectedIndices: Set<number>;
  copiedIdx: number | null;
  /** Roving `highlightIndex`: `-1` while the list doesn't have focus. */
  activeIndex: number;
  /** Roving `activeIndex`, which keeps naming a card while the list lacks focus. */
  tabStopIndex: number;
  rowId: (index: number) => string;
  setActiveIndex: (index: number) => void;
  collapsedKeys: Set<string>;
  hide: FieldHider | null;
  onToggleCollapse: (key: string) => void;
  onToggle: (idx: number) => void;
  onCopy: (doc: unknown, idx: number) => void;
  onEdit: (doc: unknown) => void;
  onOpenRowMenu: DocCardProps['onOpenRowMenu'];
}

function JsonRow({
  index,
  style,
  documents,
  selectedIndices,
  copiedIdx,
  activeIndex,
  tabStopIndex,
  rowId,
  setActiveIndex,
  collapsedKeys,
  hide,
  onToggleCollapse,
  onToggle,
  onCopy,
  onEdit,
  onOpenRowMenu,
}: RowComponentProps<JsonRowProps>) {
  const doc = documents[index];
  return (
    <div style={{ ...style, paddingBottom: 8 }} data-doc-key={docKey(doc, index)}>
      <MemoDocCard
        doc={doc}
        idx={index}
        isSelected={selectedIndices.has(index)}
        isCopied={copiedIdx === index}
        isActive={index === activeIndex}
        isTabStop={index === tabStopIndex}
        rowId={rowId(index)}
        onActivate={setActiveIndex}
        collapsedKeys={collapsedKeys}
        hide={hide}
        onToggleCollapse={onToggleCollapse}
        onToggle={onToggle}
        onCopy={onCopy}
        onEdit={onEdit}
        onOpenRowMenu={onOpenRowMenu}
      />
    </div>
  );
}

export function JsonView({ documents }: JsonViewProps) {
  const { state, actions, meta } = useCollectionWorkspace();
  const timeZone = useTimeZone();
  const onEditDoc = actions.openEdit;
  const onDeleteDoc = actions.openDelete;
  const canDelete = !meta.isView && !meta.isReadOnly;
  const onDuplicateDoc = actions.openDuplicate;
  const onResultCopy = useResultCopyOrigin(meta);
  // The keys the committed projection keeps off the wire, as Table hides them
  // (`resolveColumns`) — display-only, so Copy/Edit/Delete below always act on
  // the untouched `doc`. Redacted per document rather than by the column list's
  // 50-document sample, so a field first seen on a later card is hidden too.
  const hide = React.useMemo(
    () => projectionHider(state.builder, state.columnConfig?.hidden),
    [state.builder, state.columnConfig?.hidden],
  );
  const hiddenNames = React.useMemo(() => hiddenFieldNames(documents, hide), [documents, hide]);
  // T0.4 — selection lifted to the shared cross-view context (index-based,
  // scoped to the enclosing <ResultViewer>); falls back to local state when
  // rendered standalone (no provider mounted).
  const selection = useResultSelection(documents);
  const selectedIndices = selection.indices;
  const toggleSelect = selection.toggle;
  const [copiedIdx, setCopiedIdx] = React.useState<number | null>(null);
  const [copyFormat] = useCopyFormat();
  const [collapsedKeys, setCollapsedKeys] = React.useState<Set<string>>(() => new Set());
  // Collapse keys are `${docKey}:${node.id}`, where node.id is assigned in
  // token order over the *redacted* JSON — hiding or showing a field shifts
  // every id after it, so a stale collapsedKeys set would collapse the wrong
  // subtree. Reset rather than try to remap ids across a hidden-fields
  // change. "Adjust state during render" pattern (see TreeView's
  // prevDocuments reset), not a useEffect, to avoid a cascading render cycle.
  // Switching between shell and Canonical EJSON shifts them too: canonical
  // writes `_id` as an `{"$oid": …}` group that shell form has no braces for.
  const canonical = state.jsonDisplay === 'canonical';
  const [prevHiddenNames, setPrevHiddenNames] = React.useState(hiddenNames);
  const [prevCanonical, setPrevCanonical] = React.useState(canonical);
  if (prevHiddenNames !== hiddenNames || prevCanonical !== canonical) {
    setPrevHiddenNames(hiddenNames);
    setPrevCanonical(canonical);
    setCollapsedKeys(new Set());
  }
  const toggleCollapse = React.useCallback((key: string) => {
    setCollapsedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  // The document menu's Expand all / Collapse all (W06 §8). Both act on one
  // card's keys only and leave every other card as it was.
  const setDocFolded = React.useCallback(
    (doc: unknown, folded: boolean) => {
      const idx = documents.indexOf(doc);
      if (idx < 0) return;
      const prefix = `${docKey(doc, idx)}:`;
      const ids = folded ? nestedFoldableIds(cardJsonText(doc, hide, canonical, timeZone), !canonical) : [];
      setCollapsedKeys((prev) => {
        const next = new Set([...prev].filter((k) => !k.startsWith(prefix)));
        for (const id of ids) next.add(`${prefix}${id}`);
        return next;
      });
    },
    [documents, hide, canonical, timeZone],
  );
  const handleExpandAll = React.useCallback((doc: unknown) => setDocFolded(doc, false), [setDocFolded]);
  const handleCollapseAll = React.useCallback((doc: unknown) => setDocFolded(doc, true), [setDocFolded]);

  const copyDoc = React.useCallback((doc: unknown, idx: number) => {
    // The badge is the success feedback, so it waits for the write to
    // resolve. A failure toasts and leaves no badge behind.
    void copyToClipboard(formatDocsForCopy([doc], copyFormat), undefined, meta).then((ok) => {
      if (!ok) return;
      setCopiedIdx(idx);
      setTimeout(() => setCopiedIdx((c) => (c === idx ? null : c)), 1200);
    });
  }, [copyFormat, meta]);

  // "More actions" per-card menu: the card's Duplicate and Delete path.
  const { docMenu, openDocMenu: handleOpenRowMenu, closeDocMenu } = useDocMenu();

  // Cards are variable-height (driven by the doc's serialized size). The
  // estimate is intentionally generous; useDynamicRowHeight refines on render.
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: 180 });

  // The list is the widget's single tab stop, wired like TreeView's: the
  // scroll has to happen in the same handler that moves the index, so the
  // row `aria-activedescendant` names is mounted.
  const listRef = useListRef(null);
  const { listKey, ...scrollMemory } = useScrollMemory('JSON');
  const roving = useRovingFocus({
    count: documents.length,
    idPrefix: 'json-row-',
    resetKey: documents,
    scrollToIndex: (i) => listRef.current?.scrollToRow({ index: i, align: 'auto' }),
    rowHasControls: () => true,
  });
  const handleListKeyDown = React.useCallback(
    (e: React.KeyboardEvent) => {
      roving.onKeyDown(e);
      if (e.defaultPrevented) return;
      // A key bubbling up from a card's own button is that button's.
      if (e.target !== e.currentTarget) return;
      if (documents.length === 0) return;
      const doc = documents[roving.activeIndex];
      if (copyShortcutOf(e) !== null) {
        e.preventDefault();
        copyDoc(doc, roving.activeIndex);
        return;
      }
      if (isContextMenuKey(e)) {
        e.preventDefault();
        // The active card may have been scrolled out and unmounted: open
        // anyway, anchored to the list, and bring the card back.
        const rowEl = document.getElementById(roving.rowId(roving.activeIndex));
        const anchor = anchorForRow(rowEl, listRef.current?.element ?? null);
        if (!anchor) return;
        if (!rowEl) listRef.current?.scrollToRow({ index: roving.activeIndex, align: 'auto' });
        handleOpenRowMenu(doc, anchor, { returnFocusTo: listRef.current?.element ?? null });
        return;
      }
      if (isEditKey(e)) {
        e.preventDefault();
        onEditDoc(doc);
        return;
      }
      if (isDeleteKey(e)) {
        // Views and read-only snapshots offer no delete, so the key is left alone.
        if (!canDelete) return;
        e.preventDefault();
        onDeleteDoc(doc);
        return;
      }
      // Enter and Space only (re)name the active card, which a card has
      // nothing to expand. Space would otherwise page-scroll the list.
      if (e.key === ' ') e.preventDefault();
    },
    // `roving` itself is a fresh object every render; depend on the members
    // this actually reads.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [roving.onKeyDown, roving.activeIndex, roving.rowId, documents, listRef, handleOpenRowMenu, onEditDoc, onDeleteDoc, canDelete, copyDoc],
  );

  // Memoize so react-window receives a stable rowProps reference. A fresh
  // object literal on every render would force all visible rows to re-render
  // even when nothing they depend on changed (TableView does this too).
  const rowProps = React.useMemo<JsonRowProps>(
    () => ({
      documents,
      selectedIndices,
      copiedIdx,
      activeIndex: roving.highlightIndex,
      tabStopIndex: roving.activeIndex,
      rowId: roving.rowId,
      setActiveIndex: roving.setActiveIndex,
      collapsedKeys,
      hide,
      onToggleCollapse: toggleCollapse,
      onToggle: toggleSelect,
      onCopy: copyDoc,
      onEdit: onEditDoc,
      onOpenRowMenu: handleOpenRowMenu,
    }),
    [
      documents,
      selectedIndices,
      copiedIdx,
      roving.highlightIndex,
      roving.activeIndex,
      roving.rowId,
      roving.setActiveIndex,
      collapsedKeys,
      hide,
      toggleCollapse,
      toggleSelect,
      copyDoc,
      onEditDoc,
      handleOpenRowMenu,
    ],
  );

  return (
    <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column' }}>
      {hiddenNames.length > 0 && (
        <div
          style={{
            padding: '4px 12px 0',
            fontSize: 'var(--atelier-fs-xs)',
            color: 'var(--atelier-text-muted)',
          }}
        >
          {hiddenNames.length === 1 ? '1 field hidden' : `${hiddenNames.length} fields hidden`}
        </div>
      )}
      <List<JsonRowProps>
        // react-window labels its container `role="list"`, which would leave
        // the `treeitem` cards with no valid parent (aria-required-parent).
        role="tree"
        aria-label="Documents"
        listRef={listRef}
        key={listKey}
        {...scrollMemory}
        tabIndex={roving.containerProps.tabIndex}
        aria-activedescendant={roving.containerProps['aria-activedescendant']}
        onFocus={roving.containerProps.onFocus}
        onBlur={roving.containerProps.onBlur}
        onKeyDown={handleListKeyDown}
        onCopy={onResultCopy}
        rowComponent={JsonRow}
        rowCount={documents.length}
        rowHeight={rowHeight}
        rowProps={rowProps}
        overscanCount={4}
        style={{
          flex: 1,
          minHeight: 0,
          padding: '8px 12px',
          // Rows keep their place when the list starts or stops fitting.
          scrollbarGutter: 'stable',
        }}
      />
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
    </div>
  );
}
