import type { AgentSessionSort, AgentTokenInfo } from '@shared/types';
import type { TimeZone } from '../../utils/dateTime';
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
      /** A call to open, from a `latelier://call/` link (X32 §6). Not a filter: it names one row. */
      callId?: string;
      /**
       * Stamped by the tab on each landing of a call link, so a second link to the same
       * call is a new ask: the table opens it again after the user closed it or scrolled away.
       */
      seekNonce?: number;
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

export type ActivityPage = Extract<AgentsPage, { kind: 'activity' }>;
/** What All activity's filters hold: every field of its page but the kind and the call it was opened on. */
export type ActivityFilters = Omit<ActivityPage, 'kind' | 'callId' | 'seekNonce'>;

/**
 * What a page remembers of how it was left, for the life of the Agents tab
 * (X30 §5): the open call, the scroll, the sort and the filters. Held by the
 * tab's own state, never stored.
 */
export interface AgentsPageView {
  /** The call whose detail is open in a table. */
  openRowId?: string;
  /** How far the page itself was scrolled. */
  scrollTop?: number;
  /** How far the Activity table's own list was scrolled. */
  tableScrollTop?: number;
  /** The Agent page's Sort by. */
  sort?: AgentSessionSort;
  /** All activity's filters, or the session page's Outcome. */
  filters?: ActivityFilters | { outcome: 'all' | 'ok' | 'refused' | 'failed' };
  /** The Agent page's other session filters. */
  sessionFilters?: { hideEmpty: boolean; hasProblems: boolean; folder: string };
}

export type AgentsPageViews = ReadonlyMap<string, AgentsPageView>;

/** Where a page keeps its view: one entry per page, a session or an Agent by its id. */
export function viewKey(page: AgentsPage): string {
  switch (page.kind) {
    case 'session':
      return `session:${page.sessionId}`;
    case 'agent':
      return `agent:${page.tokenId}`;
    case 'connect':
      return `connect:${page.tokenId ?? ''}`;
    default:
      return page.kind;
  }
}

const ACTIVITY_FILTER_KEYS = ['tokenId', 'connectionId', 'database', 'collection', 'outcome', 'sessionId', 'tool', 'since'] as const;

/** The filters a page carries: only the ones that are set. */
export function activityFiltersOf(page: ActivityPage): ActivityFilters {
  const out: Record<string, unknown> = {};
  for (const k of ACTIVITY_FILTER_KEYS) if (page[k] !== undefined) out[k] = page[k];
  return out as ActivityFilters;
}

/**
 * A link to All activity that names no filter (the sidebar, Home's button, the
 * command) opens it where it was left: with the filters it last had. A link
 * that names one (a chip, a session, a collection) is the user's own ask and wins.
 * A link to one call opens with no filter at all, so no filter can hide it.
 */
export function restoreActivityFilters(page: AgentsPage, saved: AgentsPageView['filters']): AgentsPage {
  if (page.kind !== 'activity' || saved === undefined) return page;
  if (page.callId !== undefined || Object.keys(activityFiltersOf(page)).length > 0) return page;
  return { ...page, ...saved };
}

/** The views with `patch` applied to one page's: a field set to undefined is dropped, and the same map comes back when nothing changed. */
export function withView(views: AgentsPageViews, key: string, patch: Partial<AgentsPageView>): AgentsPageViews {
  const before = views.get(key) ?? {};
  const after: Record<string, unknown> = { ...before };
  let changed = false;
  for (const [field, value] of Object.entries(patch)) {
    if (value === undefined) {
      if (field in after) {
        delete after[field];
        changed = true;
      }
    } else if (JSON.stringify(after[field]) !== JSON.stringify(value)) {
      after[field] = value;
      changed = true;
    }
  }
  if (!changed) return views;
  const next = new Map(views);
  next.set(key, after as AgentsPageView);
  return next;
}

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
  /** The zone that start time is shown in. */
  timeZone: TimeZone;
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
      const start = dayAndClock(live?.startedAt ?? page.startedAt, names.now, names.timeZone);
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

/** The tab strip's short label: "Agents · Home", "Agents · laptop-claude"; a session names only its Agent. */
export function agentsTabShortLabel(page: AgentsPage, names: AgentsPageNames): string {
  return `Agents · ${agentsPageCrumbs(page, names)[0]!.label}`;
}

/** The title bar's breadcrumb: `Agents › {page}` or `Agents › {Agent} › {session}`; each crumb but the last opens its page. */
export function agentsBreadcrumb(page: AgentsPage, names: AgentsPageNames): AgentsCrumb[] {
  return [{ label: 'Agents', page: HOME_PAGE }, ...agentsPageCrumbs(page, names)];
}
