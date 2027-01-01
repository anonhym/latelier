import { describe, it, expect } from 'vitest';
import {
  BSON,
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoParseError,
  MongoServerError,
  MongoServerSelectionError,
  MongoTopologyClosedError,
  type TopologyDescription,
} from 'mongodb';
import { z } from 'zod';
import {
  AGENT_ERROR_CODES,
  AgentToolError,
  CONNECTION_STOPPED_MESSAGE,
  defaultAgentMessage,
  errorText,
  NOT_OPEN_DECLINED_MESSAGE,
  notOpenAskedMessage,
  RECORD_FAILED_MESSAGE,
  stackFrames,
  toAgentError,
} from '../../electron/agent/errorMap';

function serverError(message: string, code: number, codeName?: string): MongoServerError {
  return new MongoServerError({ message, code, codeName });
}

function selectionError(message: string): MongoServerSelectionError {
  return new MongoServerSelectionError(message, { servers: new Map(), type: 'Unknown', stale: false, compatible: true } as unknown as TopologyDescription);
}

function driverLike(message: string, extra: Record<string, unknown> = {}): Error {
  return Object.assign(new Error(message), extra);
}

const LEAKS = ['secret-value-42', 'payroll.salaries', 'db-prod-3.internal:27017', 'ada@example.com'];

