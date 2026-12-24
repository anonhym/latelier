import type { SyntaxNode } from '@lezer/common';
import { GLOBAL_BY_NAME, surfaceEntry, type SurfaceEntry, type SurfaceType } from './scriptSurface';

/**
 * What an expression that starts at `db` is, read from the syntax tree alone:
 * `db.orders` is a collection, `db.orders.find().sort({…})` a cursor. A value
 * held in a variable, `db[name]` and anything else that needs running to know
 * is null: the editor then says nothing.
 */
export interface Resolved {
  type: SurfaceType;
  /** The database `getSiblingDB` moved to: its name, or null when only a run can tell. */
  dbName?: string | null;
  /** The collection it is, or reads from. Absent when its name is not written out. */
  collection?: string;
}

export type ReadText = (from: number, to: number) => string;

/** A chain longer than this is not one a person wrote; it also bounds the recursion. */
const MAX_DEPTH = 100;

export function resolveChain(node: SyntaxNode, read: ReadText, depth = 0): Resolved | null {
  if (depth > MAX_DEPTH) return null;
  if (node.name === 'VariableName') return read(node.from, node.to) === 'db' ? { type: 'db' } : null;
  if (node.name === 'MemberExpression') {
    const member = memberOf(node, read);
    if (member === null) return null;
    const on = resolveChain(member.object, read, depth + 1);
    // Any other name on `db` is a collection. A method named without its call is not one.
    if (on?.type !== 'db' || surfaceEntry('db', member.name) !== undefined) return null;
    return { type: 'collection', dbName: on.dbName, collection: member.name };
  }
  if (node.name !== 'CallExpression') return null;
  const call = resolveCall(node, read, depth + 1);
  return call?.entry === undefined ? null : resultOf(call, node, read);
}

export interface ResolvedCall {
  /** What the method is called on. */
  on: Resolved;
  name: string;
  /** Where the method's name is written. */
  nameNode: SyntaxNode;
  /** Undefined when nothing of that name can be called there. */
  entry: SurfaceEntry | undefined;
}

/** The method call `node` makes, when what it is called on is known. */
export function resolveCall(node: SyntaxNode, read: ReadText, depth = 0): ResolvedCall | null {
  const member = memberOf(node.firstChild!, read);
  if (member === null) return null;
  const on = resolveChain(member.object, read, depth + 1);
  if (on === null) return null;
  return { on, name: member.name, nameNode: member.nameNode, entry: surfaceEntry(on.type, member.name) };
}

/** The two sides of `object.name`; null for `object[name]` and for what is no member at all. */
function memberOf(node: SyntaxNode, read: ReadText): { object: SyntaxNode; nameNode: SyntaxNode; name: string } | null {
  const nameNode = node.lastChild;
  if (nameNode?.name !== 'PropertyName') return null;
  return { object: node.firstChild!, nameNode, name: read(nameNode.from, nameNode.to) };
}

function resultOf(call: ResolvedCall, node: SyntaxNode, read: ReadText): Resolved {
  const { on, entry } = call;
  const type = entry!.returns;
  if (type === 'collection') return { type, dbName: on.dbName, collection: firstStringArg(node, read) };
  if (type === 'db') return { type, dbName: firstStringArg(node, read) ?? null };
  return { type, dbName: on.dbName, collection: on.collection };
}

function firstStringArg(call: SyntaxNode, read: ReadText): string | undefined {
  const first = call.getChild('ArgList')?.firstChild?.nextSibling;
  if (first?.name !== 'String') return undefined;
  const text = read(first.from + 1, first.to - 1);
  // An escape would have to be decoded to know the name.
  return text.includes('\\') ? undefined : text;
}

export interface CallArgument {
  /** What is called: a method on something known, or one of the script's globals. */
  signature: { name: string; params: readonly string[]; summary: string };
  /** Set for a method. */
  call?: ResolvedCall;
  argList: SyntaxNode;
  /** The argument's position, counting commas, so an empty one counts too. */
  index: number;
  /** The argument's expression; null when nothing is written there yet. */
  value: SyntaxNode | null;
}

/**
 * The argument `pos` is in, of the innermost call around it. `node` is the
 * syntax node that ends at or contains `pos`. Null inside a function's body, and when the innermost
 * call is not a known one: what is around it does not describe the caret.
 */
export function argumentAt(node: SyntaxNode, pos: number, read: ReadText): CallArgument | null {
  for (let n: SyntaxNode | null = node; n !== null; n = n.parent) {
    if (n.name === 'Block') return null;
    if (n.name === 'ArgList' && isInside(n, pos)) return describeArgument(n, pos, read);
  }
  return null;
}

/** Not after the closing parenthesis, when there is one. */
function isInside(argList: SyntaxNode, pos: number): boolean {
  const last = argList.lastChild;
  return last?.name !== ')' || pos <= last.from;
}

const COMMENTS: ReadonlySet<string> = new Set(['LineComment', 'BlockComment']);

function describeArgument(argList: SyntaxNode, pos: number, read: ReadText): CallArgument | null {
  const known = knownCall(argList.parent!, read);
  if (known === null) return null;
  let index = 0;
  let value: SyntaxNode | null = null;
  for (let child = argList.firstChild; child !== null; child = child.nextSibling) {
    if (child.name === ',') {
      if (child.to > pos) break;
      index++;
      value = null;
    } else if (child.name !== '(' && child.name !== ')' && !child.type.isError && !COMMENTS.has(child.name)) {
      value = child;
    }
  }
  return { ...known, argList, index, value };
}

function knownCall(callNode: SyntaxNode, read: ReadText): Pick<CallArgument, 'signature' | 'call'> | null {
  const callee = callNode.getChild('VariableName');
  if (callee !== null) {
    const { name, params, summary } = GLOBAL_BY_NAME.get(read(callee.from, callee.to)) ?? {};
    return name === undefined || params === undefined ? null : { signature: { name, params, summary: summary! } };
  }
  const call = resolveCall(callNode, read);
  return call?.entry === undefined ? null : { signature: call.entry, call };
}

/** The name of a property's key, quoted or not; null for a computed one. */
export function keyOf(property: SyntaxNode, read: ReadText): { name: string; node: SyntaxNode } | null {
  const node = property.firstChild;
  if (node?.name === 'PropertyDefinition') return { name: read(node.from, node.to), node };
  if (node?.name === 'String') return { name: read(node.from + 1, node.to - 1), node };
  return null;
}
