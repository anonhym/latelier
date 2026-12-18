import { describe, it, expect, vi } from 'vitest';
import {
  buildAppLink,
  linkFromArgv,
  registerAppLinkScheme,
  MAX_APP_LINK_LENGTH,
  MAX_APP_LINK_NAME,
  parseAppLink,
} from '../../electron/links/appLink';

const ID = '123e4567-e89b-42d3-a456-426614174000';
const INVALID = { kind: 'invalid' };

describe('parseAppLink: the five targets', () => {
  it('reads a Connection link', () => {
    expect(parseAppLink(`latelier://connection/${ID}`)).toEqual({ kind: 'connection', connectionId: ID });
  });

  it('reads a collection link and decodes its names', () => {
    expect(parseAppLink(`latelier://collection/${ID}/sales%2F2026/order%20lines`)).toEqual({
      kind: 'collection',
      connectionId: ID,
      database: 'sales/2026',
      collection: 'order lines',
    });
  });

  it('reads a Proposal, a session and a call link', () => {
    expect(parseAppLink(`latelier://proposal/${ID}`)).toEqual({ kind: 'proposal', proposalId: ID });
    expect(parseAppLink(`latelier://session/${ID}`)).toEqual({ kind: 'session', sessionId: ID });
    expect(parseAppLink(`latelier://call/${ID}`)).toEqual({ kind: 'call', callId: ID });
  });

  it('compares the scheme and the target without case', () => {
    expect(parseAppLink(`LATELIER://Session/${ID}`)).toEqual({ kind: 'session', sessionId: ID });
    expect(parseAppLink(`Latelier://COLLECTION/${ID}/db/c`)).toEqual({ kind: 'collection', connectionId: ID, database: 'db', collection: 'c' });
  });
});

