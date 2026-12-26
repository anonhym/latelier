import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AppLink } from '@shared/types';
import { buildAppLink, MAX_APP_LINK_LENGTH, MAX_APP_LINK_NAME, parseAppLink } from '../../electron/links/appLink';
import { hasUnsafeChars } from '../../electron/agent/safeText';

const FIXED_ID = '3f2b8c1e-5a4d-4e6f-9b7a-0c1d2e3f4a5b';
const id = fc.uuid().map((u) => u.toLowerCase());
/** Any name a link may carry: full Unicode, `/`, `%`, dots and spaces included. */
const name = fc
  .oneof(
    fc.string({ unit: 'grapheme', minLength: 1, maxLength: 80 }),
    // CJK letters encode to nine characters each, so names this long can push a link past the length cap.
    fc.string({ unit: fc.integer({ min: 0x4e00, max: 0x9fff }).map((c) => String.fromCodePoint(c)), minLength: 1, maxLength: 256, size: 'max' }),
    fc.string({ unit: 'grapheme', minLength: 1, maxLength: 256, size: 'max' }),
  )
  .filter((s) => s.length <= MAX_APP_LINK_NAME && !hasUnsafeChars(s) && !/^(?:\.+|\s+)$/u.test(s));

const appLink: fc.Arbitrary<AppLink> = fc.oneof(
  id.map((connectionId) => ({ kind: 'connection' as const, connectionId })),
  fc.record({ kind: fc.constant('collection' as const), connectionId: id, database: name, collection: name }),
  id.map((proposalId) => ({ kind: 'proposal' as const, proposalId })),
  id.map((sessionId) => ({ kind: 'session' as const, sessionId })),
  id.map((callId) => ({ kind: 'call' as const, callId })),
);

describe('parseAppLink properties', () => {
  it('never throws on any value', () => {
    fc.assert(
      fc.property(fc.anything(), (raw) => {
        expect(() => parseAppLink(raw)).not.toThrow();
      }),
    );
  });

  it('never throws on any string, and answers a known kind', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'binary', maxLength: 3000 }), (raw) => {
        const kind = parseAppLink(raw).kind;
        expect(['connection', 'collection', 'proposal', 'session', 'call', 'invalid']).toContain(kind);
      }),
    );
  });

  it('never throws on strings that look like links', () => {
    const segment = fc.string({ unit: fc.constantFrom('a', '0', '-', '/', '%', 'E', 'D', '?', '#', '.', ' ', '\u0000', 'é'), maxLength: 60 });
    fc.assert(
      fc.property(fc.constantFrom('latelier://', 'LATELIER://', 'latelier:'), fc.constantFrom('connection/', 'collection/', 'session/', 'call/', 'proposal/', ''), segment, (scheme, target, rest) => {
        expect(() => parseAppLink(scheme + target + rest)).not.toThrow();
      }),
    );
  });

  it('reads back every link the app writes, and refuses to write only one the parser would refuse as too long', () => {
    let wrote = 0;
    let refused = 0;
    fc.assert(
      fc.property(appLink, (link) => {
        const text = buildAppLink(link);
        if (text === null) {
          // The only reason a generated link goes unwritten: its encoded names make it longer than the cap.
          expect(link.kind).toBe('collection');
          const c = link as Extract<AppLink, { kind: 'collection' }>;
          const length = `latelier://collection/${c.connectionId}/${encodeURIComponent(c.database)}/${encodeURIComponent(c.collection)}`.length;
          expect(length).toBeGreaterThan(MAX_APP_LINK_LENGTH);
          refused++;
          return;
        }
        expect(text.length).toBeLessThanOrEqual(MAX_APP_LINK_LENGTH);
        expect(parseAppLink(text)).toEqual(link);
        wrote++;
      }),
      // Random links can all fit, so one of each side always runs.
      {
        examples: [
          [{ kind: 'connection', connectionId: FIXED_ID }],
          [{ kind: 'collection', connectionId: FIXED_ID, database: 'shop', collection: '中'.repeat(MAX_APP_LINK_NAME) }],
        ],
      },
    );
    // Both sides ran: names that fit and names that do not.
    expect(wrote).toBeGreaterThan(0);
    expect(refused).toBeGreaterThan(0);
  });

  it('writes again the same text for every link it reads', () => {
    fc.assert(
      fc.property(appLink, (link) => {
        const text = buildAppLink(link);
        fc.pre(text !== null);
        const back = parseAppLink(text);
        expect(back.kind).not.toBe('invalid');
        expect(buildAppLink(back as AppLink)).toBe(text);
      }),
    );
  });
});
