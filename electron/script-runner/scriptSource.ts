import rewriterModule from '@mongosh/async-rewriter2';
import { TOP_LEVEL_HINT, topLevelUses } from '../../src/utils/scriptTopLevel.ts';
import { ValidationError } from '../errors.ts';

/**
 * Scripts follow mongosh's rules (W19): a database call gives its value with no
 * `await`. mongosh's own rewriter does that. It transforms the source so every
 * expression is awaited at run time if its value carries a marker symbol, which
 * `rpcClient.ts` puts on what it hands out.
 *
 * Parsing untrusted source belongs in the runner child, never in main: the
 * wall-clock kill has to be able to stop it.
 */

interface Rewriter {
  process(source: string): string;
  runtimeSupportCode(): string;
}

// The package is CommonJS with a `default` export, which Node's ESM loader and
// the bundler's interop hand over at different depths.
const AsyncWriter = ((rewriterModule as unknown as { default?: unknown }).default ??
  rewriterModule) as new () => Rewriter;

const rewriter = new AsyncWriter();

/**
 * Code the rewritten script needs, to run in its context before it. Its value
 * is that context's `Array.prototype`, with the methods it has just replaced.
 */
export function runtimeSupport(): string {
  return `${rewriter.runtimeSupportCode()}\n;Array.prototype`;
}

/**
 * The script ready for `vm`. Its completion value is the script's last value,
 * or a promise of it. Source that does not parse, or that uses `await` or
 * `return` at the top level as mongosh does not allow, throws a
 * `ValidationError` naming the user's line, before anything has run.
 */
export function rewriteScript(source: string): string {
  refuseTopLevel(source);
  try {
    return rewriter.process(source);
  } catch (err) {
    throw describeSyntaxError(err);
  }
}

function syntaxError(message: string, line: number): ValidationError {
  return new ValidationError(`syntax error (line ${line}): ${message}`, { field: 'source', line });
}

function describeSyntaxError(err: unknown): ValidationError {
  const e = err as { message: string; loc?: { line: number }; reasonCode?: string };
  // Not about the syntax: the parser ran out of stack on code nested too deeply, for one.
  if (e.loc === undefined) return new ValidationError(`the script could not be read: ${e.message}`, { field: 'source' });
  // In a function that is not async, where the top-level check does not look.
  if (e.reasonCode === 'AwaitNotInAsyncContext') return syntaxError(TOP_LEVEL_HINT.await, e.loc.line);
  // Only the first line: a code frame follows it. The position is in `line`.
  const message = e.message.split('\n')[0]!.replace(/ \(\d+:\d+\)$/, '');
  return syntaxError(message, e.loc.line);
}

/**
 * Refuse `await`, `for await` and `return` outside any function, with the fix.
 * Left to the rewriter's parser the messages would not say what to do, and
 * `await (x)` is not even an error there: it reads as a call to a function
 * named `await`, which would only fail once the lines above it had run.
 */
function refuseTopLevel(source: string): void {
  // Null is some other syntax error: the rewriter reports it, with its position.
  const first = topLevelUses(source)?.[0];
  if (first !== undefined) throw syntaxError(TOP_LEVEL_HINT[first.kind], first.line);
}

/**
 * `message`, with the reason added when it is what a leftover promise habit
 * produces, `.then` on a call that already gave its value, or when the
 * rewriter hides the real error.
 */
export function explainRuntimeError(message: string): string {
  // The rewriter leaves out a helper of its own in a generator, so any error thrown in one ends up as this.
  if (/^_de\d* is not defined$/.test(message)) {
    return 'an error was thrown inside a generator (function*), and mongosh scripts lose its message there. A database call is not allowed in a generator: use an ordinary or an async function';
  }
  const leftover =
    /\.(then|catch|finally) is not a function$/.test(message) ||
    /\(reading '(then|catch|finally)'\)$/.test(message);
  return leftover ? `${message}. Database calls already wait: use the value directly, or try/catch.` : message;
}
