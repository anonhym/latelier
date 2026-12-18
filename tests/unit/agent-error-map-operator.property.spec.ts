import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import { MongoServerError } from 'mongodb';
import { errorText, toAgentError } from '../../electron/agent/errorMap';
import { misspeltToken } from '../../electron/agent/misspeltOperator';

const NAME = /^\$[A-Za-z0-9_]{1,64}$/;
const FIELDS = ['filter', 'projection', 'sort', 'pipeline'];

/** Every `$`-key of an object in the four fields, found without the code under test. */
function dollarKeys(value: unknown, out: Set<string> = new Set()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) dollarKeys(item, out);
  } else if (typeof value === 'object' && value !== null) {
    for (const [k, v] of Object.entries(value)) {
      if (k.startsWith('$')) out.add(k);
      dollarKeys(v, out);
    }
  }
  return out;
}

const POOL = ['$gte2', '$macth', '$in', '$and', '$price', '$x_1', '$match'];
const dollarName = fc.constantFrom(...POOL);
const plainKey = fc.constantFrom('a', 'b', 'age', 'name', '_id');
const key = fc.oneof(dollarName, plainKey);

const { json } = fc.letrec<{ json: unknown }>((tie) => ({
  json: fc.oneof(
    { depthSize: 'small', maxDepth: 3 },
    fc.constant(null),
    fc.integer(),
    fc.string(),
    dollarName,
    fc.array(tie('json'), { maxLength: 3 }),
    fc.dictionary(key, tie('json'), { maxKeys: 3 }),
  ),
}));

const input = fc.dictionary(fc.constantFrom(...FIELDS, 'collection', 'database'), json, { maxKeys: 4 });

const reply = fc
  .array(fc.oneof(fc.constantFrom(...POOL), fc.string(), fc.constantFrom('unknown operator: ', 'unknown top level operator: ', 'Unknown expression ', "unknown group operator '", "Unrecognized pipeline stage name: '")), { maxLength: 8 })
  .map((parts) => parts.join(' '));

const code = fc.oneof(fc.constantFrom(2, 168, 40324, 31325, 15952), fc.integer({ min: 0, max: 50000 }));

describe('what an error result may name from the server reply', () => {
  it('is nothing, or a `$name` that is an object key of the Agent input', () => {
    fc.assert(
      fc.property(code, reply, input, (serverCode, message, agentInput) => {
        const found = misspeltToken(serverCode, message, agentInput);
        if (found === null) return;
        const sent = new Set<string>();
        for (const field of FIELDS) dollarKeys((agentInput as Record<string, unknown>)[field], sent);
        expect(found.token).toMatch(NAME);
        expect(sent.has(found.token)).toBe(true);
        expect(message.includes(found.token)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  it('puts into the result text nothing from the reply but that token', () => {
    const secret = 'zq-secret-value-7';
    fc.assert(
      fc.property(code, reply, input, (serverCode, message, agentInput) => {
        const withSecret = `${message} ${secret} payroll.salaries db-3.internal:27017`;
        const mapped = toAgentError(new MongoServerError({ message: withSecret, code: serverCode }), undefined, agentInput);
        const plain = toAgentError(new MongoServerError({ message: 'x', code: serverCode }));
        const text = errorText(mapped);
        expect(text).not.toContain(secret);
        expect(text).not.toContain('payroll');
        expect(text).not.toContain('internal');
        // The text is the one a reply with nothing to name gives, plus the one sentence for the token.
        expect(text).toBe(errorText(mapped.operator === undefined ? plain : { ...plain, operator: mapped.operator }));
        if (mapped.operator !== undefined) expect(text).toContain(` Unknown ${mapped.operator.kind} ${mapped.operator.token}.`);
      }),
      { numRuns: 500 },
    );
  });

  it('is the same for the same input whatever else the reply holds', () => {
    fc.assert(
      fc.property(code, reply, input, fc.string(), (serverCode, message, agentInput, noise) => {
        const found = misspeltToken(serverCode, message, agentInput);
        // Text with no `$` token and no phrase cannot change which token is named.
        const quiet = noise.replaceAll('$', '').replace(/unknown/gi, '');
        const again = misspeltToken(serverCode, `${message} ${quiet}`, agentInput);
        expect(again).toEqual(found);
      }),
      { numRuns: 300 },
    );
  });
});
