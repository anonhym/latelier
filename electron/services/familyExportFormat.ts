import { z } from 'zod';
import type { FamilySettings } from '@shared/types';
import { ValidationError } from '../errors.ts';
import { EXPORT_FORMAT as CONNECTION_EXPORT_FORMAT } from './connectionExportFormat.ts';
import { noteKey } from './effectiveNotes.ts';
import { ruleKey, rowSummaryKey } from './effectiveRules.ts';
import { noteTargetProblem, noteTextProblem, normalizeNoteText } from './noteText.ts';
import { rowSummaryFieldsProblem } from './rowSummaryValidate.ts';

/**
 * The Family Export file (X24): pure writing, parsing and validation. It
 * carries a Family's shared Reference Rules, Row Summaries and reviewed Notes
 * and nothing else, so there are no ids, timestamps per item, Connections or
 * secrets. Version 1 files, which have no Notes, still read.
 */

export const FAMILY_EXPORT_FORMAT = 'latelier-family-export';
export const FAMILY_EXPORT_VERSION = 2;
export const FAMILY_EXPORT_MAX_BYTES = 5 * 1024 * 1024;
export const FAMILY_FILE_SUFFIX = '.latelier-family.json';

export interface FamilyExportRule {
  sourceDb: string;
  sourceCollection: string;
  sourceField: string;
  targetDb: string;
  targetCollection: string;
  targetField: string;
  projection: string[];
  displayTemplate?: string;
  enabled: boolean;
}

export interface FamilyExportRowSummary {
  dbName: string;
  collection: string;
  fields: string[];
}

/** A shared Note: its target (an absent `collection` or `field` means "not this level") and its text. */
export interface FamilyExportNote {
  dbName: string;
  collection?: string;
  field?: string;
  text: string;
}

export interface FamilyExportFile {
  format: typeof FAMILY_EXPORT_FORMAT;
  version: 1 | 2;
  exportedAt: string;
  familyName: string;
  referenceRules: FamilyExportRule[];
  rowSummaries: FamilyExportRowSummary[];
  /** Always present once parsed: empty for a version 1 file. */
  notes: FamilyExportNote[];
}

// The rule handlers enforce the same bounds on what they save, so a saved rule always fits a file this reads back.
export const MAX_NAME = 255;
const MAX_ITEMS = 5000;
export const MAX_TEMPLATE = 2000;
export const MAX_PATHS = 200;

const Name = z.string().min(1).max(MAX_NAME);

/**
 * Why a rule's target field cannot be used as a filter key, or null when it can.
 * The field becomes the key of a Mongo filter, so a `$`-led segment would turn
 * a chip click into an operator query (`$where` runs server-side script) built
 * from document data, and an empty segment is a path Mongo rejects.
 */
export function targetFieldProblem(field: string): string | null {
  for (const segment of field.split('.')) {
    if (segment === '') return 'target field has an empty path segment';
    if (segment.startsWith('$')) return 'target field cannot start a path segment with "$"';
  }
  return null;
}

export const TargetField = Name.superRefine((field, ctx) => {
  const problem = targetFieldProblem(field);
  if (problem !== null) ctx.addIssue({ code: 'custom', message: problem });
});
const Paths = z.array(z.string().max(MAX_NAME)).max(MAX_PATHS);
// A rule's projection is cleaned as the rule service cleans its own input (trimmed, no blanks, no repeats, order kept), so a hand-edited file cannot store a path Mongo rejects.
const Projection = Paths.transform((paths) => Array.from(new Set(paths.map((p) => p.trim()).filter((p) => p.length > 0))));

const RuleSchema = z.strictObject({
  sourceDb: Name,
  sourceCollection: Name,
  sourceField: Name,
  targetDb: Name,
  targetCollection: Name,
  targetField: TargetField,
  projection: Projection,
  // A blank template is no template, as the rule service stores it.
  displayTemplate: z
    .string()
    .max(MAX_TEMPLATE)
    .optional()
    .transform((t) => (t === undefined || t.trim() === '' ? undefined : t)),
  enabled: z.boolean(),
});

const RowSummarySchema = z.strictObject({
  dbName: Name,
  collection: Name,
  fields: Paths,
});

// Text and target limits are checked after parsing with the same functions every Note writer uses, so one place says what a Note is.
const NoteSchema = z.strictObject({
  dbName: z.string(),
  collection: z.string().optional(),
  field: z.string().optional(),
  text: z.string(),
});

const FileSchemaV1 = z.strictObject({
  format: z.literal(FAMILY_EXPORT_FORMAT),
  version: z.literal(1),
  exportedAt: z.string().min(1).max(64),
  familyName: z.string().trim().min(1).max(80),
  referenceRules: z.array(RuleSchema).max(MAX_ITEMS),
  rowSummaries: z.array(RowSummarySchema).max(MAX_ITEMS),
});

const FileSchemaV2 = FileSchemaV1.extend({
  version: z.literal(2),
  notes: z.array(NoteSchema).max(MAX_ITEMS),
});

const NOT_A_FAMILY_EXPORT = "This file isn't a L'Atelier Family Export.";
const CONNECTION_EXPORT_MESSAGE =
  'This is a Connection Export. Use Import in the Connections table.';
const NEWER_VERSION_MESSAGE =
  "This file was made by a newer version of L'Atelier. Update to apply it.";
const UNKNOWN_VERSION_MESSAGE = "This Family Export has a version L'Atelier doesn't know.";

