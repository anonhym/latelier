import type { SyntaxNode, Tree } from '@lezer/common';
import { detectAggGrammar, detectScopePath } from '../../features/fieldSuggestions/aggGrammar';
import { argumentAt, keyOf, resolveChain, type CallArgument, type ReadText, type Resolved } from './callChain';

/** The part of the source a completion replaces, and whether it is already in quotes. */
interface KeySlot {
  from: number;
  quoted: boolean;
}

/** What belongs at the caret of a script (W19 §4). Offsets are into the whole source. */
export type CaretContext =
  /** After a dot, on something known. */
  | { kind: 'member'; on: Resolved; from: number }
  /**
   * In an object the stage editor's rules describe: a filter reads as a
   * `$match` body, a projection as a `$project` one, a stage as itself.
   */
  | { kind: 'body'; on: Resolved; stageOp: string; from: number; to: number; earlier?: { from: number; to: number } }
  /** The name of a pipeline stage. */
  | ({ kind: 'stage' } & KeySlot)
  /** The top of an update document. */
  | ({ kind: 'update' } & KeySlot)
  /** Beside `$each`, in what `$push` or `$addToSet` adds. */
  | ({ kind: 'modifier' } & KeySlot)
  /** A field as a key. `under` is set where a dotted path is not allowed: the keys around it. */
  | ({ kind: 'field'; on: Resolved; under?: string[] } & KeySlot)
  | ({ kind: 'option'; names: readonly string[] } & KeySlot);

/** Options whose own keys are fields. */
const FIELD_KEYED_OPTIONS: ReadonlySet<string> = new Set(['projection', 'sort', 'hint', 'min', 'max']);
const ADDING_OPS: ReadonlySet<string> = new Set(['$push', '$addToSet']);

export function caretContext(tree: Tree, source: string, pos: number): CaretContext | null {
  const read: ReadText = (from, to) => source.slice(from, to);
  const node = tree.resolveInner(pos, -1);
  const member = memberAt(node, pos, read);
  if (member !== null) return member;
  const argument = argumentAt(node, pos, read);
  return argument === null ? null : inArgument(argument, node, source, pos);
}

function memberAt(node: SyntaxNode, pos: number, read: ReadText): CaretContext | null {
  const parent = node.parent;
  if (parent?.name !== 'MemberExpression') return null;
  const afterDot = node.name === '.' || node.name === '?.';
  if (!afterDot && node.name !== 'PropertyName') return null;
  const on = resolveChain(parent.firstChild!, read);
  return on === null ? null : { kind: 'member', on, from: afterDot ? pos : node.from };
}

function inArgument(argument: CallArgument, node: SyntaxNode, source: string, pos: number): CaretContext | null {
  const { call, index, value } = argument;
  if (call?.entry === undefined || value === null) return null;
  const { on, entry } = call;
  switch (entry.params[index]?.replace('?', '')) {
    case 'filter':
      return bodyAt(on, '$match', value, pos);
    case 'projection':
      return bodyAt(on, '$project', value, pos);
    case 'pipeline':
      return inPipeline(on, value, node, source, pos);
    case 'update':
      return value.name === 'ArrayExpression'
        ? inPipeline(on, value, node, source, pos)
        : inUpdate(on, value, source, pos);
    case 'keys': {
      const slot = keySlotIn(value, source, pos);
      return slot?.path.length === 1 ? { kind: 'field', on, ...slot.key } : null;
    }
    case 'document':
    case 'documents':
    case 'replacement':
      return documentField(on, keySlotIn(value, source, pos), 0);
    case 'options':
      return inOptions(on, entry.options, keySlotIn(value, source, pos));
    default:
      return null;
  }
}

function bodyAt(on: Resolved, stageOp: string, value: SyntaxNode, pos: number): CaretContext {
  return { kind: 'body', on, stageOp, from: value.from, to: Math.max(value.to, pos) };
}

/**
 * The key being written at `pos` in the literal `value`, with the keys around
 * it, outermost first; an array reads as `[]` and the key itself as an empty
 * last one. Null where no key goes.
 */
