import { ownGet } from '../../utils/ownProperty';
import type { ReferenceRule } from '@shared/types';
import type { TimeZone } from '../../utils/dateTime';
import { ejsonStringify } from '../../utils/ejson';
import { shownText, toDisplayValue } from '../../utils/displayValue';

/** Unique per push so re-clicking the same ref still stacks. */
export function makeFrameId(rule: ReferenceRule): string {
  return `${rule.id}:${Date.now()}:${Math.random().toString(36).slice(2, 6)}`;
}

/**
 * True when a click should be treated as "already showing this reference"
 * and skipped. Compares by rule id + EJSON-shape equality of the value.
 */
export function isSameReferenceTarget(
  frame: { rule: ReferenceRule; value: unknown; connectionId?: string } | undefined,
  rule: ReferenceRule,
  value: unknown,
  connectionId?: string,
): boolean {
  if (!frame) return false;
  if (frame.rule.id !== rule.id) return false;
  // A shared rule has one id across a Family's members, so the same rule and value on another Connection is another document.
  if (frame.connectionId !== undefined && connectionId !== undefined && frame.connectionId !== connectionId) return false;
  return ejsonStringify(frame.value) === ejsonStringify(value);
}

/**
 * Expand `{field.path}` placeholders in a display template against a resolved
 * (EJSON-encoded) document. Missing paths render as empty,
 * dates in `timeZone`.
 */
export function renderDisplayTemplate(
  template: string,
  doc: Record<string, unknown>,
  timeZone: TimeZone,
): string {
  return template.replace(/\{([^{}]+)\}/g, (_, path: string) => {
    const parts = path.split('.');
    let current: unknown = doc;
    for (const p of parts) {
      if (current === null || typeof current !== 'object') return '';
      current = ownGet(current as Record<string, unknown>, p);
    }
    if (current === null || current === undefined) return '';
    if (typeof current === 'object') {
      // Delegate to toDisplayValue for canonical EJSON sentinels — covers
      // $oid/$date/$numberInt/$numberDouble/$numberLong/$numberDecimal/$regex/
      // $binary uniformly. Plain nested objects/arrays still fall back to
      // JSON since they have no useful one-line form.
      const dv = toDisplayValue(current);
      if (dv.type === 'object' || dv.type === 'array' || dv.type === 'binary') {
        return JSON.stringify(current);
      }
      return shownText(dv, timeZone);
    }
    return String(current);
  });
}
