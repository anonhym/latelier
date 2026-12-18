import type { AgentTokenInfo } from '@shared/types';
import { dayAndClock, type SinceWindow } from './agentsTime';

/** What the one Agents tab shows (X30 §4–§7). */
export type AgentsPage =
  /** `proposalId`: a Proposal whose session was not kept, opened for review in Needs you. */
  | { kind: 'home'; proposalId?: string }
  | { kind: 'connect'; tokenId?: string }
  | { kind: 'setup' }
  | {
      kind: 'activity';
      tokenId?: string;
      connectionId?: string;
      database?: string;
      collection?: string;
      outcome?: 'all' | 'ok' | 'refused' | 'failed';
      /** One session's calls only, as the Session chip shows. */
      sessionId?: string;
      tool?: string;
      /** How far back to read; resolved to a time at each read, so "last hour" keeps moving. */
      since?: SinceWindow;
    }
  | { kind: 'agent'; tokenId: string }
  | {
      kind: 'session';
      sessionId: string;
      /**
       * What the link knew of the session when it was followed, for the tab's
       * label once the session has ended and left the live list. Both came
       * from the Agent's side: text only.
       */
      agentName?: string | null;
      where?: string | null;
      /** When the session started, where the link knew it: the tab label's "today 09:12". */
      startedAt?: string;
      /** The session's Agent, where the link knew it: how an ended session is found again. */
      tokenId?: string | null;
      /** A Proposal to open for review on the page (X30 §8's Review). */
      proposalId?: string;
    };

export const HOME_PAGE: AgentsPage = { kind: 'home' };

/**
 * Whether the Needs you list is on screen (X30 §10.1): the Agents tab in front
 * on Home. Agents mode alone is not enough: a collection tab, or another
 * Agents page, can be in front of it.
 */
export function needsYouOnScreen(agentsTabFocused: boolean, page: AgentsPage): boolean {
  return agentsTabFocused && page.kind === 'home';
}

/** Just what the label needs of a live session. */
export interface AgentsPageSession {
  id: string;
  /** The session's Agent: where its crumb links. */
  tokenId: string;
  tokenName: string;
  clientName: string | null;
  folder: string | null;
  startedAt: string;
}

export interface AgentsPageNames {
  tokens: ReadonlyArray<Pick<AgentTokenInfo, 'id' | 'name'>>;
  sessions: ReadonlyArray<AgentsPageSession>;
  /** The clock the start time is read against ("today" or a date). */
  now: number;
}

/** The last segment of a reported folder, `shop-api` for `~/Projects/shop-api`. Text only. */
export function folderLastSegment(folder: string | null | undefined): string | null {
  if (!folder) return null;
  const parts = folder.split(/[\\/]/).filter((p) => p !== '');
  return parts.length > 0 ? parts[parts.length - 1]! : folder;
}

/** "{folder or client}" for a session: the folder's last segment, else the client's name. */
export function sessionWhere(session: { folder: string | null; clientName: string | null }): string | null {
  return folderLastSegment(session.folder) ?? session.clientName;
}

const FIXED_TITLES = {
  home: 'Home',
  connect: 'Connect an Agent',
  setup: 'Setup & capabilities',
  activity: 'All activity',
} as const;

/**
 * One crumb of the title bar's breadcrumb (X30 §19.8): its words, and the page
 * it opens. The last crumb is the page in front; an earlier one whose page is
 * not known (a session's Agent, before its token is) has none and reads as text.
 */
export interface AgentsCrumb {
  label: string;
  page: AgentsPage | null;
}

/**
 * The page's crumbs after "Agents": one for most pages, two for a session
 * (`{Agent}`, `{folder or client} · {start}`), the start telling sessions in one
 * folder apart. A name not known yet reads as the kind.
 */
export function agentsPageCrumbs(page: AgentsPage, names: AgentsPageNames): AgentsCrumb[] {
  switch (page.kind) {
    case 'home':
    case 'connect':
    case 'setup':
    case 'activity':
      return [{ label: FIXED_TITLES[page.kind], page }];
    case 'agent':
      return [{ label: names.tokens.find((t) => t.id === page.tokenId)?.name ?? 'Agent', page }];
    case 'session': {
      const live = names.sessions.find((s) => s.id === page.sessionId);
      const agent = live?.tokenName ?? page.agentName ?? 'Agent';
      const tokenId = live?.tokenId ?? page.tokenId ?? null;
      const where = (live ? sessionWhere(live) : page.where) ?? 'Session';
      const start = dayAndClock(live?.startedAt ?? page.startedAt, names.now);
      return [
        { label: agent, page: tokenId === null ? null : { kind: 'agent', tokenId } },
        { label: start === '' ? where : `${where} · ${start}`, page },
      ];
    }
  }
}

/** The tab's label: "Agents · Home", "Agents · laptop-claude", "Agents · laptop-claude · shop-api". */
export function agentsTabLabel(page: AgentsPage, names: AgentsPageNames): string {
  return ['Agents', ...agentsPageCrumbs(page, names).map((c) => c.label)].join(' · ');
}

/** The title bar's breadcrumb: `Agents › {page}` or `Agents › {Agent} › {session}`; each crumb but the last opens its page. */
export function agentsBreadcrumb(page: AgentsPage, names: AgentsPageNames): AgentsCrumb[] {
  return [{ label: 'Agents', page: HOME_PAGE }, ...agentsPageCrumbs(page, names)];
}
