import { describe, it, expect } from 'vitest';
import { misspeltSentence, misspeltToken } from '../../electron/agent/misspeltOperator';

const BAD_VALUE = 2;
const INVALID_PIPELINE_OPERATOR = 168;
const UNRECOGNIZED_STAGE = 40324;
const UNKNOWN_EXPRESSION = 31325;
const UNKNOWN_GROUP_OPERATOR = 15952;

/** `{ $x: 1 }` wrapped in `depth` levels of an ordinary key, so the `$x` object sits at that depth. */
function nested(depth: number): Record<string, unknown> {
  let value: Record<string, unknown> = { $x: 1 };
  for (let i = 0; i < depth; i += 1) value = { a: value };
  return value;
}

describe('misspeltToken', () => {
  describe('an operator in a filter, projection or sort', () => {
    it('names a misspelt query operator the reply calls unknown', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', { filter: { age: { $gte2: 3 } } })).toEqual({ token: '$gte2', kind: 'operator' });
    });

    it('names a misspelt top-level operator', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown top level operator: $nor2', { filter: { $nor2: [] } })).toEqual({ token: '$nor2', kind: 'operator' });
    });

    it('reads the phrase whatever its case', () => {
      expect(misspeltToken(BAD_VALUE, 'Unknown Operator: $gte2', { filter: { a: { $gte2: 1 } } })?.token).toBe('$gte2');
    });

    it('finds the token however deep in an array or object of the filter it sits', () => {
      const filter = { $and: [{ a: 1 }, { $or: [{ b: { $gte2: 1 } }] }] };
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', { filter })?.token).toBe('$gte2');
    });

    it.each(['projection', 'sort', 'filter'])('looks in the %s', (field) => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', { [field]: { a: { $gte2: 1 } } })?.token).toBe('$gte2');
    });

    it('names an unknown expression in a projection, with the server\'s own wording', () => {
      expect(misspeltToken(UNKNOWN_EXPRESSION, 'Unknown expression $foo', { projection: { n: { $foo: 1 } } })).toEqual({ token: '$foo', kind: 'operator' });
      expect(misspeltToken(UNKNOWN_EXPRESSION, 'Invalid $project :: caused by :: Unknown expression $multply', { pipeline: [{ $project: { m: { $multply: [1] } } }] })?.token).toBe('$multply');
    });

    it('names an unknown accumulator in a $group', () => {
      const input = { pipeline: [{ $group: { _id: null, x: { $sumz: '$n' } } }] };
      expect(misspeltToken(UNKNOWN_GROUP_OPERATOR, "unknown group operator '$sumz'", input)).toEqual({ token: '$sumz', kind: 'operator' });
    });

    it('names an unknown expression operator on a code that always means it', () => {
      const input = { pipeline: [{ $project: { a: { $multply: [1, 2] } } }] };
      expect(misspeltToken(INVALID_PIPELINE_OPERATOR, "Unrecognized expression '$multply'", input)).toEqual({ token: '$multply', kind: 'operator' });
    });
  });

  describe('a stage in a pipeline', () => {
    it('names a misspelt stage as a stage on the code for an unrecognised stage', () => {
      expect(misspeltToken(UNRECOGNIZED_STAGE, "Unrecognized pipeline stage name: '$macth'", { pipeline: [{ $macth: {} }] })).toEqual({
        token: '$macth',
        kind: 'stage',
      });
    });

    it('calls a stage a stage on that code even when the token is not a key of a top-level stage', () => {
      const input = { pipeline: [{ $facet: { out: [{ $macth: {} }] } }] };
      expect(misspeltToken(UNRECOGNIZED_STAGE, "Unrecognized pipeline stage name: '$macth'", input)?.kind).toBe('stage');
    });

    it('calls a top-level stage key a stage on the other codes too', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown top level operator: $macth', { pipeline: [{ $macth: {} }] })?.kind).toBe('stage');
      expect(misspeltToken(INVALID_PIPELINE_OPERATOR, "Unrecognized expression '$macth'", { pipeline: [{ $macth: {} }] })?.kind).toBe('stage');
    });

    it('calls a nested operator an operator, though a stage of that name exists elsewhere in the pipeline', () => {
      const input = { pipeline: [{ $project: { a: { $foo: 1 } } }] };
      expect(misspeltToken(INVALID_PIPELINE_OPERATOR, "Unrecognized expression '$foo'", input)?.kind).toBe('operator');
    });

    it('ignores a pipeline element that is not an object', () => {
      const input = { pipeline: [1, null, ['$macth'], { $macth: {} }] };
      expect(misspeltToken(UNRECOGNIZED_STAGE, "Unrecognized pipeline stage name: '$macth'", input)?.token).toBe('$macth');
    });
  });

  describe('what is never named', () => {
    it('gives nothing for a token the Agent did not send', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $secret', { filter: { a: { $gte2: 1 } } })).toBeNull();
    });

    it('gives nothing when the Agent sent no operator at all', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', { filter: { a: 1 } })).toBeNull();
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', {})).toBeNull();
    });

    it('does not count a string value that looks like an operator', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $price', { filter: { a: '$price' } })).toBeNull();
      expect(misspeltToken(UNRECOGNIZED_STAGE, "Unrecognized pipeline stage name: '$price'", { pipeline: [{ $project: { a: '$price' } }] })).toBeNull();
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $in', { filter: { a: ['$in'] } })).toBeNull();
    });

    it('does not count a `$` key outside filter, projection, sort and pipeline', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', { collection: { $gte2: 1 } })).toBeNull();
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', { database: { $gte2: 1 }, filter: {} })).toBeNull();
    });

    it('gives nothing for a reply that carries a field value and no token of the Agent', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: ada@example.com in payroll.salaries', { filter: { a: { $gte2: 1 } } })).toBeNull();
    });

    it('gives nothing on a code or phrase that does not say an operator is unknown', () => {
      const input = { filter: { a: { $gte2: 1 } } };
      expect(misspeltToken(BAD_VALUE, 'bad value for $gte2', input)).toBeNull();
      expect(misspeltToken(9, 'unknown operator: $gte2', input)).toBeNull();
      expect(misspeltToken(292, 'unknown operator: $gte2', input)).toBeNull();
      expect(misspeltToken(13, "Unrecognized pipeline stage name: '$gte2'", input)).toBeNull();
      // These two codes cover other failures too: only their own wording counts.
      expect(misspeltToken(UNKNOWN_EXPRESSION, 'Invalid $project :: $gte2 must be an object', input)).toBeNull();
      expect(misspeltToken(UNKNOWN_GROUP_OPERATOR, 'a group needs an _id near $gte2', input)).toBeNull();
    });

    it.each([undefined, null, 'filter', 7, ['$gte2'], [{ filter: { $gte2: 1 } }]])('gives nothing for an input that is %j', (input) => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2', input)).toBeNull();
    });

    it('takes a token whole: the longer run in the reply is not the shorter key', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2abc', { filter: { a: { $gte2: 1 } } })).toBeNull();
    });

    it('stops a token after the characters a name can hold', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2.secret', { filter: { a: { $gte2: 1 } } })?.token).toBe('$gte2');
      expect(misspeltToken(BAD_VALUE, "unknown operator: $gte2'", { filter: { a: { $gte2: 1 } } })?.token).toBe('$gte2');
    });

    it('does not name a key that is not made of word characters', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte-2', { filter: { a: { '$gte-2': 1 } } })).toBeNull();
    });
  });

  describe('which token', () => {
    it('is the first in the reply that the Agent sent', () => {
      const input = { filter: { a: { $in: [1], $gte2: 1 } } };
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $gte2 (near $in)', input)?.token).toBe('$gte2');
      expect(misspeltToken(BAD_VALUE, '$in is fine; unknown operator: $gte2', input)?.token).toBe('$gte2');
    });

    it('skips a token in the reply that the Agent did not send', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $other near $gte2', { filter: { $gte2: 1 } })?.token).toBe('$gte2');
    });
  });

  describe('the wording the token follows', () => {
    it('ignores a token the reply names before it says something is unknown, such as the stage the failure was in', () => {
      const input = { pipeline: [{ $project: { m: { $multply: [1] } } }] };
      expect(misspeltToken(UNKNOWN_EXPRESSION, 'Invalid $project :: caused by :: Unknown expression $multply', input)?.token).toBe('$multply');
      expect(misspeltToken(INVALID_PIPELINE_OPERATOR, "Invalid $project :: caused by :: Unrecognized expression '$multply'", input)?.token).toBe('$multply');
    });

    it('gives nothing when the only token of the Agent comes before the wording', () => {
      expect(misspeltToken(BAD_VALUE, 'near $gte2: unknown operator: $other', { filter: { $gte2: 1 } })).toBeNull();
    });

    it('needs the wording on every code', () => {
      const input = { pipeline: [{ $macth: {} }] };
      expect(misspeltToken(UNRECOGNIZED_STAGE, 'something failed at $macth', input)).toBeNull();
      expect(misspeltToken(INVALID_PIPELINE_OPERATOR, 'something failed at $macth', input)).toBeNull();
    });
  });

  describe('bounds', () => {
    it('accepts 64 characters after the `$` and not 65', () => {
      const ok = `$${'a'.repeat(64)}`;
      const long = `$${'a'.repeat(65)}`;
      expect(misspeltToken(BAD_VALUE, `unknown operator: ${ok}`, { filter: { [ok]: 1 } })?.token).toBe(ok);
      expect(misspeltToken(BAD_VALUE, `unknown operator: ${long}`, { filter: { [long]: 1 } })).toBeNull();
    });

    it('walks 64 levels of the input and not a 65th', () => {
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $x', { filter: nested(63) })?.token).toBe('$x');
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $x', { filter: nested(64) })?.token).toBe('$x');
      expect(misspeltToken(BAD_VALUE, 'unknown operator: $x', { filter: nested(65) })).toBeNull();
    });

    it('reads the first 8192 characters of a reply and no more', () => {
      const lead = 'unknown operator: ';
      const input = { filter: { $x: 1 } };
      const within = `${lead}${' '.repeat(8192 - lead.length - 2)}$x`;
      const past = `${lead}${' '.repeat(8192 - lead.length - 1)}$x`;
      expect(within).toHaveLength(8192);
      expect(misspeltToken(BAD_VALUE, within, input)?.token).toBe('$x');
      expect(misspeltToken(BAD_VALUE, `${past}`, input)).toBeNull();
    });

    it('does not find the phrase past that point either', () => {
      expect(misspeltToken(BAD_VALUE, `${' '.repeat(8192)}unknown operator: $x`, { filter: { $x: 1 } })).toBeNull();
    });
  });
});

describe('misspeltSentence', () => {
  it('words an operator and a stage', () => {
    expect(misspeltSentence({ token: '$gte2', kind: 'operator' })).toBe('Unknown operator $gte2.');
    expect(misspeltSentence({ token: '$macth', kind: 'stage' })).toBe('Unknown stage $macth.');
  });

  it('is null when nothing was found', () => {
    expect(misspeltSentence(null)).toBeNull();
  });
});
