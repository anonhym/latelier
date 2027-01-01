import { z } from 'zod';
import { NOTIFY_OUTSIDE_WINDOW_KEY } from '@shared/ipc';
import { QUERY_TIMEOUT_MS } from '../mongo/timeouts.ts';

/**
 * Keys the renderer may read or write through `prefs:get` / `prefs:set`.
 *
 * The renderer is untrusted, and the main process reads security-relevant
 * keys from the same store, so a free-form key would let it flip them. A key
 * absent from both sets below is main-only (window bounds, the theme — which
 * has its own validated channel — and the maintenance stamp). Add a key here
 * before the renderer starts using it: an unlisted key is rejected, and most
 * call sites swallow that, so the preference would silently stop persisting.
 */

/** The plaintext-password fallback switch; main reads it, only a confirmed channel writes it. */
export const PLAINTEXT_FALLBACK_KEY = 'secrets.allowPlaintextFallback';

/**
 * The Agent Access switch (X27). Main-only: absent from `SET_SCHEMAS` and from
 * `isPrefGetKey`, so the renderer can neither write it nor read it. Only a
 * confirmed main-process dialog sets it.
 */
export const AGENT_ACCESS_KEY = 'agentAccess.enabled';

/**
 * Each Agent's MCP server name, `{ [tokenId]: name }`, fixed at its first
 * copy (X27 §16.8). Main-only, like the switch above.
 */
export const AGENT_SERVER_NAMES_KEY = 'agentAccess.serverNames';

export { NOTIFY_OUTSIDE_WINDOW_KEY };

/** Verbose logging (F06 §8), off unless the user turns it on in Settings. */
export const VERBOSE_LOGGING_KEY = 'logging.verbose';

/**
 * Query time limit (X01 §4), in seconds. Main reads it on every query, so the
 * schema admits only the choices Settings offers: the renderer must not be
 * able to lift the bound. `src/pages/Workspace/queryCaps.ts` holds the same
 * list, pinned to this one by a test.
 */
export const QUERY_TIME_LIMIT_KEY = 'query.timeLimitSeconds';
const queryTimeLimitSchema = z.literal([10, 30, 60, 120]);

/** The stored limit in milliseconds; the default when it is unset or not one of the choices. */
export function queryTimeLimitMs(stored: unknown): number {
  const parsed = queryTimeLimitSchema.safeParse(stored);
  return parsed.success ? parsed.data * 1000 : QUERY_TIMEOUT_MS;
}

const finite = z.number().finite();

const SET_SCHEMAS = new Map<string, z.ZodType>([
  ['ui.showSystemDbs', z.boolean()],
  ['ui.users.lastDb', z.string().max(1024)],
  [
    'ui.hints.dismissed',
    z.object({
      dismissedIds: z.array(z.string().max(64)).max(64),
      resetAt: z.string().max(64).optional(),
    }),
  ],
  // The First steps list (X06 §9): step ids only, never a name from the user's servers.
  [
    'ui.firstSteps',
    z.object({
      done: z
        .array(z.enum(['open-collection', 'run-query', 'preview-stage', 'follow-reference', 'find-action']))
        .max(5),
      collapsed: z.boolean(),
      hidden: z.boolean(),
    }),
  ],
  ['ui.workspace.defaultPageSize', finite],
  [QUERY_TIME_LIMIT_KEY, queryTimeLimitSchema],
  // How many changes a Live feed keeps (W21 §2.2); an absent key reads as 1,000.
  ['ui.live.maxChanges', z.literal([200, 1000, 5000])],
  ['ui.workspace.defaultView', z.enum(['Table', 'Tree', 'JSON'])],
  ['ui.workspace.copyFormat', z.enum(['readable', 'canonical', 'mongosh'])],
  ['ui.editor.fontSize', z.number().int().min(10).max(20)],
  // Off by default (A03 §3.1): an absent key reads as off.
  ['ui.aggregation.formatOnRun', z.boolean()],
  // `local`, or the IANA zone dates are shown in (X01 §9). The renderer checks the name against the zones it knows.
  ['ui.timeZone', z.string().min(1).max(64)],
  ['ui.workspace.leftWidth', finite],
  ['ui.workspace.refDrawerWidth', finite],
  ['ui.workspace.innerHSplit', finite],
  ['ui.workspace.shellSplit', finite],
  ['ui.workspace.sidebarCollapsed', z.boolean()],
  ['ui.workspace.builderCollapsed', z.boolean()],
  ['ui.workspace.restoreTabs', z.boolean()],
  // On by default (X16 §4.7): an absent key reads as on.
  ['ui.workspace.connectOnLaunch', z.boolean()],
  // Query Builder (W04 §10); an absent key reads as on.
  ['ui.builder.autoConvert', z.boolean()],
  ['ui.builder.matchEither', z.boolean()],
  ['ui.builder.rankOperators', z.boolean()],
  // Picks per operator name. The catalog has under 300 names, none over 32 characters.
  [
    'ui.builder.operatorPicks',
    z
      .record(z.string().max(32), z.number().int().nonnegative())
      .refine((picks) => Object.keys(picks).length <= 300),
  ],
  ['ui.scripts.confirmDestructive', z.boolean()],
  ['ui.workspace.documentEditorSize', z.object({ width: finite, height: finite.optional() })],
  ['ui.commandPalette.mru', z.array(z.string().max(512)).max(16)],
  ['ui.connections.pinned', z.array(z.string().uuid()).max(500)],
  // The version whose release notes the What's new window last showed (X22 §6.2).
  ['whatsNew.lastSeenVersion', z.string().max(32)],
  // The version the away-from-workspace update toast last showed for (X22 §4): once per version.
  ['update.toastShownFor', z.string().max(32)],
  // Warn when a value copied on another Connection is pasted into a query (X25 §5). X25 names the key, so it has no `ui.` prefix.
  ['warnings.crossConnectionPaste', z.boolean()],
  // Reference pairs the user chose Never for (X26 §6): `connectionId|` then the six names as a JSON array (or a hash of it when longer than the cap below, `MAX_PAIR_KEY_LENGTH` in `src/utils/referenceDiscovery.ts`), oldest first.
  ['refs.discovery.never', z.array(z.string().max(1024)).max(500)],
  // What the sidebar shows (X30 §2): the navigator, or Agents and their sessions. X30 names the key, so it has no `ui.` prefix.
  ['sidebar.mode', z.enum(['databases', 'agents'])],
  [VERBOSE_LOGGING_KEY, z.boolean()],
  // Off by default (X30 §8): an absent key reads as off.
  [NOTIFY_OUTSIDE_WINDOW_KEY, z.boolean()],
]);

// Connection ids are `crypto.randomUUID()`. One bounded character class and an
// exact length: nothing for the engine to backtrack over.
const CONN_EXPANDED_KEY = /^ui\.workspace\.navigator\.connExpanded:[0-9a-f-]{36}$/;
const CONN_EXPANDED_SCHEMA = z.boolean();

/** The value schema for a key the renderer may write, or null when it may not. */
export function prefSetSchema(key: string): z.ZodType | null {
  if (CONN_EXPANDED_KEY.test(key)) return CONN_EXPANDED_SCHEMA;
  return SET_SCHEMAS.get(key) ?? null;
}

/** Readable = writable, plus the plaintext switch the connection form displays. */
export function isPrefGetKey(key: string): boolean {
  return key === PLAINTEXT_FALLBACK_KEY || prefSetSchema(key) !== null;
}