describe('toAgentError', () => {
  it.each(LEAKS)('never forwards a driver message that carries %s', (leak) => {
    const errors: unknown[] = [
      serverError(`E11000 duplicate key ${leak}`, 11000, 'DuplicateKey'),
      serverError(`not authorized on ${leak}`, 13, 'Unauthorized'),
      new MongoNetworkError(`connect ECONNREFUSED ${leak}`),
      new MongoNetworkTimeoutError(`timed out ${leak}`),
      selectionError(`no server found at ${leak}`),
      new MongoTopologyClosedError(`closed ${leak}`),
      new MongoParseError(`bad uri ${leak}`),
      serverError(`operation exceeded time limit ${leak}`, 50, 'MaxTimeMSExpired'),
      driverLike(`aborted ${leak}`, { name: 'AbortError' }),
      new TypeError(`cannot read ${leak}`),
      new Error(`something odd ${leak}`),
      `plain string ${leak}`,
      { message: leak, code: 2 },
    ];
    for (const err of errors) {
      const mapped = toAgentError(err);
      expect(JSON.stringify(mapped)).not.toContain(leak);
      expect(errorText(mapped)).not.toContain(leak);
    }
  });

  it('passes an app-raised error through with its own code and message', () => {
    expect(toAgentError(new AgentToolError('JS_NOT_ALLOWED'))).toEqual({
      code: 'JS_NOT_ALLOWED',
      message: defaultAgentMessage('JS_NOT_ALLOWED'),
      serverCode: undefined,
    });
    expect(toAgentError(new AgentToolError('NAMESPACE_DENIED', 'custom app text')).message).toBe('custom app text');
  });

  it('maps what the BSON encoder refuses in the Agent\u2019s own input to INVALID_INPUT, with fixed text', () => {
    let refused: unknown;
    try {
      BSON.serialize({ 'a\u0000b': 'LEAK-VALUE' });
    } catch (err) {
      refused = err;
    }
    expect(BSON.BSONError.isBSONError(refused)).toBe(true);
    const mapped = toAgentError(refused);
    expect(mapped).toEqual({
      code: 'INVALID_INPUT',
      message:
        'input: holds a name or value the database cannot store or query, such as a field name that contains a null byte. Names and values the database can store are accepted.',
    });
    expect(JSON.stringify(mapped)).not.toContain('LEAK');
    expect(toAgentError(new Error('plain')).code).toBe('INTERNAL');
  });

  it('maps MaxTimeMSExpired to TIMEOUT with the text that says what to do', () => {
    const mapped = toAgentError(serverError('x', 50, 'MaxTimeMSExpired'));
    expect(mapped.code).toBe('TIMEOUT');
    expect(errorText(mapped)).toBe(
      'TIMEOUT: Stopped after 10 s (maxTimeMS). Narrow the filter, add a limit, or call explain_find or explain_aggregate to check for a COLLSCAN; list_indexes shows the indexes a query can use.',
    );
  });

  it.each([
    ['AbortError', { name: 'AbortError' }],
    ['MongoAbortedError', { name: 'MongoAbortedError' }],
    ['an ABORT_ERR code', { code: 'ABORT_ERR' }],
  ])('maps %s to CANCELLED', (_n, extra) => {
    expect(toAgentError(driverLike('x', extra)).code).toBe('CANCELLED');
  });

  describe('UNREACHABLE', () => {
    it.each([
      ['a network error', () => new MongoNetworkError('x')],
      ['a network timeout', () => new MongoNetworkTimeoutError('x')],
      ['a closed topology', () => new MongoTopologyClosedError()],
    ])('maps %s to UNREACHABLE', (_name, make) => {
      const mapped = toAgentError(make());
      expect(mapped).toEqual({
        code: 'UNREACHABLE',
        message: "L'Atelier could not reach this Connection's server. Ask the user to check the Connection in L'Atelier.",
      });
      expect(errorText(mapped)).toBe(
        "UNREACHABLE: L'Atelier could not reach this Connection's server. Ask the user to check the Connection in L'Atelier.",
      );
    });

    it('says how long the agent client waited when the server could not be selected', () => {
      const mapped = toAgentError(selectionError('x'));
      expect(mapped).toEqual({
        code: 'UNREACHABLE',
        message: "L'Atelier could not reach this Connection's server within 5 s. Ask the user to check the Connection in L'Atelier.",
      });
    });

    it('wins over a numeric code on a network error', () => {
      const err = Object.assign(new MongoNetworkError('x'), { code: 9001 });
      expect(toAgentError(err).code).toBe('UNREACHABLE');
      expect(toAgentError(err).serverCode).toBeUndefined();
    });
  });

  describe('INTERNAL', () => {
    it.each([
      ['a plain Error', new Error('x')],
      ['a TypeError', new TypeError('x')],
      ['a RangeError', new RangeError('x')],
      ['a string', 'x'],
      ['null', null],
      ['undefined', undefined],
      ['an object with a numeric code', { code: 2, message: 'x' }],
      ['an Error with a numeric code that is not the driver’s', Object.assign(new Error('x'), { code: 13 })],
    ])('maps %s to INTERNAL', (_name, err) => {
      const mapped = toAgentError(err);
      expect(mapped).toEqual({
        code: 'INTERNAL',
        message: "L'Atelier hit an internal error; this is not caused by your input. The user can find details in L'Atelier's log.",
      });
    });
  });

  describe('DB_ERROR', () => {
    it('keeps the numeric server code and the code name, and the text adds the app’s hint', () => {
      const mapped = toAgentError(serverError('has a value secret-value-42', 292, 'QueryExceededMemoryLimitNoDiskUseAllowed'));
      expect(mapped).toEqual({
        code: 'DB_ERROR',
        message: 'The database rejected the operation.',
        serverCode: 292,
        codeName: 'QueryExceededMemoryLimitNoDiskUseAllowed',
      });
      expect(errorText(mapped)).toBe(
        'DB_ERROR: The database rejected the operation. (server code 292 QueryExceededMemoryLimitNoDiskUseAllowed) Hint: Agent reads cannot spill to disk (allowDiskUse is off). Sort on an indexed field, or $match and $limit before $sort or $group.',
      );
    });

    it('gives a code the table does not know the number and its name, and no hint', () => {
      const mapped = toAgentError(serverError('x', 11000, 'DuplicateKey'));
      expect(errorText(mapped)).toBe('DB_ERROR: The database rejected the operation. (server code 11000 DuplicateKey)');
    });

    it.each([
      ['has a space', 'Bad Name'],
      ['is empty', ''],
      ['is 65 characters long', 'A'.repeat(65)],
      ['holds punctuation', 'Dup-licate'],
      ['holds a line break', 'Dup\nlicate'],
    ])('leaves out a code name that %s, so the number stands alone', (_why, codeName) => {
      const mapped = toAgentError(serverError('x', 2, codeName));
      expect(mapped.codeName).toBeUndefined();
      expect(errorText(mapped)).toMatch(/^DB_ERROR: The database rejected the operation\. \(server code 2\) Hint: /);
    });

    it('keeps a code name of exactly 64 characters', () => {
      const name = 'A'.repeat(64);
      expect(errorText(toAgentError(serverError('x', 11000, name)))).toBe(
        `DB_ERROR: The database rejected the operation. (server code 11000 ${name})`,
      );
    });

    it('maps a driver error with no numeric code to a bare DB_ERROR', () => {
      const mapped = toAgentError(new MongoParseError('x'));
      expect(mapped).toEqual({ code: 'DB_ERROR', message: 'The database rejected the operation.' });
      expect(errorText(mapped)).toBe('DB_ERROR: The database rejected the operation.');
    });

    describe('a misspelt operator or stage the Agent itself sent', () => {
      const SYNTAX_HINT = "Hint: The server rejected the query's syntax: check operator names and value types.";

      it('names a misspelt operator before the hint', () => {
        const mapped = toAgentError(serverError('unknown operator: $gte2', 2, 'BadValue'), undefined, { filter: { age: { $gte2: 3 } } });
        expect(mapped.operator).toEqual({ token: '$gte2', kind: 'operator' });
        expect(errorText(mapped)).toBe(`DB_ERROR: The database rejected the operation. (server code 2 BadValue) Unknown operator $gte2. ${SYNTAX_HINT}`);
      });

      it('names a misspelt stage before the hint', () => {
        const mapped = toAgentError(serverError("Unrecognized pipeline stage name: '$macth'", 40324, 'Location40324'), undefined, { pipeline: [{ $macth: {} }] });
        expect(errorText(mapped)).toBe(
          'DB_ERROR: The database rejected the operation. (server code 40324 Location40324) Unknown stage $macth. Hint: This stage is unknown to this server version: $setWindowFields needs 5.0, $densify and $fill 5.1.',
        );
      });

      it('names a misspelt expression operator on code 168', () => {
        const mapped = toAgentError(serverError("Unrecognized expression '$multply'", 168, 'InvalidPipelineOperator'), undefined, {
          pipeline: [{ $project: { a: { $multply: [1, 2] } } }],
        });
        expect(errorText(mapped)).toContain(' Unknown operator $multply. Hint: An operator is unknown to this server version.');
      });

      it('gives the generic text for a reply that names a token absent from the Agent input', () => {
        const mapped = toAgentError(serverError('unknown operator: $secretOp', 2, 'BadValue'), undefined, { filter: { age: { $gte2: 3 } } });
        expect(mapped.operator).toBeUndefined();
        expect(errorText(mapped)).toBe(`DB_ERROR: The database rejected the operation. (server code 2 BadValue) ${SYNTAX_HINT}`);
      });

      it('gives the generic text for a reply that carries a field value', () => {
        const mapped = toAgentError(serverError('unknown operator: ada@example.com has value $price', 2, 'BadValue'), undefined, { filter: { age: '$price' } });
        expect(mapped.operator).toBeUndefined();
        expect(errorText(mapped)).not.toContain('ada@example.com');
        expect(errorText(mapped)).not.toContain('Unknown');
      });

      it('gives the generic text when no input was passed', () => {
        expect(toAgentError(serverError('unknown operator: $gte2', 2)).operator).toBeUndefined();
      });

      it('names nothing on a code that is not about an unknown operator', () => {
        const mapped = toAgentError(serverError('Sort exceeded memory limit; $gte2', 292), undefined, { filter: { $gte2: 1 } });
        expect(mapped.operator).toBeUndefined();
      });

      it('leaves the server message out of the text even when it names a token', () => {
        const mapped = toAgentError(serverError('unknown operator: $gte2 in payroll.salaries', 2), undefined, { filter: { $gte2: 1 } });
        expect(errorText(mapped)).not.toContain('payroll');
      });
    });

    it('ignores a code that is not an integer', () => {
      expect(toAgentError(Object.assign(new MongoParseError('x'), { code: 1.5 })).serverCode).toBeUndefined();
      expect(toAgentError(Object.assign(new MongoParseError('x'), { code: '13' })).serverCode).toBeUndefined();
    });
  });

  describe('a schema failure', () => {
    it('says what is wrong at each path and never repeats a received value', () => {
      const schema = z.strictObject({ limit: z.number().int().max(200), mode: z.enum(['a', 'b']) });
      const input = { limit: 'secret-value-42', mode: 'secret-value-42', extra: 'secret-value-42' };
      const result = schema.safeParse(input);
      expect(result.success).toBe(false);
      const mapped = toAgentError(result.error, { input, allowedKeys: ['limit', 'mode'] });
      expect(mapped.code).toBe('INVALID_INPUT');
      expect(mapped.message).toBe(
        'limit: is a string. A number is accepted. mode: is not an accepted value. One of a, b is accepted. input: has the unknown field extra. The fields accepted are: limit, mode.',
      );
      expect(mapped.message).not.toContain('secret-value-42');
    });

    it('still maps without a context, naming no allowed fields', () => {
      const bad = z.strictObject({}).safeParse({ extra: 1 });
      expect(toAgentError(bad.error).message).toBe('input: has the unknown field extra. No fields are accepted.');
    });
  });
});

