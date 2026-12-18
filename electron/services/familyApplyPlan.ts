import type {
  FamilyApplyChoice,
  FamilyApplyConflict,
  FamilyApplyPlan,
  FamilyExportItem,
} from '@shared/types';
import { noteKey } from './effectiveNotes.ts';
import { ruleKey, rowSummaryKey } from './effectiveRules.ts';
import type { FamilyExportNote, FamilyExportRowSummary, FamilyExportRule } from './familyExportFormat.ts';

/**
 * Applying a Family Export (X24): which items are new, identical or in
 * conflict, and what an Apply with a set of choices would change. Pure: the
 * service reads the target and writes the result.
 */

/** A Note the target already holds: some cannot be opened, and some are an Agent's, not yet seen by the user. */
export interface ApplyTargetNote extends FamilyExportNote {
  unreadable?: true;
  unreviewed?: true;
}

export interface ApplyItems {
  rules: FamilyExportRule[];
  rowSummaries: FamilyExportRowSummary[];
  notes: ApplyTargetNote[];
}

export const RULE_PREFIX = 'rule:';
export const SUMMARY_PREFIX = 'summary:';
export const NOTE_PREFIX = 'note:';

/** The key a rule's resolution is filed under; it cannot collide with a Row Summary's. */
export function ruleItemKey(rule: Pick<FamilyExportRule, 'sourceDb' | 'sourceCollection' | 'sourceField'>): string {
  return `${RULE_PREFIX}${ruleKey(rule)}`;
}

export function summaryItemKey(summary: Pick<FamilyExportRowSummary, 'dbName' | 'collection'>): string {
  return `${SUMMARY_PREFIX}${rowSummaryKey(summary)}`;
}

function keyOfNote(note: Pick<FamilyExportNote, 'dbName' | 'collection' | 'field'>): string {
  return noteKey({ dbName: note.dbName, collection: note.collection ?? '', field: note.field ?? '' });
}

export function noteItemKey(note: Pick<FamilyExportNote, 'dbName' | 'collection' | 'field'>): string {
  return `${NOTE_PREFIX}${keyOfNote(note)}`;
}

export function describeRule(rule: FamilyExportRule): FamilyExportItem {
  const projection = rule.projection.length > 0 ? ` [${rule.projection.join(', ')}]` : '';
  const template = rule.displayTemplate === undefined ? '' : ` as ${rule.displayTemplate}`;
  const off = rule.enabled ? '' : ' (off)';
  return {
    key: ruleItemKey(rule),
    kind: 'rule',
    dbName: rule.sourceDb,
    collection: rule.sourceCollection,
    field: rule.sourceField,
    detail: `${rule.targetDb}.${rule.targetCollection}.${rule.targetField}${projection}${template}${off}`,
  };
}

export function describeSummary(summary: FamilyExportRowSummary): FamilyExportItem {
  return {
    key: summaryItemKey(summary),
    kind: 'rowSummary',
    dbName: summary.dbName,
    collection: summary.collection,
    detail: summary.fields.join(', '),
  };
}

export const UNREADABLE_NOTE_DETAIL = 'current note cannot be read';