describe('parseAppLink: what it refuses', () => {
  it.each([
    ['a number', 42],
    ['null', null],
    ['undefined', undefined],
    ['an object', { kind: 'session' }],
    ['an empty string', ''],
  ])('refuses %s', (_label, raw) => {
    expect(parseAppLink(raw)).toEqual(INVALID);
  });

  it('reads a link at the length cap and refuses one character past it', () => {
    // Names under their own cap, encoded long: 250 + 47 two-byte letters and 206 plain ones.
    const database = encodeURIComponent('é'.repeat(250));
    const collection = encodeURIComponent('é'.repeat(47)) + 'a'.repeat(206);
    const atCap = `latelier://collection/${ID}/${database}/${collection}`;
    expect(atCap).toHaveLength(MAX_APP_LINK_LENGTH);
    expect(parseAppLink(atCap)).toMatchObject({ kind: 'collection' });
    expect(parseAppLink(`${atCap}a`)).toEqual(INVALID);
  });

  it.each([
    ['a space', `latelier://session/ ${ID}`],
    ['a tab', `latelier://session/\t${ID}`],
    ['a line break', `latelier://session/${ID}\n`],
    ['a DEL', `latelier://session/${ID}\u007f`],
    ['a non-ASCII letter', `latelier://collection/${ID}/db/café`],
    ['a query string', `latelier://session/${ID}?filter=x`],
    ['an empty query string', `latelier://session/${ID}?`],
    ['a fragment', `latelier://session/${ID}#top`],
  ])('refuses %s', (_label, raw) => {
    expect(parseAppLink(raw)).toEqual(INVALID);
  });

  it.each([
    ['another scheme', `https://session/${ID}`],
    ['no slashes after the scheme', `latelier:session/${ID}`],
    ['one slash after the scheme', `latelier:/session/${ID}`],
    ['the scheme as a suffix', `xlatelier://session/${ID}`],
    ['another scheme of the same length', `notlatel://session/${ID}`],
    ['a leading space', ` latelier://session/${ID}`],
  ])('refuses %s', (_label, raw) => {
    expect(parseAppLink(raw)).toEqual(INVALID);
  });

  it.each([
    ['an unknown target', `latelier://query/${ID}`],
    ['no target', `latelier:///${ID}`],
    ['no id', 'latelier://session'],
    ['an empty id', 'latelier://session/'],
    ['a trailing slash', `latelier://session/${ID}/`],
    ['an extra segment', `latelier://session/${ID}/more`],
    ['a user before the target', `latelier://me@session/${ID}`],
    ['a port after the target', `latelier://session:80/${ID}`],
  ])('refuses %s', (_label, raw) => {
    expect(parseAppLink(raw)).toEqual(INVALID);
  });

  it.each([
    ['uppercase', ID.toUpperCase()],
    ['one character short', ID.slice(1)],
    ['one character long', `${ID}0`],
    ['no dashes', ID.replaceAll('-', '')],
    ['dashes only', '-'.repeat(36)],
    ['a dash out of place', `${ID.slice(0, 7)}-${ID.slice(7, 8)}${ID.slice(9)}`],
    ['a letter past f', ID.replace('a', 'g')],
    ['a whole id with a character before it', `x${ID}`],
  ])('refuses an id that is %s', (_label, id) => {
    expect(parseAppLink(`latelier://session/${id}`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://connection/${id}`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://proposal/${id}`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://call/${id}`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://collection/${id}/db/c`)).toEqual(INVALID);
  });

  it('refuses a collection link with too few or too many segments', () => {
    expect(parseAppLink(`latelier://collection/${ID}/db`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://collection/${ID}/db/c/d`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://connection/${ID}/db/c`)).toEqual(INVALID);
  });

  it.each([
    ['an empty database', `latelier://collection/${ID}//c`],
    ['an empty collection', `latelier://collection/${ID}/db/`],
    ['a malformed escape', `latelier://collection/${ID}/db/%`],
    ['an invalid UTF-8 escape', `latelier://collection/${ID}/%ED%A0%80/c`],
    ['an encoded NUL', `latelier://collection/${ID}/db/a%00b`],
    ['an encoded line break', `latelier://collection/${ID}/a%0Ab/c`],
    ['an encoded bidi override', `latelier://collection/${ID}/db/a%E2%80%AEb`],
    ['an encoded line separator', `latelier://collection/${ID}/db/a%E2%80%A8b`],
  ])('refuses a collection link with %s', (_label, raw) => {
    expect(parseAppLink(raw)).toEqual(INVALID);
  });

  it('takes a name of the cap length and refuses one past it, counted decoded', () => {
    const at = 'é'.repeat(MAX_APP_LINK_NAME);
    expect(parseAppLink(`latelier://collection/${ID}/${encodeURIComponent(at)}/c`)).toMatchObject({ database: at });
    expect(parseAppLink(`latelier://collection/${ID}/db/${encodeURIComponent(at)}`)).toMatchObject({ collection: at });
    const past = `${at}é`;
    expect(parseAppLink(`latelier://collection/${ID}/${encodeURIComponent(past)}/c`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://collection/${ID}/db/${encodeURIComponent(past)}`)).toEqual(INVALID);
  });

  it('does not resolve dot segments, and refuses a name that is only dots', () => {
    expect(parseAppLink(`latelier://collection/${ID}/../..`)).toEqual(INVALID);
    expect(parseAppLink(`latelier://collection/${ID}/..a/a..`)).toEqual({ kind: 'collection', connectionId: ID, database: '..a', collection: 'a..' });
  });
});

describe('buildAppLink', () => {
  it('writes each target', () => {
    expect(buildAppLink({ kind: 'connection', connectionId: ID })).toBe(`latelier://connection/${ID}`);
    expect(buildAppLink({ kind: 'proposal', proposalId: ID })).toBe(`latelier://proposal/${ID}`);
    expect(buildAppLink({ kind: 'session', sessionId: ID })).toBe(`latelier://session/${ID}`);
    expect(buildAppLink({ kind: 'call', callId: ID })).toBe(`latelier://call/${ID}`);
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: 'a/b', collection: 'c d' })).toBe(
      `latelier://collection/${ID}/a%2Fb/c%20d`,
    );
  });

  it('refuses an id that is not one of the app\u2019s own', () => {
    expect(buildAppLink({ kind: 'connection', connectionId: 'c1' })).toBeNull();
    expect(buildAppLink({ kind: 'proposal', proposalId: 'p1' })).toBeNull();
    expect(buildAppLink({ kind: 'session', sessionId: 's1' })).toBeNull();
    expect(buildAppLink({ kind: 'call', callId: 'x' })).toBeNull();
    expect(buildAppLink({ kind: 'collection', connectionId: 'c1', database: 'db', collection: 'c' })).toBeNull();
  });

  it('refuses a name a link may not carry', () => {
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: '', collection: 'c' })).toBeNull();
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: 'db', collection: '' })).toBeNull();
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: 'a\u0000b', collection: 'c' })).toBeNull();
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: 'db', collection: 'x'.repeat(MAX_APP_LINK_NAME + 1) })).toBeNull();
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: 'db', collection: 'x'.repeat(MAX_APP_LINK_NAME) })).not.toBeNull();
  });
});