/** `name` as a file name stem: path separators and other characters a file system refuses become `-`. */
export function familyFileName(name: string): string {
  const stem = Array.from(name, (ch) => (ch.charCodeAt(0) < 0x20 ? '-' : ch))
    .join('')
    .replace(/[\\/:*?"<>|]/g, '-')
    .trim()
    .replace(/^\.+/, '');
  return `${stem === '' ? 'family' : stem}${FAMILY_FILE_SUFFIX}`;
}

/** The file text for a Family's shared settings. Items are in key order, so the same settings write the same bytes. */
export function writeFamilyExport(input: {
  familyName: string;
  settings: FamilySettings;
  now: Date;
}): string {
  const referenceRules: FamilyExportRule[] = input.settings.rules
    .map((r) => {
      const rule: FamilyExportRule = {
        sourceDb: r.sourceDb,
        sourceCollection: r.sourceCollection,
        sourceField: r.sourceField,
        targetDb: r.targetDb,
        targetCollection: r.targetCollection,
        targetField: r.targetField,
        projection: [...r.projection],
        enabled: r.enabled,
      };
      if (r.displayTemplate !== undefined) rule.displayTemplate = r.displayTemplate;
      return rule;
    })
    .sort((a, b) => ruleKey(a).localeCompare(ruleKey(b)));
  const rowSummaries: FamilyExportRowSummary[] = input.settings.rowSummaries
    .map((s) => ({ dbName: s.dbName, collection: s.collection, fields: [...s.fields] }))
    .sort((a, b) => rowSummaryKey(a).localeCompare(rowSummaryKey(b)));
  // Only what the user has seen and a Family shares: an Unreviewed Note is an Agent's draft, and a hidden row is a Connection's Override.
  const notes: FamilyExportNote[] = input.settings.notes
    .filter((n) => n.reviewed && !n.hidden)
    .sort((a, b) => noteKey(a).localeCompare(noteKey(b)))
    .map((n) => {
      const note: FamilyExportNote = { dbName: n.dbName, text: n.text };
      if (n.collection !== '') note.collection = n.collection;
      if (n.field !== '') note.field = n.field;
      return note;
    });
  const file: FamilyExportFile = {
    format: FAMILY_EXPORT_FORMAT,
    version: FAMILY_EXPORT_VERSION,
    exportedAt: input.now.toISOString(),
    familyName: input.familyName,
    referenceRules,
    rowSummaries,
    notes,
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

/**
 * Reads a Family Export. Throws `ValidationError` with a reason for anything
 * else: malformed JSON, a Connection Export, a version it doesn't know,
 * unknown or missing fields, a repeated natural key, a Row Summary outside
 * X23's limits, or a file over 5 MB.
 */
export function parseFamilyExport(text: string): FamilyExportFile {
  if (Buffer.byteLength(text) > FAMILY_EXPORT_MAX_BYTES) {
    throw new ValidationError(
      `This file is too large to apply (${FAMILY_EXPORT_MAX_BYTES / 1024 / 1024} MB limit).`,
    );
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ValidationError("This isn't a JSON file.");
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ValidationError(NOT_A_FAMILY_EXPORT);
  }
  const head = value as { format?: unknown; version?: unknown };
  if (head.format === CONNECTION_EXPORT_FORMAT) throw new ValidationError(CONNECTION_EXPORT_MESSAGE);
  if (head.format !== FAMILY_EXPORT_FORMAT) throw new ValidationError(NOT_A_FAMILY_EXPORT);
  if (head.version !== 1 && head.version !== FAMILY_EXPORT_VERSION) {
    throw new ValidationError(
      typeof head.version === 'number' && head.version > FAMILY_EXPORT_VERSION
        ? NEWER_VERSION_MESSAGE
        : UNKNOWN_VERSION_MESSAGE,
    );
  }
  const parsed = (head.version === 1 ? FileSchemaV1 : FileSchemaV2).safeParse(value);
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    const where = issue.path.length > 0 ? ` at ${issue.path.join('.')}` : '';
    throw new ValidationError(`This Family Export is damaged${where}: ${issue.message}.`);
  }
  const data = parsed.data;
  // A Note's text is stored trimmed, so it is compared and written trimmed.
  const notes = ('notes' in data ? data.notes : []).map((n) => ({ ...n, text: normalizeNoteText(n.text) }));
  const file: FamilyExportFile = { ...data, notes };
  assertNoDuplicates(file.referenceRules.map(ruleKey), 'reference rule');
  assertNoDuplicates(file.rowSummaries.map(rowSummaryKey), 'row summary');
  assertNoDuplicates(
    file.notes.map((n) => noteKey({ dbName: n.dbName, collection: n.collection ?? '', field: n.field ?? '' })),
    'note',
  );
  for (const s of file.rowSummaries) {
    const problem = rowSummaryFieldsProblem(s.fields);
    if (problem !== null) {
      throw new ValidationError(`This Family Export is damaged: ${s.dbName}.${s.collection}: ${problem}.`);
    }
  }
  for (const n of file.notes) {
    // The problem never quotes the Note's text or names, so it is safe to show.
    const problem = noteTextProblem(n.text) ?? noteTargetProblem(n);
    if (problem !== null) throw new ValidationError(`This Family Export is damaged in its notes: ${problem}.`);
  }
  return file;
}

function assertNoDuplicates(keys: string[], what: string): void {
  const seen = new Set<string>();
  for (const key of keys) {
    if (seen.has(key)) {
      throw new ValidationError(`This Family Export is damaged: the same ${what} appears twice (${key}).`);
    }
    seen.add(key);
  }
}
