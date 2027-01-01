import React from 'react';
import { ActionIcon, Button, Tooltip } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import {
  updateAt,
  insertAt,
  removeAt,
  wrapInGroup,
  tryParseRaw,
  type RawNode,
  type NodePath,
} from '../filterTree';
import { useCrossPaste } from '../crossPaste';
import { useGrowToLines } from '../useGrowToLines';
import { insertRowKeepingFocus, moveRowKeepingFocus } from './focus';
import { GroupWithStrip } from './GroupWithStrip';
import { useRowDropHandlers } from './rowDrop';
import { IncludeBox, RowMenu } from './RowControls';
import { sameRowProps, type RowPlaceProps, type TreeEditProps } from './rowTypes';
import { dimFor, groupPosition, pathKey, toggleDisabled } from './treeRows';

/** Lines a raw clause editor shows at rest; past it the text scrolls inside the box. */
const RAW_CLAUSE_MAX_LINES = 6;
/** The editor's own line height, set inline so the cap can be computed from it. */
const RAW_CLAUSE_LINE_PX = 18;
const RAW_CLAUSE_PAD_PX = 4;

export const RawRow = React.memo(function RawRow({
  node,
  path,
  getRoot,
  parentLogic,
  applyEdit,
  problem,
  readOnly,
  activeDropPath,
  setActiveDropPath,
  canMoveUp,
  canMoveDown,
  excludedNoteId,
}: TreeEditProps & RowPlaceProps & {
  node: RawNode;
  path: NodePath;
  problem: string | undefined;
}) {
  const T = themeVars;
  const onClausePaste = useCrossPaste('builder');
  const patchJson = (json: string) => applyEdit(updateAt(getRoot(), path, { ...node, json }), `${pathKey(path)}:json`);
  const remove = () => applyEdit(removeAt(getRoot(), path));
  const wrap = () => applyEdit(wrapInGroup(getRoot(), path, '$and'));
  // NOT over any subtree is a one-child `$nor`: no new node kind, and it
  // prints and parses as plain MongoDB.
  const negate = () => applyEdit(wrapInGroup(getRoot(), path, '$nor'));
  const duplicate = () => applyEdit(insertAt(getRoot(), path.slice(0, -1), { ...node }));
  const move = (delta: number) => moveRowKeepingFocus(getRoot(), path, delta, applyEdit);
  const insert = (offset: 0 | 1) => insertRowKeepingFocus(getRoot(), path, offset, applyEdit);
  const tryParse = () => applyEdit(updateAt(getRoot(), path, tryParseRaw(node)));
  const toggle = () => applyEdit(updateAt(getRoot(), path, toggleDisabled(node)));
  const dim = dimFor(node);
  const rowDrop = useRowDropHandlers(node, path, getRoot, parentLogic, applyEdit, readOnly, activeDropPath, setActiveDropPath);
  // Grows with the clause up to the cap, then scrolls inside the box. Sized by
  // hand: jsdom has no layout, and a plain `rows` would never grow.
  const jsonRef = React.useRef<HTMLTextAreaElement>(null);
  useGrowToLines(jsonRef, node.json, RAW_CLAUSE_MAX_LINES, 2);

  return (
    <div
      onDragOver={rowDrop.onDragOver}
      onDrop={rowDrop.onDrop}
      data-row-path={pathKey(path)}
      style={{
        position: 'relative',
        border: `1px solid ${rowDrop.isActive ? T.accent : T.border}`,
        borderRadius: T.rs,
        padding: 6,
        marginBottom: 8,
        background: rowDrop.isActive ? T.accentSoft : T.surfaceRaised,
        boxShadow: rowDrop.isActive ? `inset 0 0 0 1.5px ${T.accent}` : undefined,
        transition: 'background 120ms, box-shadow 120ms, border-color 120ms',
      }}
    >
      <div style={{ display: 'flex', gap: T.gapXs, alignItems: 'flex-start' }}>
        <IncludeBox
          node={node}
          label={`Include raw clause ${groupPosition(path)}`}
          readOnly={readOnly}
          onToggle={toggle}
          describedBy={excludedNoteId}
        />
        <div style={{ display: 'flex', gap: T.gapXs, alignItems: 'flex-start', flex: 1, minWidth: 0, opacity: dim }}>
          <textarea
            ref={jsonRef}
            value={node.json}
            disabled={readOnly}
            onChange={(e) => patchJson(e.target.value)}
            onPaste={onClausePaste}
            placeholder='raw clause, e.g. {"items":{"$elemMatch":{"sku":1}}}'
            aria-label={`Raw clause ${groupPosition(path)}`}
            aria-describedby={excludedNoteId}
            spellCheck={false}
            rows={2}
            style={{
              flex: 1,
              fontFamily: '"JetBrains Mono", monospace',
              fontSize: T.fsXs,
              lineHeight: `${RAW_CLAUSE_LINE_PX}px`,
              padding: `${RAW_CLAUSE_PAD_PX}px 6px`,
              border: `1px solid ${problem ? T.warn : T.border}`,
              borderRadius: T.rx,
              background: T.bg,
              color: T.text,
              resize: 'none',
              outline: 'none',
            }}
          />
          <RowMenu
            ariaLabel={`Raw clause options ${groupPosition(path)}`}
            disabled={readOnly}
            onWrap={wrap}
            onNegate={negate}
            onInsert={insert}
            onDuplicate={duplicate}
            onMove={move}
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            rowKey={pathKey(path)}
          />
          <Tooltip label={`Remove raw clause ${groupPosition(path)}`} withArrow>
            <ActionIcon
              variant="default"
              color="red"
              size="sm"
              disabled={readOnly}
              onClick={remove}
              aria-label={`Remove raw clause ${groupPosition(path)}`}
            >
              {I.close}
            </ActionIcon>
          </Tooltip>
        </div>
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 4, opacity: dim }}>
        <Button variant="subtle" size="compact-xs" disabled={readOnly} onClick={tryParse}>
          Try to parse
        </Button>
        {problem && (
          <span role="alert" style={{ fontSize: T.fsXs, color: T.warn, lineHeight: 1.3 }}>
            {problem}
          </span>
        )}
      </div>
      <GroupWithStrip target={rowDrop.groupWith} rowKey={pathKey(path)} what="clause" />
    </div>
  );
}, sameRowProps);