describe('errorText', () => {
  it('is the code, a colon and the message', () => {
    expect(errorText({ code: 'NOT_SHARED', message: 'm' })).toBe('NOT_SHARED: m');
  });

  it('adds the server code, then the name, then the hint, in that order', () => {
    expect(errorText({ code: 'DB_ERROR', message: 'm', serverCode: 26, codeName: 'NamespaceNotFound' })).toBe(
      'DB_ERROR: m (server code 26 NamespaceNotFound) Hint: The namespace does not exist; list_collections shows those that do.',
    );
  });
});

describe('stackFrames', () => {
  const frames = (...lines: string[]) => lines.map((line) => `    at ${line}`);
  const withStack = (message: string, stack: string): Error => Object.assign(new Error(message), { stack });

  it('returns the frames of a real error and never the lines that hold its message', () => {
    const err = new Error('first-line-LEAKMSG\nsecond-line-LEAKMSG');
    const found = stackFrames(err);
    expect(found.length).toBeGreaterThan(0);
    for (const frame of found) expect(frame).toMatch(/^at /);
    expect(found.join('\n')).not.toContain('LEAKMSG');
  });

  it('drops a message line that looks like a frame and passes the frame pattern', () => {
    const message = 'x\n    at evil (/secret-host/db.js:1:1)';
    const err = withStack(message, `Error: ${message}\n${frames('real (/app/main.js:10:5)').join('\n')}`);
    expect(stackFrames(err)).toEqual(['at real (/app/main.js:10:5)']);
  });

  it('drops a message line that looks like a frame but does not pass the frame pattern', () => {
    const message = 'x\n    at evil (secret-host:1:1)';
    const err = withStack(message, `Error: ${message}\n${frames('real (/app/main.js:10:5)').join('\n')}`);
    const found = stackFrames(err);
    expect(found).toEqual(['at real (/app/main.js:10:5)']);
    expect(JSON.stringify(found)).not.toContain('secret');
  });

  it('cuts the message by its line count when the stack does not begin with it', () => {
    const message = 'a\n    at evil (/secret-host/db.js:1:1)\nc';
    const err = withStack(message, `Wrapped\n    at evil (/secret-host/db.js:1:1)\nc\n${frames('real (/app/main.js:10:5)').join('\n')}`);
    expect(stackFrames(err)).toEqual(['at real (/app/main.js:10:5)']);
  });

  it('keeps the shapes a Node frame takes', () => {
    const err = withStack(
      'm',
      ['Error: m', ...frames(
        'fn (/app/a.js:1:2)',
        '/app/b.js:3:4',
        'async Object.run (file:///app/c.mjs:5:6)',
        'new Thing (node:internal/mod:7:8)',
        'win (C:\\app\\d.js:9:10)',
        '<anonymous>',
        'nowhere (secret-host:1:1)',
      )].join('\n'),
    );
    expect(stackFrames(err)).toEqual([
      'at fn (/app/a.js:1:2)',
      'at /app/b.js:3:4',
      'at async Object.run (file:///app/c.mjs:5:6)',
      'at new Thing (node:internal/mod:7:8)',
      'at win (C:\\app\\d.js:9:10)',
    ]);
  });

  it('skips a line too long to be a frame', () => {
    const long = `at fn (/app/${'x'.repeat(600)}.js:1:1)`;
    expect(stackFrames(withStack('m', `Error: m\n    ${long}`))).toEqual([]);
  });

  it('keeps at most eight frames', () => {
    const err = withStack('x', ['Error: x', ...frames(...Array.from({ length: 20 }, (_v, i) => `fn${i} (/app/file.ts:${i}:1)`))].join('\n'));
    expect(stackFrames(err)).toEqual(Array.from({ length: 8 }, (_v, i) => `at fn${i} (/app/file.ts:${i}:1)`));
  });

  it('is empty for anything that is not an Error with a stack', () => {
    expect(stackFrames('x')).toEqual([]);
    expect(stackFrames(null)).toEqual([]);
    const noStack = new Error('x');
    noStack.stack = undefined;
    expect(stackFrames(noStack)).toEqual([]);
  });
});

