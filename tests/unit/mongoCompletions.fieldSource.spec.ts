import { describe, it, expect, vi, afterEach } from 'vitest';
import { CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import { parsedJsState } from '../helpers/parsedState';

// sampleSchemaSource only ever resolves with fields, and swallows a failed
// fetch, so both cases here need the module mocked.

function realCtx(doc: string, cursor: string = '█'): CompletionContext {
  const pos = doc.indexOf(cursor);
  if (pos < 0) throw new Error(`cursor token ${cursor} not found in doc`);
  const stripped = doc.slice(0, pos) + doc.slice(pos + cursor.length);
  return new CompletionContext(parsedJsState(stripped), pos, false);
}

function labels(result: CompletionResult | null): string[] {
  return result?.options.map((o) => o.label) ?? [];
}

describe('mongoCompletionSource — fields, mocked sampleSchemaSource', () => {
  afterEach(() => {
    vi.doUnmock('../../src/features/fieldSuggestions/sources');
    vi.resetModules();
  });

  it('keeps only kind: "field" suggestions, dropping operator/value entries', async () => {
    vi.resetModules();
    vi.doMock('../../src/features/fieldSuggestions/sources', async (importOriginal) => {
      const actual =
        await importOriginal<typeof import('../../src/features/fieldSuggestions/sources')>();
      return {
        ...actual,
        sampleSchemaSource: vi.fn(async () => [
          { kind: 'field', path: 'name', source: 'test' },
          { kind: 'operator', name: '$eq', class: 'query', source: 'test' },
          { kind: 'value', value: 1, display: '1', source: 'test' },
        ]),
      };
    });
    const { mongoCompletionSource } = await import(
      '../../src/components/scriptEditor/mongoCompletions'
    );
    const source = mongoCompletionSource({
      getCollections: () => [],
      getFieldContext: () => ({ connectionId: 'c1', dbName: 'mydb' }),
    });
    const result = (await source(realCtx('db.users.find().sort({ █ })'))) as CompletionResult | null;
    expect(result).not.toBeNull();
    expect(labels(result)).toContain('name');
    // The mocked entries of another kind have no path, so they would show as
    // options with no label: the count is what catches them.
    expect(result!.options).toHaveLength(1);
    expect(result!.options.every((o) => o.label !== undefined)).toBe(true);
  });

  it('resolves to null when sampleSchemaSource rejects', async () => {
    vi.resetModules();
    vi.doMock('../../src/features/fieldSuggestions/sources', async (importOriginal) => {
      const actual =
        await importOriginal<typeof import('../../src/features/fieldSuggestions/sources')>();
      return {
        ...actual,
        sampleSchemaSource: vi.fn(async () => {
          throw new Error('boom');
        }),
      };
    });
    const { mongoCompletionSource } = await import(
      '../../src/components/scriptEditor/mongoCompletions'
    );
    const source = mongoCompletionSource({
      getCollections: () => [],
      getFieldContext: () => ({ connectionId: 'c1', dbName: 'mydb' }),
    });
    const result = await source(realCtx('db.users.find().sort({ █ })'));
    expect(result).toBeNull();
  });
});