describe('names that name nothing', () => {
  it('refuses a name of only dots or only whitespace, to read and to write', () => {
    for (const bad of ['.', '..', '...', ' ', '   ', '\u00a0', '\u00a0\u00a0', '\u2003']) {
      const encoded = encodeURIComponent(bad);
      expect(parseAppLink(`latelier://collection/${ID}/${encoded}/orders`)).toEqual(INVALID);
      expect(parseAppLink(`latelier://collection/${ID}/shop/${encoded}`)).toEqual(INVALID);
      expect(buildAppLink({ kind: 'collection', connectionId: ID, database: bad, collection: 'orders' })).toBeNull();
      expect(buildAppLink({ kind: 'collection', connectionId: ID, database: 'shop', collection: bad })).toBeNull();
    }
  });

  it('still takes a name that merely holds dots or spaces', () => {
    for (const ok of ['a.b', '.hidden', 'a b', ' a', '..a', 'a..']) {
      const text = buildAppLink({ kind: 'collection', connectionId: ID, database: ok, collection: 'c' });
      expect(parseAppLink(text)).toEqual({ kind: 'collection', connectionId: ID, database: ok, collection: 'c' });
    }
  });
});

describe('buildAppLink: the length cap', () => {
  it('answers null for a link the parser would refuse as too long, and writes one at the cap', () => {
    // CJK letters encode to nine characters each: two 256-letter names are far past the cap.
    const long = '\u540d'.repeat(200);
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: long, collection: long })).toBeNull();
    // A name at the 256 limit is itself too long to encode into one link.
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: '\u540d'.repeat(MAX_APP_LINK_NAME), collection: 'c' })).toBeNull();
    const text = buildAppLink({ kind: 'collection', connectionId: ID, database: long, collection: 'c' });
    expect(text).not.toBeNull();
    expect(text!.length).toBeLessThanOrEqual(MAX_APP_LINK_LENGTH);
    expect(parseAppLink(text)).toEqual({ kind: 'collection', connectionId: ID, database: long, collection: 'c' });
  });

  it('writes a link of exactly the cap and refuses one longer by a character', () => {
    const fixed = `latelier://collection/${ID}//`.length;
    const room = MAX_APP_LINK_LENGTH - fixed - 1; // what the database name may take once the collection is `c`
    const n = Math.floor(room / 9);
    const database = '\u540d'.repeat(n) + 'a'.repeat(room - 9 * n);
    const at = buildAppLink({ kind: 'collection', connectionId: ID, database, collection: 'c' });
    expect(at!.length).toBe(MAX_APP_LINK_LENGTH);
    expect(parseAppLink(at)).toEqual({ kind: 'collection', connectionId: ID, database, collection: 'c' });
    expect(buildAppLink({ kind: 'collection', connectionId: ID, database: database + 'a', collection: 'c' })).toBeNull();
  });
});

describe('registerAppLinkScheme', () => {
  const app = (isPackaged: boolean, result = true) => ({ isPackaged, setAsDefaultProtocolClient: vi.fn(() => result) });

  it('never asks the OS for the scheme from a dev build or a test instance', () => {
    for (const [isPackaged, isTest] of [
      [false, false],
      [false, true],
      [true, true],
    ] as const) {
      const a = app(isPackaged);
      expect(registerAppLinkScheme(a, isTest)).toBe('skipped');
      expect(a.setAsDefaultProtocolClient).not.toHaveBeenCalled();
    }
  });

  it('registers the scheme for an installed build, and reports a refusal', () => {
    const ok = app(true);
    expect(registerAppLinkScheme(ok, false)).toBe('registered');
    expect(ok.setAsDefaultProtocolClient).toHaveBeenCalledWith('latelier');
    expect(registerAppLinkScheme(app(true, false), false)).toBe('failed');
  });
});

describe('linkFromArgv', () => {
  it('finds the first latelier: argument, without case', () => {
    expect(linkFromArgv(['/app/latelier', '--flag', `LATELIER://session/${ID}`, `latelier://call/${ID}`])).toBe(`LATELIER://session/${ID}`);
  });

  it('answers null when no argument is a link', () => {
    expect(linkFromArgv(['/app/latelier', '--latelier:', 'xlatelier://session'])).toBeNull();
    expect(linkFromArgv([])).toBeNull();
  });

  it('takes a bare scheme as a link, for the parser to refuse', () => {
    expect(linkFromArgv(['latelier:'])).toBe('latelier:');
  });

  it('prefers the first argument that parses over an earlier one that does not', () => {
    expect(linkFromArgv(['latelier://nothing/here', `latelier://call/${ID}`, `latelier://session/${ID}`])).toBe(`latelier://call/${ID}`);
  });

  it('falls back to the first latelier: argument so a bad link still reports as bad', () => {
    expect(linkFromArgv(['--x', 'latelier://nothing/here', 'latelier://also/bad'])).toBe('latelier://nothing/here');
  });
});
