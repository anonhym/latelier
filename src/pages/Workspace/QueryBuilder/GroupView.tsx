import React from 'react';
import { ActionIcon, Button, VisuallyHidden, Tooltip } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import { nodeFromDragged } from '../builder';
import {
  updateAt,
  insertAt,
  removeAt,
  wrapInGroup,
  insertAnyOf,
  unwrapGroup,
  type GroupNode,
  type NodePath,
  type NodeProblem,
} from '../filterTree';
import type { SuggestionContext } from '../../../features/fieldSuggestions/types';
import type { FilterNode } from '@shared/types';
import { FILTER_TEMPLATES, type FilterTemplate } from '../filterTemplates';
import { CondRow } from './CondRow';
import { focusRowFieldAfterRender, revealNodeAfterRender } from './focus';
import { RawRow } from './RawRow';
import { RootAddControls } from './RootAddControls';
import { carriesFields, readDragged } from './rowDrop';
import { IncludeBox, LogicPicker } from './RowControls';
import type { RowNotice, TreeEditProps } from './rowTypes';
import { dimFor, emptyCond, groupPosition, pathKey, pathsEqual, rowIdentity, toggleDisabled } from './treeRows';

export function GroupView({
  node,
  path,
  getRoot,
  applyEdit,
  problems,
  readOnly,
  activeDropPath,
  setActiveDropPath,
  isRoot,
  suggestionContext,
  headerExtra,
  statusLine,
  excludedNoteId,
  notice,
  setNotice,
}: TreeEditProps & {
  node: GroupNode;
  path: NodePath;
  problems: NodeProblem[];
  isRoot: boolean;
  suggestionContext: SuggestionContext | null;
  /** Controls placed at the right end of this group's header (the root's Undo / Redo). */
  headerExtra?: React.ReactNode;
  /** The root's status line, between its header and the list that scrolls. */
  statusLine?: React.ReactNode;
  /** The one row notice showing, if any; each row is handed its own. */
  notice: RowNotice | null;
  setNotice: (notice: RowNotice) => void;
}) {
  const T = themeVars;

  // Drop-target resolution lives here, on the group itself, rather than on
  // a pane-level wrapper. `path` is this group's own NodePath, so a drop
  // always inserts as a child of the exact group the cursor is over.
  // Bubbling + `stopPropagation()` on dragOver/drop is what gives the
  // innermost group priority: a nested GroupView's div sits inside its
  // parent's, so the deepest one under the cursor is the DOM event target
  // and claims the event before it ever reaches the parent's own handler —
  // no coordinate/geometry hit-testing needed.
  //
  // Highlighting reads `activeDropPath` (see `TreeEditProps`) rather than a
  // group-local on/off flag — a `dragLeave`-based guard here is an easy
  // place to get an edge case wrong. With one shared value, a nested
  // row/group's own `onDragOver` claiming it is what un-highlights this
  // group; nothing here has to detect the hand-off.
  const key = pathKey(path);
  const isActive = activeDropPath === key;
  const canAcceptDrop = (e: React.DragEvent): boolean =>
    !readOnly && carriesFields(e);
  const handleDragOver = (e: React.DragEvent) => {
    if (!canAcceptDrop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    if (activeDropPath !== key) setActiveDropPath(key);
  };
  const handleDrop = (e: React.DragEvent) => {
    if (!canAcceptDrop(e)) return;
    e.preventDefault();
    e.stopPropagation();
    setActiveDropPath(null);
    const dragged = readDragged(e);
    if (dragged.length > 0) applyEdit(insertAnyOf(getRoot(), path, dragged.map(nodeFromDragged)));
  };

  // `insertAt` appends, so whatever is added next lands at this index.
  const nextChild = [...path, node.children.length];
  const addNode = (child: FilterNode) => {
    applyEdit(insertAt(getRoot(), path, child));
    revealNodeAfterRender(nextChild);
  };
  const addCondition = () => addNode(emptyCond());
  const addGroup = () => addNode({ kind: 'group', logic: '$and', children: [] });
  const addRaw = () => addNode({ kind: 'raw', json: '' });
  const addTemplate = (tpl: FilterTemplate) => {
    applyEdit(insertAt(getRoot(), path, tpl.build(new Date())));
    focusRowFieldAfterRender(nextChild);
  };
  const setLogic = (logic: GroupNode['logic']) => applyEdit(updateAt(getRoot(), path, { ...node, logic }));
  const removeGroup = () => applyEdit(removeAt(getRoot(), path));
  const toggle = () => applyEdit(updateAt(getRoot(), path, toggleDisabled(node)));
  const dim = dimFor(node);
  const showEmptyState = isRoot && !readOnly && node.children.length === 0;
  const negate = () => applyEdit(wrapInGroup(getRoot(), path, '$nor'));
  const removeNegation = () => applyEdit(unwrapGroup(getRoot(), path));
  // A nested one-child `$nor` reads as NOT of that child, so it is shown as
  // one. Adding a second child makes it an ordinary NOR group again. The root
  // never shows NOT: it has no wrapper to remove.
  const isNegation = !isRoot && node.logic === '$nor' && node.children.length === 1;
  const position = groupPosition(path);
  // The root is the one group without a position, so its add buttons keep
  // the short names; a nested group's say which group they add to.
  const toGroup = isRoot ? '' : ` to group ${position}`;
  // Everything inside a switched-off group is out of the filter too; its
  // rows point at this group's note, or at a switched-off ancestor's.
  const noteId = React.useId();
  const childNoteId = node.disabled ? noteId : excludedNoteId;

  const problemFor = (childPath: NodePath): string | undefined =>
    problems.find((p) => pathsEqual(p.path, childPath))?.message;

  // Depth cue: the accent left border fades toward the plain border colour
  // one level at a time, so a group at depth 4 doesn't read the same as one
  // at depth 1. The cue is colour only: it rides the left border a group
  // already has, adding no indentation of its own on top of the group's own
  // padding. Floored at 40% so depth 8 is still a border and not a blank edge.
  const depthAccent = `color-mix(in srgb, ${T.accent} ${Math.max(100 - (path.length - 1) * 20, 40)}%, ${T.border})`;

  return (
    <div
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      // Only the root carries this label: it's the pane's original,
      // still-tested accessible name (filter-tree-drawer.spec.tsx), kept as
      // the whole-pane fallback description. Nested groups are identified
      // for tests by `data-group-path` instead of a second, ambiguous label.
      aria-label={isRoot ? 'Drop a field here to add a condition' : undefined}
      data-group-path={pathKey(path)}
      style={
        isRoot
          ? {
              // The root fills the Filter tab, header and status line
              // included, and owns the pane's drop highlight, so no drop can
              // land outside every group's DOM node.
              flex: 1,
              minHeight: 0,
              display: 'flex',
              flexDirection: 'column',
              background: isActive ? T.accentSoft : undefined,
              boxShadow: isActive ? `inset 0 0 0 1.5px ${T.accent}` : undefined,
              transition: 'background 120ms, box-shadow 120ms',
            }
          : {
              border: `1px solid ${isActive ? T.accent : T.border}`,
              borderRadius: T.rs,
              padding: '6px 8px',
              marginBottom: 8,
              // Two declarations, not one shorthand: if a runtime can't parse
              // the `color-mix`, only the colour override is dropped and the
              // border falls back to a flat accent instead of disappearing.
              borderLeft: `3px solid ${T.accent}`,
              borderLeftColor: isActive ? T.accent : depthAccent,
              background: isActive ? T.accentSoft : undefined,
              transition: 'background 120ms, border-color 120ms',
            }
      }
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          gap: themeVars.gapXs,
          padding: isRoot ? '6px 8px' : '0 0 6px',
          ...(isRoot ? { flexShrink: 0, minHeight: 40, boxSizing: 'border-box' } : {}),
        }}
      >
        {!isRoot && (
          <IncludeBox
            node={node}
            label={`Include group ${position}`}
            readOnly={readOnly}
            onToggle={toggle}
            describedBy={excludedNoteId}
          />
        )}
        {node.disabled && <VisuallyHidden id={noteId}>Excluded: its group is switched off</VisuallyHidden>}
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: isRoot ? 4 : 6,
            flex: 1,
            minWidth: 0,
            opacity: dim,
            // A narrow pane wraps a header rather than clipping it. That
            // depends on the pane's width alone, never on the rows below it.
            flexWrap: 'wrap',
          }}
        >
          {isNegation ? (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: themeVars.gapXs }}>
              <span style={{ fontSize: T.fsXs, fontWeight: 700, letterSpacing: 0.3, color: T.accentInk }}>NOT</span>
              <Tooltip label={`Remove negation ${position}`} withArrow>
                <ActionIcon
                  variant="subtle"
                  color="gray"
                  size="xs"
                  disabled={readOnly}
                  onClick={removeNegation}
                  aria-label={`Remove negation ${position}`}
                >
                  {I.close}
                </ActionIcon>
              </Tooltip>
            </span>
          ) : (
            <LogicPicker value={node.logic} onChange={setLogic} disabled={readOnly} />
          )}
          {isRoot ? (
            <RootAddControls
              disabled={readOnly}
              onAddCondition={addCondition}
              onAddGroup={addGroup}
              onAddRaw={addRaw}
              onAddTemplate={addTemplate}
            />
          ) : (
            <>
            <Tooltip label="Add condition" withArrow>
              <ActionIcon
                variant="default"
                size="sm"
                disabled={readOnly}
                onClick={addCondition}
                aria-label={`Add condition${toGroup}`}
              >
                {I.plus}
              </ActionIcon>
            </Tooltip>
            {/* Three add buttons, three glyphs. "Add condition" keeps the plus;
                the nested group takes parentheses (how a boolean group is
                written); `<>` moves to the raw clause, the only one of the
                three it actually describes. */}
            <Tooltip label="Add nested group" withArrow>
              <ActionIcon
                variant="default"
                size="sm"
                disabled={readOnly}
                onClick={addGroup}
                aria-label={`Add group${toGroup}`}
              >
                {I.group}
              </ActionIcon>
            </Tooltip>
            <Tooltip label="Add raw clause" withArrow>
              <ActionIcon
                variant="default"
                size="sm"
                disabled={readOnly}
                onClick={addRaw}
                aria-label={`Add raw clause${toGroup}`}
              >
                {I.code}
              </ActionIcon>
            </Tooltip>
            </>
          )}
          <span style={{ flex: 1 }} />
          {headerExtra}
          {!isRoot && !isNegation && (
            <Tooltip label={`Negate group ${position}`} withArrow>
              <ActionIcon
                variant="default"
                size="sm"
                disabled={readOnly}
                onClick={negate}
                aria-label={`Negate group ${position}`}
              >
                <span aria-hidden style={{ fontSize: T.fsMd, lineHeight: 1 }}>¬</span>
              </ActionIcon>
            </Tooltip>
          )}
          {!isRoot && (
            <Tooltip label={`Remove group ${position}`} withArrow>
              <ActionIcon
                variant="default"
                color="red"
                size="sm"
                disabled={readOnly}
                onClick={removeGroup}
                aria-label={`Remove group ${position}`}
              >
                {I.close}
              </ActionIcon>
            </Tooltip>
          )}
        </div>
      </div>
      {statusLine}
      <div
        style={
          isRoot
            ? {
                // The one thing in the Filter tab that scrolls: every region
                // around it keeps its place however many rows there are.
                flex: 1,
                minHeight: 0,
                overflowY: 'auto',
                padding: '8px 10px',
                // Clear while a field is over the root, so its highlight shows through.
                background: isActive ? undefined : T.bg,
                ...(showEmptyState ? { display: 'flex', flexDirection: 'column' } : {}),
              }
            : { opacity: dim }
        }
      >
        {/* Say what to do with an empty tree, in words — but not while it is
            frozen read-only (§6a), where the empty root is the *unparsed*
            bar's doing and there's nothing the user can add. Starters double
            as examples of the operators behind them; each adds a row with a
            blank field, so nothing runs until it's named. */}
        {showEmptyState && (
          <div
            style={{
              flex: 1,
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              gap: themeVars.gapMd,
              padding: 16,
              textAlign: 'center',
            }}
          >
            <p style={{ margin: 0, fontSize: T.fsMd, fontWeight: 600, color: T.text }}>No conditions yet</p>
            <p style={{ margin: 0, maxWidth: 260, fontSize: T.fsSm, lineHeight: 1.5, color: T.textMuted }}>
              This filter matches every document. Drag a field here from the results, or start from a common filter.
            </p>
            <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: themeVars.gapXs, maxWidth: 290 }}>
              {FILTER_TEMPLATES.map((tpl) => (
                <Tooltip key={tpl.id} label={`Uses ${tpl.operator}`} withArrow>
                  <Button variant="light" size="compact-xs" onClick={() => addTemplate(tpl)}>
                    {tpl.label}
                  </Button>
                </Tooltip>
              ))}
            </div>
          </div>
        )}
        {node.children.map((child, i) => {
          const childPath = [...path, i];
          const key = pathKey(childPath);
          if (child.kind === 'group') {
            return (
              <GroupView
                key={key}
                node={child}
                path={childPath}
                getRoot={getRoot}
                applyEdit={applyEdit}
                problems={problems}
                readOnly={readOnly}
                activeDropPath={activeDropPath}
                setActiveDropPath={setActiveDropPath}
                isRoot={false}
                suggestionContext={suggestionContext}
                excludedNoteId={childNoteId}
                notice={notice}
                setNotice={setNotice}
              />
            );
          }
          if (child.kind === 'cond') {
            return (
              <CondRow
                key={key}
                node={child}
                path={childPath}
                getRoot={getRoot}
                parentLogic={node.logic}
                applyEdit={applyEdit}
                readOnly={readOnly}
                activeDropPath={activeDropPath}
                setActiveDropPath={setActiveDropPath}
                problem={problemFor(childPath)}
                suggestionContext={suggestionContext}
                canMoveUp={i > 0}
                canMoveDown={i < node.children.length - 1}
                excludedNoteId={childNoteId}
                notice={notice !== null && notice.row === rowIdentity(child) ? notice : null}
                setNotice={setNotice}
              />
            );
          }
          return (
            <RawRow
              key={key}
              node={child}
              path={childPath}
              getRoot={getRoot}
              parentLogic={node.logic}
              applyEdit={applyEdit}
              readOnly={readOnly}
              activeDropPath={activeDropPath}
              setActiveDropPath={setActiveDropPath}
              problem={problemFor(childPath)}
              canMoveUp={i > 0}
              canMoveDown={i < node.children.length - 1}
              excludedNoteId={childNoteId}
            />
          );
        })}
        {/* With nested groups it's hard to tell which group a drop would
            land in from the whole-group highlight alone, since that only
            lights up once a field is already over it. This strip gives
            every group (root and nested) its own always-visible, bounded
            target: it's inside this group's own DOM, so hovering it lights
            up exactly this group's own `isActive` and no other. It bubbles
            straight to this group's own onDrop — no row sits between it and
            the group — but a drag released anywhere else over a non-empty
            group (the far more likely spot, since a thin unlabeled strip is
            easy to miss among the rows above it) lands on a row's own
            handler and silently replaces it instead of adding a sibling.
            Taller + labeled so it reads as the deliberate target it is, not
            release-anywhere-and-hope, and worded as a target rather than a
            button, since nothing happens on a click. An empty root has none:
            its whole list is the target, and its empty state says so.
            `title` is still worth setting even though the div is
            `aria-hidden` — hover tooltips read `title` independent of the
            accessibility tree; a screen-reader user has the keyboard-
            reachable "Add condition" button above for the same result. */}
        {!readOnly && !showEmptyState && (
          <div
            aria-hidden
            title={`Drop a field here to add a condition to this ${isRoot ? 'filter' : 'group'}`}
            style={{
              textAlign: 'center',
              fontSize: T.fsXs,
              lineHeight: '28px',
              height: 28,
              marginTop: node.children.length === 0 ? 0 : 4,
              borderRadius: T.rs,
              border: `1px dashed ${isActive ? T.accent : T.border}`,
              color: isActive ? T.accentInk : T.textMuted,
              transition: 'border-color 120ms, color 120ms',
            }}
          >
            Drop a field here
          </div>
        )}
      </div>
    </div>
  );
}
