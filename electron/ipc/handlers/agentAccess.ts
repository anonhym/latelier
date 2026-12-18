import { z } from 'zod';
import { IPC_CHANNELS } from '@shared/ipc';
import type { Router } from '../router.ts';
import { zodValidator } from '../validators.ts';
import { hasUnsafeChars } from '../../agent/safeText.ts';
import type { AgentAccessService } from '../../services/AgentAccessService.ts';

const NoInput = z.undefined().or(z.null()).or(z.object({}).strict());

const SetSharedInput = z.strictObject({ connectionId: z.string().uuid(), shared: z.boolean() });
// The name is printed in main's own copy confirm: a control, format or separator character would let a compromised renderer forge lines in it or reorder the text around it.
const AgentName = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .refine((name) => !hasUnsafeChars(name), 'must not contain control, format or separator characters');
const Client = z.enum(['claude-code-cli', 'claude-code', 'claude-desktop', 'cursor']);
const TokenIdInput = z.strictObject({ id: z.string().uuid() });
const ConnectClientInput = z.strictObject({ name: AgentName, client: Client });
const CopySetupInput = z.strictObject({ id: z.string().uuid(), client: Client });
const RenameTokenInput = z.strictObject({ id: z.string().uuid(), name: AgentName });
const DismissRequestInput = z.strictObject({ sessionId: z.string().uuid(), connectionId: z.string().uuid() });
const QueryRequestInput = z.strictObject({ id: z.string().uuid() });
const OpenQueryRequestInput = z.strictObject({ id: z.string().uuid(), keep: z.boolean().optional() });
const SetNoteTrustInput = z.strictObject({ tokenId: z.string().uuid(), allow: z.boolean() });

const PAGE_LIMIT = z.number().int().min(1).max(200);
// Names an Agent sent or a log row holds: matched exactly, never parsed.
const LoggedName = z.string().max(256);
const Timestamp = z.string().max(64);
// The log's `ts` is `Date.toISOString()` text and is compared as text, so a bound or a cursor must have exactly that shape:
// UTC, milliseconds, `Z`. An offset or a word would filter wrongly with no error.
const CallTimestamp = z.iso.datetime({ precision: 3 });

const ListCallsInput = z.strictObject({
  sessionId: z.string().uuid().optional(),
  tokenId: z.string().uuid().optional(),
  connectionId: z.string().uuid().optional(),
  database: LoggedName.optional(),
  collection: LoggedName.optional(),
  tool: LoggedName.optional(),
  outcome: z.enum(['all', 'ok', 'refused', 'failed']),
  fields: z.enum(['full', 'summary']).optional(),
  since: CallTimestamp.optional(),
  before: z.strictObject({ ts: CallTimestamp, id: z.string().uuid() }).optional(),
  limit: PAGE_LIMIT,
});
const SESSION_SORTS = ['started', 'lastCall', 'calls'] as const;
const ListSessionsInput = z
  .strictObject({
    tokenId: z.string().uuid().optional(),
    includeEnded: z.boolean(),
    sort: z.enum(SESSION_SORTS).optional(),
    hideEmpty: z.boolean().optional(),
    hasProblems: z.boolean().optional(),
    // Matched against the folder's display form in main; the sealed folder never comes this way.
    folder: z.string().min(1).max(256).optional(),
    // A call count for the `calls` sort, a time for the others: the service refuses a key of the other type.
    before: z.strictObject({ key: z.union([Timestamp, z.number().int().min(0)]), id: z.string().uuid() }).optional(),
    limit: PAGE_LIMIT,
  })
  .superRefine((query, ctx) => {
    if (query.before === undefined) return;
    const isNumber = typeof query.before.key === 'number';
    if (isNumber !== (query.sort === 'calls')) {
      ctx.addIssue({ code: 'custom', path: ['before', 'key'], message: 'key must be a call count for the calls sort and a time otherwise' });
    }
  });
const EndSessionInput = z.strictObject({ sessionId: z.string().uuid() });
const GetSessionInput = z.strictObject({ id: z.string().uuid() });
const SessionReachedInput = z.strictObject({ sessionId: z.string().uuid() });
const ClearSessionsInput = z
  .strictObject({
    scope: z.enum(['empty', 'ended', 'olderThan']),
    days: z.number().int().min(1).max(90).optional(),
    tokenId: z.string().uuid().optional(),
  })
  .superRefine((input, ctx) => {
    if ((input.scope === 'olderThan') !== (input.days !== undefined)) {
      ctx.addIssue({ code: 'custom', path: ['days'], message: 'days is required with olderThan, and only with it' });
    }
  });

