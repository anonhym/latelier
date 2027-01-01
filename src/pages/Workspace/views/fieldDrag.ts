import { DRAGGED_FIELDS_MIME, type DraggedField } from '../builder';

/**
 * Starts a drag of several fields. They travel under a type of their own, so a
 * target that takes one field (Sort) does not light up for them. The browser
 * would draw only the row under the pointer, so the drag carries its count.
 */
export function startFieldsDrag(dt: DataTransfer, fields: readonly DraggedField[]): void {
  dt.setData(DRAGGED_FIELDS_MIME, JSON.stringify(fields));
  dt.setData(
    'text/plain',
    fields.map(({ value }) => (typeof value === 'string' ? value : JSON.stringify(value))).join('\n'),
  );
  const badge = document.createElement('div');
  badge.textContent = `${fields.length} fields`;
  badge.style.cssText =
    'position:fixed;top:-100px;left:0;padding:4px 10px;font-size:var(--atelier-fs-sm);font-weight:600;' +
    'color:#fff;background:var(--atelier-accent);border-radius:var(--atelier-radius-xs)';
  document.body.append(badge);
  dt.setDragImage(badge, -12, -4);
  // The browser takes its picture once this handler returns.
  setTimeout(() => badge.remove(), 0);
}
