import * as vm from 'node:vm';
import { describe, it, expect } from 'vitest';
import { explainRuntimeError, rewriteScript, runtimeSupport } from '../../electron/script-runner/scriptSource';
import { ValidationError } from '../../electron/errors';

/** Run a rewritten script with a `call()` that behaves like a database call. */
async function run(source: string): Promise<unknown> {
  const call = (value: unknown): Promise<unknown> =>
    Object.defineProperty(new Promise((r) => setTimeout(() => r(value), 1)), Symbol.for('@@mongosh.syntheticPromise'), { value: true });
  const context = vm.createContext({ call });
  vm.runInContext(runtimeSupport(), context);
  return await vm.runInContext(rewriteScript(source), context);
}

function refusal(source: string): { message: string; details: unknown } {
  try {
    rewriteScript(source);
  } catch (err) {
    expect(err).toBeInstanceOf(ValidationError);
    const e = err as ValidationError;
    return { message: e.message, details: e.details };
  }
  throw new Error(`not refused: ${source}`);
}

const AWAIT = 'database calls already wait here: remove "await"';
const FOR_AWAIT = 'a loop over a cursor already waits here: write "for (… of …)" without "await"';
const RETURN = '"return" only works inside a function: end the script with the value instead';

describe('rewriteScript — values', () => {
  it.each([
    ['1 + 2', 3],
    ['const x = 5;\nx + 1', 6],
    ['const x = 5;', undefined],
    ['7; const y = 1', 7],
    ['let y; for (const v of [1, 2]) { y = v }', 2],
    ['', undefined],
    ['// only a comment', undefined],
    ['"use strict"', 'use strict'],
    ['const u = call({ n: 1 }); u.n', 1],
    ['if (call(true)) { call("yes") } else { "no" }', 'yes'],
    ['function f() { return call(4) + 1 } f()', 5],
    ['[1, 2].map((n) => call(n) * 2)', [2, 4]],
    ['(async () => { const v = await call(7); return v; })()', 7],
    ['const f = async () => { for await (const v of [call(1)]) return v; }; f()', 1],
  ])('%s', async (source, expected) => {
    expect(await run(source)).toEqual(expected);
  });
});

describe('rewriteScript — where a call cannot be waited for', () => {
  it.each([
    'class A { constructor() { this.v = call(1).x } } new A()',
    '[2, 1].sort((a, b) => call(a) - call(b))',
  ])('%s', async (source) => {
    await expect(run(source)).rejects.toThrow('ASYNC-10012');
  });
});

describe('rewriteScript — refusals', () => {
  it.each([
    ['await call(1)', AWAIT, 1],
    ['const a = 1;\nconst b = await call(1);', AWAIT, 2],
    ['call(1);\nawait (call(2))', AWAIT, 2],
    ['const a = 1;\nif (a) {\n  await call(1);\n}', AWAIT, 3],
    ['function f() { await call(1) }', AWAIT, 1],
    ['\nfor await (const d of call([])) { d }', FOR_AWAIT, 2],
    ['const x = 1;\nreturn x', RETURN, 2],
  ])('%s', (source, hint, line) => {
    expect(refusal(source)).toEqual({ message: `syntax error (line ${line}): ${hint}`, details: { field: 'source', line } });
  });

  it('names the first of several, whatever order they are found in', () => {
    expect(refusal('await call(1);\nawait call(2);\nreturn 3').message).toBe(`syntax error (line 1): ${AWAIT}`);
    expect(refusal('return 3;\nawait call(1)').message).toBe(`syntax error (line 1): ${RETURN}`);
    expect(refusal('[\n  await call(1),\n  await call(2),\n]').message).toBe(`syntax error (line 2): ${AWAIT}`);
  });

  it('reports any other syntax error on one line, with the user\'s line', () => {
    expect(refusal('let a = 1;\nconst x = ;')).toEqual({
      message: 'syntax error (line 2): Unexpected token',
      details: { field: 'source', line: 2 },
    });
  });

  it('drops the position from the message past line 9, and only from its end', () => {
    expect(refusal(`${'\n'.repeat(11)}const x = ;`).message).toBe('syntax error (line 12): Unexpected token');
  });

  it('says so when the source is nested too deeply to read', () => {
    expect(refusal(`${'['.repeat(50_000)}${']'.repeat(50_000)}`)).toEqual({
      message: 'the script could not be read: Maximum call stack size exceeded',
      details: { field: 'source' },
    });
  });

  it.each(['async function f() { await call(1); return 2 }', 'const f = function () { return 1 }', 'const f = () => { return 1 }', 'const s = "await call(1)"; // return'])(
    'allows %s',
    (source) => {
      expect(() => rewriteScript(source)).not.toThrow();
    },
  );
});

describe('explainRuntimeError', () => {
  const hint = '. Database calls already wait: use the value directly, or try/catch.';
  it.each(['db.c.findOne(...).then is not a function', 'x.catch is not a function', 'x.finally is not a function', "Cannot read properties of null (reading 'then')"])(
    'explains %s',
    (message) => {
      expect(explainRuntimeError(message)).toBe(message + hint);
    },
  );
  it('explains the error the rewriter puts in place of one thrown in a generator', async () => {
    const lost = await run('function* g() { yield call(1).x } [...g()]').then(String, (err: Error) => err.message);
    expect(explainRuntimeError(lost)).toMatch(/^an error was thrown inside a generator/);
    expect(await run('function* g() { yield 1 } [...g()]')).toEqual([1]);
  });
  it.each(['a_de is not defined', '_de is not defined here', 'db.c.fnd is not a function', 'x.then is not a function yet', "Cannot read properties of null (reading 'name')", "(reading 'then') and more", 'boom'])(
    'leaves %s alone',
    (message) => {
      expect(explainRuntimeError(message)).toBe(message);
    },
  );
});

describe('runtimeSupport', () => {
  it("gives the context's own Array.prototype", () => {
    const context = vm.createContext({});
    const prototype: unknown = vm.runInContext(runtimeSupport(), context);
    expect(prototype).toBe(Object.getPrototypeOf(vm.runInContext('[]', context)));
    expect(prototype).not.toBe(Array.prototype);
  });
});
