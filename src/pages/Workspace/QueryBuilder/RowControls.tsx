import { ActionIcon, Checkbox, Menu } from '@mantine/core';
import { filledFills } from '../../../theme/mantineTheme';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import { VAL_TYPES } from '../condValue';
import type { GroupNode } from '../filterTree';
import type { FilterNode, ValType } from '@shared/types';

/**
 * The "include" checkbox on a row or nested group. Unchecking leaves the node
 * on screen and editable but out of the printed filter (W13 §3), which is how
 * a user tries the query without one condition and gets it back unchanged.
 */
export function IncludeBox({
  node,
  label,
  readOnly,
  onToggle,
  describedBy,
}: {
  node: FilterNode;
  label: string;
  readOnly: boolean;
  onToggle: () => void;
  describedBy: string | undefined;
}) {
  return (
    <Checkbox
      size="xs"
      aria-label={label}
      aria-describedby={describedBy}
      checked={!node.disabled}
      disabled={readOnly}
      onChange={onToggle}
      style={{ flexShrink: 0 }}
    />
  );
}

/** AND/OR/NOR segmented control shared by every group header (root + nested). */
export function LogicPicker({
  value,
  onChange,
  disabled,
}: {
  value: GroupNode['logic'];
  onChange: (v: GroupNode['logic']) => void;
  disabled?: boolean;
}) {
  const T = themeVars;
  return (
    <div
      role="radiogroup"
      aria-label="Group logic"
      style={{
        display: 'flex',
        borderRadius: T.rs,
        overflow: 'hidden',
        border: `1px solid ${T.border}`,
      }}
    >
      {(['$and', '$or', '$nor'] as const).map((v, i) => {
        const active = value === v;
        const label = v === '$and' ? 'AND' : v === '$or' ? 'OR' : 'NOR';
        return (
          <button
            key={v}
            type="button"
            role="radio"
            aria-checked={active}
            disabled={disabled}
            onClick={() => onChange(v)}
            style={{
              padding: '2px 9px',
              fontSize: T.fsXs,
              fontWeight: 700,
              letterSpacing: 0.3,
              cursor: disabled ? 'default' : 'pointer',
              background: active ? filledFills.violet.bg : 'transparent',
              color: active ? T.accentText : T.textMuted,
              border: 'none',
              borderRight: i < 2 ? `1px solid ${T.border}` : 'none',
              opacity: disabled ? 0.6 : 1,
            }}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The row-level "⋮" menu: Insert condition above / below / Move up / Move
 * down / Convert to raw clause (cond rows only) / Wrap in group / Negate (NOT)
 * / Duplicate.
 *
 * A condition's Remove is the last item: it has no delete button of its own, so
 * the strip beside the operator stays one icon wide (a raw clause keeps its ✕). Move up/down live here
 * instead of as two more icons on every row: a `Menu.Item` is
 * keyboard-reachable, so reorder is never drag-only. At the ends the item is
 * disabled rather than hidden, so the menu doesn't change shape row to row.
 *
 * A condition whose value area has no type chip (a switch, or null) offers
 * its value type here, so no type is a dead end.
 */
export function RowMenu({
  onConvertToRaw,
  onWrap,
  onNegate,
  onInsert,
  onDuplicate,
  onRemove,
  valueType,
  onMove,
  canMoveUp,
  canMoveDown,
  disabled,
  ariaLabel,
  rowKey,
}: {
  onConvertToRaw?: () => void;
  onWrap: () => void;
  onNegate: () => void;
  /** Adds a blank condition beside this row: `0` above it, `1` below. */
  onInsert: (offset: 0 | 1) => void;
  onDuplicate: () => void;
  /** Takes the row out of the filter; one undo step brings it back. */
  onRemove?: () => void;
  /** The row's value type and how to change it, for a row with no type chip. */
  valueType?: { current: ValType; onChange: (vt: ValType) => void };
  onMove: (delta: number) => void;
  canMoveUp: boolean;
  canMoveDown: boolean;
  disabled?: boolean;
  ariaLabel: string;
  /** `pathKey(path)`, so a move can put focus back on the row that moved. */
  rowKey: string;
}) {
  return (
    <Menu position="bottom-end" shadow="md" width={190}>
      <Menu.Target>
        <ActionIcon
          variant="subtle"
          color="gray"
          size="sm"
          aria-label={ariaLabel}
          disabled={disabled}
          data-row-menu={rowKey}
        >
          {I.more}
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item onClick={() => onInsert(0)}>Insert condition above</Menu.Item>
        <Menu.Item onClick={() => onInsert(1)}>Insert condition below</Menu.Item>
        <Menu.Item disabled={!canMoveUp} onClick={() => onMove(-1)}>
          Move up
        </Menu.Item>
        <Menu.Item disabled={!canMoveDown} onClick={() => onMove(1)}>
          Move down
        </Menu.Item>
        {onConvertToRaw && <Menu.Item onClick={onConvertToRaw}>Convert to raw clause</Menu.Item>}
        <Menu.Item onClick={onWrap}>Wrap in group</Menu.Item>
        <Menu.Item onClick={onNegate}>Negate (NOT)</Menu.Item>
        <Menu.Item onClick={onDuplicate}>Duplicate</Menu.Item>
        {valueType && (
          <Menu.Sub>
            <Menu.Sub.Target>
              <Menu.Sub.Item>Value type</Menu.Sub.Item>
            </Menu.Sub.Target>
            <Menu.Sub.Dropdown>
              {VAL_TYPES.map((vt) => (
                <Menu.Item
                  key={vt}
                  aria-current={vt === valueType.current ? 'true' : undefined}
                  fw={vt === valueType.current ? 700 : undefined}
                  onClick={() => valueType.onChange(vt)}
                >
                  {vt}
                </Menu.Item>
              ))}
            </Menu.Sub.Dropdown>
          </Menu.Sub>
        )}
        {onRemove && (
          <Menu.Item color="red" onClick={onRemove}>
            Remove
          </Menu.Item>
        )}
      </Menu.Dropdown>
    </Menu>
  );
}
