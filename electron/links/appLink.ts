import type { AppLink, ReceivedAppLink } from '@shared/types';
import { hasUnsafeChars } from '../agent/safeText.ts';

/**
 * `latelier://` links (X32 §3). Anything can hand the OS such a link, so it
 * is parsed as hostile input: every rule here answers "invalid" rather than
 * throwing, and a link the app writes with `buildAppLink` parses back to the
 * same place.
 */

export const APP_LINK_SCHEME = 'latelier';
const PREFIX = `${APP_LINK_SCHEME}://`;

/** Longer than any link the app writes; past it a link is refused unread. */
export const MAX_APP_LINK_LENGTH = 2048;

/** The longest database or collection name a link may carry, decoded. */
export const MAX_APP_LINK_NAME = 256;

/** The app's own ids: lowercase UUIDs, as `crypto.randomUUID()` writes them. Flat, so no input can make it backtrack. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Anything but printable ASCII: a link that passed through a shell, a browser or the OS is percent-encoded already. */
const NOT_PRINTABLE_ASCII = /[^!-~]/;

const INVALID: ReceivedAppLink = { kind: 'invalid' };

function isId(segment: string): boolean {
  return UUID.test(segment);
}

function isName(name: string): boolean {
  return name.length >= 1 && name.length <= MAX_APP_LINK_NAME && !hasUnsafeChars(name);
}

/** A percent-encoded name, or null when it does not decode or is not a name a link may carry. */
function decodeName(segment: string): string | null {
  let name: string;
  try {
    name = decodeURIComponent(segment);
  } catch {
    // A malformed escape (a lone `%`, an invalid UTF-8 sequence) is a broken link, not an error.
    return null;
  }
  return isName(name) ? name : null;
}

/**
 * The place a link points at, or `{ kind: 'invalid' }`. `new URL()` is not
 * used: for a non-special scheme it removes `.` and `..` segments and drops
 * tabs and line breaks, so what it read could differ from what the link says.
 */
export function parseAppLink(raw: unknown): ReceivedAppLink {
  if (typeof raw !== 'string' || raw.length > MAX_APP_LINK_LENGTH) return INVALID;
  if (NOT_PRINTABLE_ASCII.test(raw) || raw.includes('?') || raw.includes('#')) return INVALID;
  if (raw.slice(0, PREFIX.length).toLowerCase() !== PREFIX) return INVALID;
  const segments = raw.slice(PREFIX.length).split('/');
  const target = segments[0]!.toLowerCase();
  if (target === 'collection') {
    if (segments.length !== 4) return INVALID;
    const [, connectionId, db, coll] = segments as [string, string, string, string];
    const database = decodeName(db);
    const collection = decodeName(coll);
    if (!isId(connectionId) || database === null || collection === null) return INVALID;
    return { kind: 'collection', connectionId, database, collection };
  }
  if (segments.length !== 2 || !isId(segments[1]!)) return INVALID;
  const id = segments[1]!;
  switch (target) {
    case 'connection':
      return { kind: 'connection', connectionId: id };
    case 'proposal':
      return { kind: 'proposal', proposalId: id };
    case 'session':
      return { kind: 'session', sessionId: id };
    case 'call':
      return { kind: 'call', callId: id };
    default:
      return INVALID;
  }
}

/** The link to a place, or null when an id or a name is one a link may not carry. */
export function buildAppLink(link: AppLink): string | null {
  switch (link.kind) {
    case 'connection':
      return isId(link.connectionId) ? `${PREFIX}connection/${link.connectionId}` : null;
    case 'collection':
      if (!isId(link.connectionId) || !isName(link.database) || !isName(link.collection)) return null;
      return `${PREFIX}collection/${link.connectionId}/${encodeURIComponent(link.database)}/${encodeURIComponent(link.collection)}`;
    case 'proposal':
      return isId(link.proposalId) ? `${PREFIX}proposal/${link.proposalId}` : null;
    case 'session':
      return isId(link.sessionId) ? `${PREFIX}session/${link.sessionId}` : null;
    case 'call':
      return isId(link.callId) ? `${PREFIX}call/${link.callId}` : null;
  }
}

/** The first command-line argument that is a `latelier:` link: how Windows and Linux hand one over. */
export function linkFromArgv(argv: readonly string[]): string | null {
  const prefix = `${APP_LINK_SCHEME}:`;
  return argv.find((arg) => arg.slice(0, prefix.length).toLowerCase() === prefix) ?? null;
}