function keySlotIn(value: SyntaxNode, source: string, pos: number): { path: string[]; key: KeySlot } | null {
  const text = source.slice(value.from, Math.max(value.to, pos));
  const caret = pos - value.from;
  const hit = detectAggGrammar(text, caret);
  if (hit?.kind !== 'fieldName') return null;
  const before = text[hit.replaceStart - 1];
  return {
    path: detectScopePath(text, hit.replaceStart),
    key: { from: value.from + hit.replaceStart, quoted: before === '"' || before === "'" },
  };
}

/** A key of a document as it is stored, so each level takes one segment. `skip` drops outer keys that are not fields. */
function documentField(
  on: Resolved,
  slot: ReturnType<typeof keySlotIn>,
  skip: number,
): CaretContext | null {
  if (slot === null) return null;
  const under = slot.path.slice(skip, -1).filter((key) => key !== '[]');
  // Under an operator the keys are its own, not fields.
  return under.some((key) => key.startsWith('$')) ? null : { kind: 'field', on, under, ...slot.key };
}

function inOptions(
  on: Resolved,
  names: readonly string[] | undefined,
  slot: ReturnType<typeof keySlotIn>,
): CaretContext | null {
  if (slot === null) return null;
  if (slot.path.length === 1) return names === undefined ? null : { kind: 'option', names, ...slot.key };
  return slot.path.length === 2 && FIELD_KEYED_OPTIONS.has(slot.path[0]!) ? { kind: 'field', on, ...slot.key } : null;
}

function inUpdate(on: Resolved, value: SyntaxNode, source: string, pos: number): CaretContext | null {
  const slot = keySlotIn(value, source, pos);
  if (slot === null) return null;
  const { path, key } = slot;
  if (path.length === 1) return { kind: 'update', ...key };
  const op = path[0]!;
  if (path.length === 2) return op.startsWith('$') ? { kind: 'field', on, ...key } : null;
  // What `$pull` removes is described by a filter.
  if (op === '$pull') {
    const pulled = propertyBefore(value, op, source, pos);
    return pulled === null ? null : { kind: 'body', on, stageOp: '$match', ...pulled };
  }
  if (ADDING_OPS.has(op) && path.length === 3) return { kind: 'modifier', ...key };
  return op === '$set' || op === '$setOnInsert' ? documentField(on, slot, 1) : null;
}

function inPipeline(
  on: Resolved,
  pipeline: SyntaxNode,
  node: SyntaxNode,
  source: string,
  pos: number,
): CaretContext | null {
  if (pipeline.name !== 'ArrayExpression') return null;
  let stage: SyntaxNode | null = node;
  // Nothing between the caret and the array starts where the array does.
  while (stage !== null && stage.parent?.from !== pipeline.from) stage = stage.parent;
  if (stage?.name !== 'ObjectExpression') return null;
  const op = detectScopePath(source.slice(stage.from, pos), pos - stage.from)[0];
  if (op === undefined) return null;
  if (!op.startsWith('$')) {
    const slot = keySlotIn(stage, source, pos);
    return slot?.path.length === 1 ? { kind: 'stage', ...slot.key } : null;
  }
  const body = propertyBefore(stage, op, source, pos);
  if (body === null) return null;
  return { kind: 'body', on, stageOp: op, ...body, earlier: { from: pipeline.from + 1, to: stage.from } };
}

/** The value of `object`'s property `name` that `pos` is in or right after. */
function propertyBefore(
  object: SyntaxNode,
  name: string,
  source: string,
  pos: number,
): { from: number; to: number } | null {
  const read: ReadText = (from, to) => source.slice(from, to);
  let found: { from: number; to: number } | null = null;
  for (const property of object.getChildren('Property')) {
    const colon = property.getChild(':');
    if (colon === null || colon.to > pos || keyOf(property, read)?.name !== name) continue;
    let from = colon.to;
    while (from < pos && /\s/.test(source[from]!)) from++;
    found = { from, to: Math.max(property.to, pos) };
  }
  return found;
}
