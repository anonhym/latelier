import { Parser } from 'acorn';

/**
 * Where a script uses `await`, `for await` or `return` outside any function.
 * mongosh allows none of them (W19 §1). The runner refuses such a script
 * before it runs and the editor marks it, so both read it from here.
 *
 * Runs in the script runner too, under Node's type stripping: no path aliases.
 */
export interface TopLevelUse {
  kind: 'await' | 'for-await' | 'return';
  from: number;
  /** The end of the keyword (of `for await` whole), not of the statement. */
  to: number;
  line: number;
}

export const TOP_LEVEL_HINT: Readonly<Record<TopLevelUse['kind'], string>> = {
  await: 'database calls already wait here: remove "await"',
  'for-await': 'a loop over a cursor already waits here: write "for (… of …)" without "await"',
  return: '"return" only works inside a function: end the script with the value instead',
};

interface AstNode {
  type: string;
  start: number;
  await?: boolean;
  loc: { start: { line: number } };
}

const FUNCTION_TYPES: ReadonlySet<string> = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
]);

function parse(source: string): AstNode {
  return Parser.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'script',
    allowAwaitOutsideFunction: true,
    allowReturnOutsideFunction: true,
    locations: true,
  }) as unknown as AstNode;
}

/** acorn's word for giving up on source nested thousands deep. That is its limit, not a mistake in the source. */
const TOO_DEEP = 'Not enough stack space';

/** Why `source` does not parse, and where. Null when it does, or when the parser cannot tell. */
export function syntaxErrorOf(source: string): { message: string; pos: number } | null {
  try {
    parse(source);
  } catch (err) {
    const { message, pos } = err as { message: string; pos?: number };
    // acorn ends its message with the position, "(1:4)".
    return pos === undefined || message.startsWith(TOO_DEEP) ? null : { message: message.replace(/ \(\d+:\d+\)$/, ''), pos };
  }
  return null;
}

/**
 * Every such use, in source order. Null when the source does not parse even
 * with them allowed: something else is wrong with it.
 */
export function topLevelUses(source: string): TopLevelUse[] | null {
  let program: AstNode;
  try {
    program = parse(source);
  } catch {
    return null;
  }
  const found: TopLevelUse[] = [];
  // A stack of its own rather than recursion: a long chain of `+` or calls nests as deep as it is long.
  const stack: AstNode[] = [program];
  while (stack.length > 0) {
    const node = stack.pop()!;
    const kind = kindOf(node);
    if (kind !== undefined) {
      const from = node.start;
      const to = kind === 'for-await' ? source.indexOf('await', from) + 'await'.length : from + kind.length;
      found.push({ kind, from, to, line: node.loc.start.line });
    }
    for (const child of childNodes(node)) {
      if (!FUNCTION_TYPES.has(child.type)) stack.push(child);
    }
  }
  return found.sort((a, b) => a.from - b.from);
}

function kindOf(node: AstNode): TopLevelUse['kind'] | undefined {
  if (node.type === 'AwaitExpression') return 'await';
  if (node.type === 'ForOfStatement' && node.await === true) return 'for-await';
  if (node.type === 'ReturnStatement') return 'return';
  return undefined;
}

function childNodes(node: AstNode): AstNode[] {
  return Object.values(node)
    .flat()
    .filter((v): v is AstNode => typeof (v as { type?: unknown } | null)?.type === 'string');
}
