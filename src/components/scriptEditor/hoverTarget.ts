import type { SyntaxNode, Tree } from '@lezer/common';
import { detectAggGrammar } from '../../features/fieldSuggestions/aggGrammar';
import {
  findOperatorDocs,
  hasOperatorDocs,
  OPERATORS,
  type OperatorContext,
  type OperatorDef,
} from '../../features/fieldSuggestions/operators';
import { keyOf, resolveCall, type ReadText } from './callChain';
import { caretContext } from './caretContext';
import { GLOBAL_BY_NAME, signatureOf } from './scriptSurface';

/** What the pointer is over, when there is something to say about it (W19 §6). */
export type HoverTarget = { from: number; to: number } & (
  | { kind: 'name'; title: string; summary: string }
  | { kind: 'operator'; op: OperatorDef }
);

export function hoverTarget(tree: Tree, source: string, pos: number, side: -1 | 1): HoverTarget | null {
  const read: ReadText = (from, to) => source.slice(from, to);
  const node = tree.resolveInner(pos, side);
  const at = { from: node.from, to: node.to };
  if (node.name === 'PropertyName') {
    const callNode = node.parent?.parent;
    const call = callNode?.name === 'CallExpression' ? resolveCall(callNode, read) : null;
    if (call?.entry === undefined) return null;
    return { ...at, kind: 'name', title: signatureOf(call.entry), summary: call.entry.summary };
  }
  if (node.name === 'VariableName') {
    const known = GLOBAL_BY_NAME.get(read(node.from, node.to));
    if (known === undefined) return null;
    const title = known.params === undefined ? known.name : `${known.name}(${known.params.join(', ')})`;
    return { ...at, kind: 'name', title, summary: known.summary };
  }
  const op = operatorOf(node, tree, source, read);
  return op === null ? null : { ...at, kind: 'operator', op };
}

function operatorOf(node: SyntaxNode, tree: Tree, source: string, read: ReadText): OperatorDef | null {
  const property = node.parent;
  if (property?.name !== 'Property') return null;
  const key = keyOf(property, read);
  if (key === null || key.node.from !== node.from) return null;
  // One name can be a query operator and an expression: the position says which is meant.
  // The last character of the name, or the closing quote, keeps the position in the key.
  const context = operatorContextAt(tree, source, node.to - 1);
  const meant = OPERATORS.find((op) => op.name === key.name && context !== undefined && op.validIn?.includes(context));
  // Some entries have only the one-line text, which still beats the other operator's documentation.
  if (meant !== undefined) return { ...meant, description: meant.description ?? meant.summary };
  return hasOperatorDocs(key.name) ? findOperatorDocs(key.name) : null;
}

function operatorContextAt(tree: Tree, source: string, pos: number): OperatorContext | undefined {
  const at = caretContext(tree, source, pos);
  if (at?.kind === 'stage' || at?.kind === 'update') return at.kind;
  if (at?.kind !== 'body') return undefined;
  const hit = detectAggGrammar(source.slice(at.from, at.to), pos - at.from, at.stageOp);
  return hit?.kind === 'fieldName' ? hit.operatorContext : undefined;
}
