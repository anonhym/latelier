/**
 * The namespaces a collection link may open (X32 §6): the ones an Agent may read, so a link cannot point the
 * user at the admin, local or config databases or a `system.*` collection. The renderer cannot import main's
 * guard, so this repeats its two rules; a unit test holds the two together.
 */
const DENIED_DATABASES: ReadonlySet<string> = new Set(['admin', 'local', 'config']);
const SYSTEM_PREFIX = 'system.';

export function isLinkableNamespace(database: string, collection: string): boolean {
  return !DENIED_DATABASES.has(database.toLowerCase()) && !collection.startsWith(SYSTEM_PREFIX);
}
