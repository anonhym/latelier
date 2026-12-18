import { describe, it, expect } from 'vitest';
import fc from 'fast-check';
import type { AppLink } from '@shared/types';
import { buildAppLink, MAX_APP_LINK_NAME, parseAppLink } from '../../electron/links/appLink';
import { hasUnsafeChars } from '../../electron/agent/safeText';

const id = fc.uuid().map((u) => u.toLowerCase());
/** Any name a link may carry: full Unicode, `/`, `%`, dots and spaces included. */
const name = fc
  .string({ unit: 'grapheme', minLength: 1, maxLength: 80 })
  .filter((s) => s.length <= MAX_APP_LINK_NAME && !hasUnsafeChars(s));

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

  it('reads back every link the app writes', () => {
    fc.assert(
      fc.property(appLink, (link) => {
        const text = buildAppLink(link);
        expect(text).not.toBeNull();
        expect(parseAppLink(text)).toEqual(link);
      }),
    );
  });

  it('writes again the same text for every link it reads', () => {
    fc.assert(
      fc.property(appLink, (link) => {
        const text = buildAppLink(link)!;
        const back = parseAppLink(text);
        expect(back.kind).not.toBe('invalid');
        expect(buildAppLink(back as AppLink)).toBe(text);
      }),
    );
  });
});