/** A Note's text is the whole of what a conflict shows, as plain text; one that cannot be opened says so. */
export function describeNote(note: ApplyTargetNote): FamilyExportItem {
  const item: FamilyExportItem = {
    key: noteItemKey(note),
    kind: 'note',
    dbName: note.dbName,
    collection: note.collection ?? '',
    detail: note.unreadable ? UNREADABLE_NOTE_DETAIL : note.text,
  };
  if (note.field !== undefined && note.field !== '') item.field = note.field;
  return item;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

export function sameRule(a: FamilyExportRule, b: FamilyExportRule): boolean {
  return (
    a.targetDb === b.targetDb &&
    a.targetCollection === b.targetCollection &&
    a.targetField === b.targetField &&
    sameList(a.projection, b.projection) &&
    a.displayTemplate === b.displayTemplate &&
    a.enabled === b.enabled
  );
}

export function sameSummary(a: FamilyExportRowSummary, b: FamilyExportRowSummary): boolean {
  return sameList(a.fields, b.fields);
}

/** The target's Note already is the file's: readable, equal in text. An Unreviewed one is not, since applying marks it seen. */
export function sameNote(current: ApplyTargetNote, incoming: FamilyExportNote): boolean {
  return current.unreadable !== true && current.unreviewed !== true && current.text === incoming.text;
}

interface Classified {
  added: { rules: FamilyExportRule[]; rowSummaries: FamilyExportRowSummary[]; notes: FamilyExportNote[] };
  unchanged: number;
  unchangedItems: FamilyExportItem[];
  conflicts: {
    rules: { current: FamilyExportRule; incoming: FamilyExportRule }[];
    rowSummaries: { current: FamilyExportRowSummary; incoming: FamilyExportRowSummary }[];
    notes: { current: ApplyTargetNote; incoming: FamilyExportNote }[];
  };
}

function classify(file: ApplyItems, target: ApplyItems): Classified {
  const targetRules = new Map(target.rules.map((r) => [ruleKey(r), r]));
  const targetSummaries = new Map(target.rowSummaries.map((s) => [rowSummaryKey(s), s]));
  const targetNotes = new Map(target.notes.map((n) => [keyOfNote(n), n]));
  const out: Classified = {
    added: { rules: [], rowSummaries: [], notes: [] },
    unchanged: 0,
    unchangedItems: [],
    conflicts: { rules: [], rowSummaries: [], notes: [] },
  };
  for (const incoming of file.rules) {
    const current = targetRules.get(ruleKey(incoming));
    if (current === undefined) out.added.rules.push(incoming);
    else if (sameRule(current, incoming)) {
      out.unchanged += 1;
      out.unchangedItems.push(describeRule(incoming));
    } else out.conflicts.rules.push({ current, incoming });
  }
  for (const incoming of file.rowSummaries) {
    const current = targetSummaries.get(rowSummaryKey(incoming));
    if (current === undefined) out.added.rowSummaries.push(incoming);
    else if (sameSummary(current, incoming)) {
      out.unchanged += 1;
      out.unchangedItems.push(describeSummary(incoming));
    } else out.conflicts.rowSummaries.push({ current, incoming });
  }
  for (const incoming of file.notes) {
    const current = targetNotes.get(keyOfNote(incoming));
    // An Unreviewed Note with the file's own text is written again: the user chose this file, so it becomes reviewed.
    if (current === undefined || (current.unreviewed === true && current.text === incoming.text)) {
      out.added.notes.push(incoming);
    }
    else if (sameNote(current, incoming)) {
      out.unchanged += 1;
      out.unchangedItems.push(describeNote(incoming));
    } else out.conflicts.notes.push({ current, incoming });
  }
  return out;
}

/** Sorts a plan's lists by key so the dialog reads in a stable order. */
const byKey = (a: { key: string }, b: { key: string }): number => a.key.localeCompare(b.key);

/** What applying `file` onto `target` would do: items to add, identical ones, and those that differ. */
export function planApply(file: ApplyItems, target: ApplyItems): FamilyApplyPlan {
  const c = classify(file, target);
  const conflicts: FamilyApplyConflict[] = [
    ...c.conflicts.rules.map((x) => ({
      key: ruleItemKey(x.incoming),
      current: describeRule(x.current),
      incoming: describeRule(x.incoming),
    })),
    ...c.conflicts.rowSummaries.map((x) => ({
      key: summaryItemKey(x.incoming),
      current: describeSummary(x.current),
      incoming: describeSummary(x.incoming),
    })),
    ...c.conflicts.notes.map((x) => ({
      key: noteItemKey(x.incoming),
      current: describeNote(x.current),
      incoming: describeNote(x.incoming),
    })),
  ];
  return {
    added: [
      ...c.added.rules.map(describeRule),
      ...c.added.rowSummaries.map(describeSummary),
      ...c.added.notes.map(describeNote),
    ].sort(byKey),
    unchanged: [...c.unchangedItems].sort(byKey),
    conflicts: conflicts.sort(byKey),
  };
}

export interface ApplyDecision {
  /** Items to insert. */
  addRules: FamilyExportRule[];
  addRowSummaries: FamilyExportRowSummary[];
  /** Items that replace the target's row with the same key. */
  replaceRules: FamilyExportRule[];
  replaceRowSummaries: FamilyExportRowSummary[];
  addNotes: FamilyExportNote[];
  replaceNotes: FamilyExportNote[];
  added: number;
  replaced: number;
  kept: number;
  unchanged: number;
}

/**
 * What an Apply changes, given a choice for every conflict. A conflict with no
 * choice is a caller bug and throws: guessing would silently keep or replace
 * somebody's setting. Nothing is ever removed from the target.
 */
export function decideApply(
  file: ApplyItems,
  target: ApplyItems,
  resolutions: ReadonlyMap<string, FamilyApplyChoice>,
): ApplyDecision {
  const c = classify(file, target);
  const decision: ApplyDecision = {
    addRules: c.added.rules,
    addRowSummaries: c.added.rowSummaries,
    replaceRules: [],
    replaceRowSummaries: [],
    addNotes: c.added.notes,
    replaceNotes: [],
    added: c.added.rules.length + c.added.rowSummaries.length + c.added.notes.length,
    replaced: 0,
    kept: 0,
    unchanged: c.unchanged,
  };
  const choose = (key: string): FamilyApplyChoice => {
    const choice = resolutions.get(key);
    if (choice === undefined) throw new Error(`no choice was given for the conflict ${key}`);
    return choice;
  };
  for (const { incoming } of c.conflicts.rules) {
    if (choose(ruleItemKey(incoming)) === 'take') {
      decision.replaceRules.push(incoming);
      decision.replaced += 1;
    } else decision.kept += 1;
  }
  for (const { incoming } of c.conflicts.rowSummaries) {
    if (choose(summaryItemKey(incoming)) === 'take') {
      decision.replaceRowSummaries.push(incoming);
      decision.replaced += 1;
    } else decision.kept += 1;
  }
  for (const { incoming } of c.conflicts.notes) {
    if (choose(noteItemKey(incoming)) === 'take') {
      decision.replaceNotes.push(incoming);
      decision.replaced += 1;
    } else decision.kept += 1;
  }
  return decision;
}
