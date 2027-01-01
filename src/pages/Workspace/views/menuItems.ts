import type { ContextMenuItem } from '../../../components/ContextMenu';
import { copyToClipboard } from '../../../utils/clipboard';
import { withFieldPath, type CopySource } from '../../../utils/copyOrigin';
import { formatDocsForCopy, type CopyFormat } from '../../../utils/copyFormat';
import { isRecord, valueToClipboardText } from '../../../utils/displayValue';
import { nodeFromDragged, type DraggedField } from '../builder';
import { pathRefusal } from '../literalField';
import { anyOf, type FilterNode } from '../filterTree';
import { getDocIdCopyText } from './docId';

export interface FieldMenuInput {
  fieldPath: string;
  /** `DraggedField.segments`: set when a name holds a dot. */
  segments?: string[];
  value: unknown;
  /** Gates Copy value and Add to filter; Copy field path always renders. */
  hasValue: boolean;
  /** Every selected field, when the menu's row is one of several selected. */
  selected?: DraggedField[];
  isReadOnly?: boolean;
  /** Add to filter disables up front when the filter bar's text doesn't parse. */
  filterBarValid: boolean;
  onAddToFilter: (node: FilterNode) => Promise<void>;
  /** Where Copy value copies from, so a later paste on another Connection can warn. */
  origin?: CopySource;
}

/** Copy value / Copy field path / Add to filter — shared by the cell, field and header menus' field half. */
export function fieldMenuItems({
  fieldPath,
  segments,
  value,
  hasValue,
  selected,
  isReadOnly,
  filterBarValid,
  onAddToFilter,
  origin,
}: FieldMenuInput): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  if (hasValue) {
    items.push({
      kind: 'item',
      label: 'Copy value',
      onClick: () => void copyToClipboard(valueToClipboardText(value), 'Value copied to the clipboard.', withFieldPath(origin, fieldPath)),
    });
  }
  items.push({
    kind: 'item',
    label: 'Copy field path',
    onClick: () => void copyToClipboard(fieldPath, 'Field name copied to the clipboard.'),
  });
  if (!isReadOnly && hasValue) {
    items.push({
      kind: 'item',
      label: 'Add to filter',
      disabled: !filterBarValid,
      disabledTitle: "The filter bar's text isn't valid JSON",
      onClick: () => void onAddToFilter(nodeFromDragged({ field: fieldPath, value, segments })),
    });
    if (selected) {
      items.push({
        kind: 'item',
        label: `Add ${selected.length} fields to filter as OR group`,
        disabled: !filterBarValid,
        disabledTitle: "The filter bar's text isn't valid JSON",
        onClick: () => void onAddToFilter(anyOf(selected.map(nodeFromDragged))),
      });
    }
  }
  return items;
}

export interface DocMenuInput {
  doc: unknown;
  copyFormat: CopyFormat;
  onEdit: (doc: unknown) => void;
  /** Omitted for read-only providers. */
  onDuplicate?: (doc: unknown) => void;
  onDelete: (doc: unknown) => void;
  /** Omitted where the view has no per-field expansion to drive. */
  onExpandAll?: (doc: unknown) => void;
  onCollapseAll?: (doc: unknown) => void;
  isReadOnly?: boolean;
  /** A view's document can only be looked at: Edit becomes View and the writes go. */
  isView?: boolean;
  /** Where Copy document and Copy _id copy from. */
  origin?: CopySource;
}

/** The document's menu, in the order W06 §8.7 gives. */
export function docMenuItems({
  doc,
  copyFormat,
  onEdit,
  onDuplicate,
  onDelete,
  onExpandAll,
  onCollapseAll,
  isReadOnly,
  isView,
  origin,
}: DocMenuInput): ContextMenuItem[] {
  const hasId = isRecord(doc) && doc._id !== undefined && doc._id !== null;
  const items: ContextMenuItem[] = [
    {
      kind: 'item',
      label: 'Copy document',
      onClick: () =>
        void copyToClipboard(formatDocsForCopy([doc], copyFormat), 'Document copied to the clipboard.', origin),
    },
  ];
  if (hasId) {
    items.push({
      kind: 'item',
      label: 'Copy _id',
      onClick: () =>
        void copyToClipboard(getDocIdCopyText(doc, copyFormat), 'Document id copied to the clipboard.', withFieldPath(origin, '_id')),
    });
  }
  items.push({
    kind: 'item',
    label: isView ? 'View document' : 'Edit document',
    onClick: () => onEdit(doc),
  });
  if (!isReadOnly && !isView && onDuplicate) {
    items.push({ kind: 'item', label: 'Duplicate document', onClick: () => onDuplicate(doc) });
  }
  if (onExpandAll) items.push({ kind: 'item', label: 'Expand all', onClick: () => onExpandAll(doc) });
  if (onCollapseAll) items.push({ kind: 'item', label: 'Collapse all', onClick: () => onCollapseAll(doc) });
  if (!isView) {
    items.push({ kind: 'item', label: 'Delete', destructive: true, onClick: () => onDelete(doc) });
  }
  return items;
}

export interface HeaderMenuInput {
  fieldPath: string;
  /** `DraggedField.segments`: set when the name holds a dot. */
  segments?: string[];
  /** The first value the column holds on this page; `Add to filter` needs one. */
  sampleValue: unknown;
  hasSample: boolean;
  isReadOnly?: boolean;
  filterBarValid: boolean;
  onAddToFilter: (node: FilterNode) => Promise<void>;
  /** Omitted where the table cannot sort (a snapshot, a computed column). */
  onSort?: (dir: 1 | -1) => void;
  onHide: () => void;
}

/** The column header's menu: Copy field path, Sort ascending/descending, Hide column, Add to filter. */
export function headerMenuItems({
  fieldPath,
  segments,
  sampleValue,
  hasSample,
  isReadOnly,
  filterBarValid,
  onAddToFilter,
  onSort,
  onHide,
}: HeaderMenuInput): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    {
      kind: 'item',
      label: 'Copy field path',
      onClick: () => void copyToClipboard(fieldPath, 'Field name copied to the clipboard.'),
    },
  ];
  if (onSort) {
    const refused = pathRefusal('sort', fieldPath, segments);
    const off = { disabled: refused !== undefined, disabledTitle: refused };
    items.push(
      { kind: 'item', label: 'Sort ascending', ...off, onClick: () => onSort(1) },
      { kind: 'item', label: 'Sort descending', ...off, onClick: () => onSort(-1) },
    );
  }
  const hideRefused = pathRefusal('hide', fieldPath, segments);
  items.push({
    kind: 'item',
    label: 'Hide column',
    disabled: hideRefused !== undefined,
    disabledTitle: hideRefused,
    onClick: onHide,
  });
  if (!isReadOnly && hasSample) {
    items.push({
      kind: 'item',
      label: 'Add to filter',
      disabled: !filterBarValid,
      disabledTitle: "The filter bar's text isn't valid JSON",
      onClick: () => void onAddToFilter(nodeFromDragged({ field: fieldPath, value: sampleValue, segments })),
    });
  }
  return items;
}
