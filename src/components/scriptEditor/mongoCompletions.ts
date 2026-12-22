import {
  CompletionContext,
  type Completion,
  type CompletionResult,
  type CompletionSource,
} from '@codemirror/autocomplete';
import { javascriptLanguage } from '@codemirror/lang-javascript';
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import { EditorState, type Extension } from '@codemirror/state';
import type { SyntaxNode } from '@lezer/common';
import { recentValuesSource, sampleSchemaSource, sampleValuesSource } from '../../features/fieldSuggestions/sources';
import { isPlainKey } from '../../features/fieldSuggestions/stageFieldPositions';
import { stagesInPipelineText } from '../../features/fieldSuggestions/stageShape';
import type { FieldSuggestion, SuggestionContext } from '../../features/fieldSuggestions/types';
import { normalizeSamplePath } from '../../utils/notePath';
import { logFailure } from '../../utils/rendererLog';
import type { Resolved } from './callChain';
import { caretContext, type CaretContext } from './caretContext';
import { GLOBALS, signatureOf, SURFACE, surfaceEntry, type SurfaceEntry } from './scriptSurface';
import { fieldToCompletion, operatorOptions, stageBodyCompletionSource } from './stageBodyCompletions';

const IDENTIFIER = /^[\w$]*$/;
const KEY = /^[\w$.]*$/;
const QUOTED = /^[^"'\n]*$/;

/** How long a completion may wait for a long script to finish parsing. */
const PARSE_BUDGET_MS = 50;

const methodCompletion = (entry: SurfaceEntry): Completion => ({
  label: entry.name,
  type: 'method',
  info: `${signatureOf(entry)}\n${entry.summary}`,
});

const METHOD_COMPLETIONS = {
  db: SURFACE.db.map(methodCompletion),
  admin: SURFACE.admin.map(methodCompletion),
  collection: SURFACE.collection.map(methodCompletion),
  cursor: SURFACE.cursor.map(methodCompletion),
} as const;

const GLOBAL_COMPLETIONS: readonly Completion[] = GLOBALS.map((g) => ({ label: g.name, type: g.type, info: g.summary }));

/** What goes beside `$each`. The operator catalog holds none of them: they are not operators of their own. */
const MODIFIER_COMPLETIONS: readonly Completion[] = [
  { label: '$each', type: 'keyword', info: 'Add each value of an array.' },
  { label: '$position', type: 'keyword', info: 'Where in the array to add them.' },
  { label: '$slice', type: 'keyword', info: 'Keep only this many elements.' },
  { label: '$sort', type: 'keyword', info: 'Sort the array afterwards.' },
];

export interface MongoCompletionOpts {
  /**
   * Reads the latest collection-name list. Called on every completion attempt,
   * so keep it cheap.
   */
  getCollections: () => readonly string[];
  /**
   * Reads the latest connection/db context for field names. Returning null
   * offers none (e.g., when the tab has no active connection yet).
   */
  getFieldContext?: () => { connectionId: string; dbName: string } | null;
}

/**
 * The completion source of the script editor (W19 §4). `caretContext` says
 * what the caret is in; where it finds nothing it knows, a `$` word gets the
 * whole operator catalog and any other word the script's globals. Returning
 * null lets the default JS source handle keywords and local names.
 */
export function mongoCompletionSource(opts: MongoCompletionOpts): CompletionSource {
  return (ctx: CompletionContext): CompletionResult | Promise<CompletionResult | null> | null => {
    const tree = ensureSyntaxTree(ctx.state, ctx.pos, PARSE_BUDGET_MS) ?? syntaxTree(ctx.state);
    const node = tree.resolveInner(ctx.pos, -1);
    if (COMMENTS.has(node.name)) return null;
    const at = caretContext(tree, ctx.state.doc.toString(), ctx.pos);
    if (at?.kind === 'member') return memberCompletions(at.on, at.from, opts);
    const known = at === null ? null : contextCompletions(at, ctx, opts);
    if (known === null) return wordCompletions(ctx, node);
    return known.then(
      (result) => result ?? (at?.kind === 'body' ? wordCompletions(ctx, node) : null),
      (err: unknown) => {
        logFailure('completing a script', err);
        return null;
      },
    );
  };
}

const COMMENTS: ReadonlySet<string> = new Set(['LineComment', 'BlockComment']);
/** Text, where neither a global nor an operator belongs. */
const LITERALS: ReadonlySet<string> = new Set(['String', 'TemplateString', 'RegExp']);

function wordCompletions(
  ctx: CompletionContext,
  node: SyntaxNode,
): CompletionResult | Promise<CompletionResult> | null {
  const word = ctx.matchBefore(/[\w$]+/);
  const isKey = node.name === 'String' && node.parent?.name === 'Property' && node.prevSibling === null;
  if (word?.text.startsWith('$') && (isKey || !LITERALS.has(node.name))) {
    return operatorOptions().then((options) => ({ from: word.from, options, validFor: IDENTIFIER }));
  }
  if (LITERALS.has(node.name) || (word === null && !ctx.explicit)) return null;
  const from = word?.from ?? ctx.pos;
  // A member of something unknown, or a number.
  if (/[.\d]/.test(ctx.state.sliceDoc(Math.max(0, from - 1), from) + (word?.text[0] ?? ''))) return null;
  return { from, options: GLOBAL_COMPLETIONS, validFor: IDENTIFIER };
}

function memberCompletions(on: Resolved, from: number, opts: MongoCompletionOpts): CompletionResult | null {
  if (on.type === 'value') return null;
  const methods = METHOD_COMPLETIONS[on.type];
  // Only this database's collection names are known.
  const here = on.dbName === undefined || on.dbName === opts.getFieldContext?.()?.dbName;
  const options =
    on.type === 'db' && here ? [...opts.getCollections().map(collectionCompletion), ...methods] : methods;
  return { from, options, validFor: IDENTIFIER };
}

function collectionCompletion(name: string): Completion {
  // `db.my-logs` does not parse, and `db.stats` is the method.
  const direct = isPlainKey(name) && surfaceEntry('db', name) === undefined;
  return {
    label: name,
    type: 'class',
    boost: 1,
    ...(direct ? {} : { apply: `getCollection(${JSON.stringify(name)})` }),
  };
}

function contextCompletions(
  at: Exclude<CaretContext, { kind: 'member' }>,
  ctx: CompletionContext,
  opts: MongoCompletionOpts,
): Promise<CompletionResult | null> | null {
  switch (at.kind) {
    case 'body': {
      const suggestionCtx = suggestionContext(at.on, opts);
      return suggestionCtx === null ? null : bodyCompletions(at, suggestionCtx, ctx);
    }
    case 'stage':
    case 'update':
      return operatorOptions(at.kind).then((options) => keyResult(at, options));
    case 'modifier':
      return Promise.resolve(keyResult(at, MODIFIER_COMPLETIONS));
    case 'option':
      return Promise.resolve(keyResult(at, at.names.map((name) => ({ label: name, type: 'property' }))));
    case 'field': {
      const suggestionCtx = suggestionContext(at.on, opts);
      if (suggestionCtx === null) return Promise.resolve(null);
      return fieldsOf(suggestionCtx).then((fields) => {
        const offered = at.under === undefined ? fields : childFields(fields, at.under);
        return keyResult(at, offered.map((field) => fieldToCompletion(field, at.quoted)));
      });
    }
  }
}

function keyResult(at: { from: number; quoted: boolean }, options: readonly Completion[]): CompletionResult {
  return { from: at.from, options, validFor: at.quoted ? QUOTED : KEY };
}

/** Which collection's fields to offer. Null when the script only decides that as it runs. */
function suggestionContext(on: Resolved, opts: MongoCompletionOpts): SuggestionContext | null {
  const context = opts.getFieldContext?.();
  if (!context || on.collection === undefined || on.dbName === null) return null;
  return { connectionId: context.connectionId, dbName: on.dbName ?? context.dbName, collection: on.collection };
}

async function fieldsOf(ctx: SuggestionContext): Promise<FieldSuggestion[]> {
  return (await sampleSchemaSource(ctx)).filter((s): s is FieldSuggestion => s.kind === 'field');
}

/** The fields directly below `under`, by their own name, once each. The sample lists every level. */
function childFields(fields: readonly FieldSuggestion[], under: readonly string[]): FieldSuggestion[] {
  const prefix = under.map((key) => `${key}.`).join('');
  const children = new Map<string, FieldSuggestion>();
  for (const field of fields) {
    const path = normalizeSamplePath(field.path);
    const name = path.slice(prefix.length);
    if (path.startsWith(prefix) && !name.includes('.')) children.set(name, { ...field, path: name });
  }
  return [...children.values()];
}

/** The stage editor's own completions, over the part of the script that reads as a stage body. */
async function bodyCompletions(
  at: Extract<CaretContext, { kind: 'body' }>,
  suggestionCtx: SuggestionContext,
  ctx: CompletionContext,
): Promise<CompletionResult | null> {
  const { doc } = ctx.state;
  const stages = at.earlier === undefined ? [] : stagesInPipelineText(doc.sliceString(at.earlier.from, at.earlier.to));
  const source = stageBodyCompletionSource({
    getContext: () => suggestionCtx,
    getStageOp: () => at.stageOp,
    getStageShape: () => ({ stages, index: stages.length }),
    // Not the validator's enum: reading it is a query of its own.
    valueSources: [recentValuesSource, sampleValuesSource],
  });
  const body = EditorState.create({ doc: doc.sliceString(at.from, at.to) });
  const result = await source(new CompletionContext(body, ctx.pos - at.from, ctx.explicit));
  if (result === null) return null;
  return { ...result, from: result.from + at.from, to: result.to === undefined ? undefined : result.to + at.from };
}

/**
 * CodeMirror extension that registers the Mongo completion source on the
 * JavaScript language. Default JS keyword/scope completions still apply;
 * results are merged by the autocomplete extension.
 */
export function mongoCompletions(opts: MongoCompletionOpts): Extension {
  return javascriptLanguage.data.of({ autocomplete: mongoCompletionSource(opts) });
}
