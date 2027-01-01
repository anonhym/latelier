import { themeVars } from '../../../theme/themeVars';
import type { GroupWithTarget } from './rowDrop';

/**
 * Laid over the bottom of a row only while a field is dragged over it. It is
 * absolutely positioned rather than in flow: a strip that pushed the rows and
 * group strips below it down would move them back up the moment the pointer
 * left, so a drop aimed at one of them could land a row or a group off. Like the groups'
 * "Drop a field here" strips, it is `aria-hidden` and a drop target only:
 * from the keyboard, the row menu's Wrap in group and then the new group's
 * Add condition get to the same tree.
 */
export function GroupWithStrip({ target, rowKey, what }: { target: GroupWithTarget; rowKey: string; what: string }) {
  const T = themeVars;
  if (!target.visible) return null;
  return (
    <div
      aria-hidden
      data-group-with={rowKey}
      onDragOver={target.onDragOver}
      onDrop={target.onDrop}
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        bottom: 0,
        // Never the whole row: its top half stays the replace/merge target.
        height: '45%',
        maxHeight: 28,
        zIndex: 1,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        overflow: 'hidden',
        whiteSpace: 'nowrap',
        fontSize: T.fsXs,
        borderRadius: T.rs,
        border: `1px dashed ${T.accent}`,
        background: target.isActive ? T.accentSoft : T.bg,
        color: target.isActive ? T.accentInk : T.textMuted,
        transition: 'background 120ms, color 120ms',
      }}
    >
      Drop here to make an {target.logic === '$or' ? 'OR' : 'AND'} group with this {what}
    </div>
  );
}