/**
 * Agent Access (X27 §13). Every channel here is a request: turning the switch
 * on, sharing a Connection and copying a setup each go through a main-process
 * dialog inside the service, so a compromised renderer cannot answer them. No
 * channel takes or returns a token, so none belongs on the secret-input allowlist.
 */
export function registerAgentAccessChannels(router: Router, svc: AgentAccessService): void {
  router.register(IPC_CHANNELS.agentAccessGetState, zodValidator(NoInput), () => svc.getState());
  router.register(IPC_CHANNELS.agentAccessRequestEnable, zodValidator(NoInput), () => svc.requestEnable());
  router.register(IPC_CHANNELS.agentAccessDisable, zodValidator(NoInput), () => svc.disable());
  router.register(IPC_CHANNELS.agentAccessSetShared, zodValidator(SetSharedInput), ({ connectionId, shared }) =>
    svc.requestSetShared(connectionId, shared),
  );
  // X27 §16.8: a token is created or regenerated only after main's confirm, and only ever written to the clipboard.
  router.register(IPC_CHANNELS.agentAccessConnectClient, zodValidator(ConnectClientInput), ({ name, client }) =>
    svc.connectClient(name, client),
  );
  router.register(IPC_CHANNELS.agentAccessCopySetup, zodValidator(CopySetupInput), ({ id, client }) => svc.copySetup(id, client));
  router.register(IPC_CHANNELS.agentAccessRenameToken, zodValidator(RenameTokenInput), ({ id, name }) => svc.renameToken(id, name));
  // X31 §6.1: the only channel that sets "Save Notes without asking"; turning it on goes through main's own dialog.
  router.register(IPC_CHANNELS.agentAccessSetNoteTrust, zodValidator(SetNoteTrustInput), ({ tokenId, allow }) =>
    svc.setNoteTrust(tokenId, allow),
  );
  router.register(IPC_CHANNELS.agentAccessRevokeToken, zodValidator(TokenIdInput), ({ id }) => svc.revokeTokenAndNotify(id));
  router.register(IPC_CHANNELS.agentAccessRemoveBridge, zodValidator(NoInput), () => svc.removeBridge());
  router.register(IPC_CHANNELS.agentAccessInstallBridge, zodValidator(NoInput), () => svc.installBridgeNow());
  // Reading the log (X27 §16.5): the renderer never reads SQLite or decrypts anything itself.
  router.register(IPC_CHANNELS.agentAccessListCalls, zodValidator(ListCallsInput), (query) => svc.listCalls(query));
  router.register(IPC_CHANNELS.agentAccessListCallFacets, zodValidator(NoInput), () => svc.listCallFacets());
  router.register(IPC_CHANNELS.agentAccessListSessions, zodValidator(ListSessionsInput), (query) => svc.listSessions(query));
  router.register(IPC_CHANNELS.agentAccessGetSession, zodValidator(GetSessionInput), ({ id }) => svc.getSession(id));
  router.register(IPC_CHANNELS.agentAccessSessionReached, zodValidator(SessionReachedInput), ({ sessionId }) => svc.sessionReached(sessionId));
  // Deletes Agent Read Log rows: main asks with the counts first, and nothing the renderer sends can answer for it.
  router.register(IPC_CHANNELS.agentAccessClearSessions, zodValidator(ClearSessionsInput), (input) => svc.clearSessions(input));
  router.register(IPC_CHANNELS.agentAccessEndSession, zodValidator(EndSessionInput), ({ sessionId }) => svc.endSession(sessionId));
  router.register(IPC_CHANNELS.agentAccessDismissRequest, zodValidator(DismissRequestInput), ({ sessionId, connectionId }) =>
    svc.dismissRequest(sessionId, connectionId),
  );
  // X30 §20: the user's answer to an Agent's Query request. Open hands back only what main holds for that id.
  router.register(IPC_CHANNELS.agentAccessOpenQueryRequest, zodValidator(OpenQueryRequestInput), ({ id, keep }) => svc.openQueryRequest(id, keep === true));
  router.register(IPC_CHANNELS.agentAccessDeclineQueryRequest, zodValidator(QueryRequestInput), ({ id }) => svc.declineQueryRequest(id));
}