describe('the default messages', () => {
  it('tells the Agent the user was asked to open it, and how to find out when it is open', () => {
    expect(defaultAgentMessage('NOT_OPEN')).toBe(
      "This Connection is not open. L'Atelier has asked the user to open it. Call list_connections to see when its state is \"available\", or ask the user to tell you when it is open.",
    );
  });
  it('ends the asked text with the Connection link, so the user can be pointed at it', () => {
    const id = '2b1f6a3e-6f0e-4c1e-9b7a-0d6f7b5e9a11';
    expect(notOpenAskedMessage(id)).toBe(`${defaultAgentMessage('NOT_OPEN')} The user can open it from latelier://connection/${id}.`);
  });
  it('keeps the asked text alone for an id that is not one of the app\'s own', () => {
    expect(notOpenAskedMessage('conn-1')).toBe(defaultAgentMessage('NOT_OPEN'));
  });
  it('tells the Agent not to retry once the user chose not to open it', () => {
    expect(NOT_OPEN_DECLINED_MESSAGE).toBe(
      'The Connection is shared but not open, and the user chose not to open it now. Do not retry unless the user asks you to.',
    );
  });
  it('says the same thing for an unknown and an unshared Connection, and what to do next', () => {
    expect(defaultAgentMessage('NOT_SHARED')).toBe('No shared Connection has this id. Call list_connections for the ids you can use.');
  });
  it('names the token and Agent Access together, since an Agent cannot tell which went', () => {
    expect(defaultAgentMessage('ACCESS_OFF')).toBe('This Agent Token is no longer valid, or Agent Access is off.');
  });
  it('names what is never readable', () => {
    expect(defaultAgentMessage('NAMESPACE_DENIED')).toBe(
      'The admin, local and config databases and system.* collections are never readable by Agents.',
    );
  });
  it('states the concurrency limits on BUSY', () => {
    expect(defaultAgentMessage('BUSY')).toBe(
      'Too many Agent operations on this Connection: 2 run at once and up to 16 more wait. Try again in a few seconds.',
    );
  });
  it('gives the two CANCELLED texts', () => {
    expect(defaultAgentMessage('CANCELLED')).toBe('The client cancelled this call.');
    expect(CONNECTION_STOPPED_MESSAGE).toBe('The Connection was closed or stopped being shared while this call ran.');
  });
  it('says a failed Read Log write is not the query’s fault', () => {
    expect(RECORD_FAILED_MESSAGE).toBe(
      "L'Atelier could not record this call in its Agent Read Log, so it returned no data. Not caused by your query.",
    );
  });
  it('tells the Agent a declined pair is final', () => {
    expect(defaultAgentMessage('PROPOSAL_DECLINED')).toBe('The user declined this relation. Do not propose it again.');
  });
  it('names no rule when the source field is already covered', () => {
    expect(defaultAgentMessage('ALREADY_CONFIGURED')).toBe('A Reference Rule already covers this source field.');
  });
  it('states the cap of open Proposals', () => {
    expect(defaultAgentMessage('PROPOSAL_LIMIT')).toBe('This Agent already has 20 open Proposals. Wait until the user decides some of them.');
  });

  it("words show_query's two refusals as X27 §17.2 gives them", () => {
    expect(defaultAgentMessage('QUERY_DECLINED')).toBe('The user declined to look at this query, and it stays declined until L\'Atelier restarts. Do not show it again.');
    expect(defaultAgentMessage('QUERY_LIMIT')).toBe('This session already has 5 queries waiting for the user. Wait until the user opens or declines some of them.');
  });
});

describe('the code list', () => {
  it('is the nineteen stable codes and every one has a default message', () => {
    expect([...AGENT_ERROR_CODES].sort((a, b) => a.localeCompare(b))).toEqual(
      [
        'ACCESS_OFF', 'ALREADY_CONFIGURED', 'BUSY', 'CANCELLED', 'DB_ERROR', 'INTERNAL', 'INVALID_INPUT', 'JS_NOT_ALLOWED',
        'NAMESPACE_DENIED', 'NOT_OPEN', 'NOT_SHARED', 'NOTE_HAS_VALUE', 'PROPOSAL_DECLINED', 'PROPOSAL_LIMIT', 'QUERY_DECLINED', 'QUERY_LIMIT',
        'STAGE_NOT_ALLOWED', 'TIMEOUT', 'UNREACHABLE',
      ],
    );
    for (const code of AGENT_ERROR_CODES) expect(defaultAgentMessage(code).length).toBeGreaterThan(5);
  });
});
