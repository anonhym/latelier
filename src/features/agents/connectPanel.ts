import type { AgentAccessState, AgentCopyResult, AgentSessionInfo, SnippetClient } from '@shared/types';
import { compareCodeUnits } from '../../utils/codeUnitOrder';

/** Agent names are 1 to 64 characters, as `agent_tokens.name`. */
export const AGENT_NAME_MAX = 64;

/** Main clears a setup it put on the clipboard after this long, if it is still there (X27 §16.8). */
export const CLIPBOARD_CLEAR_MS = 5 * 60_000;

/**
 * The Connect an Agent panel (X30 §6). Step 1 turns green only once main has
 * resolved the copy; a cancelled confirm changes nothing. After the first
 * copy the panel holds the new token's id, so a second press regenerates that
 * Agent's token instead of making a second Agent.
 */
export interface ConnectPanelState {
  name: string;
  client: SnippetClient;
  copying: boolean;
  tokenId: string | null;
  /** An existing Agent's panel, opened to reconnect it: its wording says so (X30 §6). */
  reconnect: boolean;
  /** When main's clipboard write returned, and for which client. */
  copiedAt: string | null;
  copiedClient: SnippetClient | null;
}

export type ConnectPanelAction =
  | { type: 'name'; name: string }
  | { type: 'client'; client: SnippetClient }
  | { type: 'copyStart' }
  | { type: 'copyDone'; result: AgentCopyResult; client: SnippetClient }
  | { type: 'copyFailed' };

export function initialConnectPanel(client: SnippetClient, tokenId: string | null = null): ConnectPanelState {
  return { name: '', client, copying: false, tokenId, reconnect: tokenId !== null, copiedAt: null, copiedClient: null };
}

export function connectPanelReducer(state: ConnectPanelState, action: ConnectPanelAction): ConnectPanelState {
  switch (action.type) {
    case 'name':
      // The Agent exists once its token does; its name is changed by Rename, not here.
      return state.tokenId ? state : { ...state, name: action.name };
    case 'client':
      return { ...state, client: action.client };
    case 'copyStart':
      return { ...state, copying: true };
    case 'copyFailed':
      return { ...state, copying: false };
    case 'copyDone':
      if ('cancelled' in action.result) return { ...state, copying: false };
      return {
        ...state,
        copying: false,
        tokenId: action.result.tokenId,
        copiedAt: action.result.copiedAt,
        copiedClient: action.client,
      };
  }
}

/** A name of 1 to 64 characters once trimmed; an existing Agent needs none. */
export function nameValid(state: Pick<ConnectPanelState, 'name' | 'tokenId'>): boolean {
  if (state.tokenId) return true;
  const n = state.name.trim().length;
  return n >= 1 && n <= AGENT_NAME_MAX;
}

export function canCopy(state: ConnectPanelState): boolean {
  return !state.copying && nameValid(state);
}

/**
 * Why Copy cannot be pressed: a setup copied while Agent Access is off or the
 * bridge is missing would wait for a first call that cannot arrive (X30 §6).
 */
export function copyBlockedReason(state: Pick<AgentAccessState, 'enabled' | 'bridgeInstalled'>): string | null {
  if (!state.enabled) return 'Agent Access is off';
  if (!state.bridgeInstalled) return 'The Agent Bridge is not installed';
  return null;
}

/** What pressing Copy asks of main: a new Agent the first time, its setup again after. */
export function copyRequest(
  state: ConnectPanelState,
): { kind: 'connect'; name: string; client: SnippetClient } | { kind: 'copy'; id: string; client: SnippetClient } {
  return state.tokenId
    ? { kind: 'copy', id: state.tokenId, client: state.client }
    : { kind: 'connect', name: state.name.trim(), client: state.client };
}

/** Step 1 is done while the clipboard holds the setup for the client now chosen. */
export function copyStepDone(state: Pick<ConnectPanelState, 'copiedClient' | 'client'>): boolean {
  // `copiedClient` is set with `copiedAt`, only by a resolved copy.
  return state.copiedClient === state.client;
}

/** When main clears the clipboard, if the setup is still on it. */
export function clipboardClearAt(copiedAt: string): string {
  return new Date(new Date(copiedAt).getTime() + CLIPBOARD_CLEAR_MS).toISOString();
}

/**
 * The first session with this token since the setup was copied: the one that
 * turns the last step green. Copying again ends the Agent's live sessions, so
 * an older one never counts as the reconnect.
 */
export function firstSessionOf(
  sessions: ReadonlyArray<AgentSessionInfo>,
  tokenId: string | null,
  copiedAt: string,
): AgentSessionInfo | null {
  const mine = sessions
    .filter((s) => s.tokenId === tokenId && compareCodeUnits(s.startedAt, copiedAt) >= 0)
    .sort((a, b) => compareCodeUnits(a.startedAt, b.startedAt));
  return mine[0] ?? null;
}

/**
 * The panels of this run, kept above the Agents tab so leaving the panel (for
 * Home, another page or a stored tab) and coming back finds it as it was. A
 * new Agent's panel is under `NEW_AGENT`; once its first copy makes the
 * token, it moves under that token's id, and a later Connect an Agent starts
 * a fresh one.
 */
export type ConnectDrafts = ReadonlyMap<string, ConnectPanelState>;

export const NEW_AGENT = '\u0000new';

/** The panel for `tokenId` (an existing Agent) or for a new Agent. */
export function connectDraft(drafts: ConnectDrafts, tokenId: string | undefined, client: SnippetClient): ConnectPanelState {
  return drafts.get(tokenId ?? NEW_AGENT) ?? initialConnectPanel(client, tokenId ?? null);
}

/** Applies `action` to one panel; `created` names the token a new Agent's first copy made. */
export function stepConnectDrafts(
  drafts: ConnectDrafts,
  tokenId: string | undefined,
  action: ConnectPanelAction,
  client: SnippetClient,
): { drafts: ConnectDrafts; created: string | null } {
  const next = connectPanelReducer(connectDraft(drafts, tokenId, client), action);
  const out = new Map(drafts);
  if (tokenId === undefined && next.tokenId !== null) {
    out.delete(NEW_AGENT);
    out.set(next.tokenId, next);
    return { drafts: out, created: next.tokenId };
  }
  out.set(tokenId ?? NEW_AGENT, next);
  return { drafts: out, created: null };
}
