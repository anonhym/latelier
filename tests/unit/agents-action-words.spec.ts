// X30 §8: one word per action across the toasts, Needs you and the Proposal card and strip.
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as words from '../../src/features/agents/actionWords';

const RETIRED = ['Later', 'Never for this pair'];
const DIR = join(__dirname, '../../src/features/agents');

describe('the action words', () => {
  it('are the table of X30 §8', () => {
    expect({ ...words }).toEqual({ NOT_NOW: 'Not now', MOVE_BACK: 'Move back', DECLINE: 'Decline', REVIEW: 'Review', OPEN: 'Open' });
  });

  it('never include a retired word', () => {
    for (const value of Object.values(words)) expect(RETIRED).not.toContain(value);
  });
});

describe('the Agents sources', () => {
  const files = readdirSync(DIR).filter((f) => /\.tsx?$/.test(f) && f !== 'actionWords.ts');

  it('reads some files, so the scan below is not vacuous', () => {
    expect(files.length).toBeGreaterThan(10);
  });

  it.each(files)('%s shows no retired word as a label, heading, title or dialog text', (file) => {
    const source = readFileSync(join(DIR, file), 'utf8');
    // Comments may still name the old words as history; only what renders counts.
    const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\{\/\*[\s\S]*?\*\/\}/g, '');
    for (const word of RETIRED) {
      // JSX text that starts with the word, on its own line or right after a tag.
      expect(code).not.toMatch(new RegExp(`(^|[>}])\\s*${word}\\b(?!\\w)`, 'm'));
      // Inside a longer label or sentence, as in `Move back or ${word}`.
      expect(code).not.toMatch(new RegExp(`['"\`][^'"\`\\n]*\\b${word}\\b[^'"\`\\n]*['"\`]`));
      // A string literal used as a label or a title, with or without a question mark.
      expect(code).not.toMatch(new RegExp(`['"\`]${word}\\??['"\`]`));
    }
  });
});
