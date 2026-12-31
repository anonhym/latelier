import { describe, it, expect } from 'vitest';
import {
  activityFiltersOf,
  restoreActivityFilters,
  viewKey,
  withView,
  HOME_PAGE,
  agentsBreadcrumb,
  agentsPageCrumbs,
  agentsTabLabel,
  agentsTabShortLabel,
  folderLastSegment,
  needsYouOnScreen,
  sessionWhere,
  type AgentsPage,
  type AgentsPageNames,
} from '../../src/features/agents/agentsPage';

const NOW = new Date(2026, 10, 27, 12, 0).getTime();
const AT_0912 = new Date(2026, 10, 27, 9, 12).toISOString();

/** The labels of a page's crumbs. */
const labels = (crumbs: ReadonlyArray<{ label: string }>) => crumbs.map((c) => c.label);

const names: AgentsPageNames = {
  tokens: [
    { id: 't1', name: 'laptop-claude' },
    { id: 't2', name: 'cursor-work' },
  ],
  sessions: [
    { id: 's1', tokenId: 't1', tokenName: 'laptop-claude', clientName: 'claude-code', folder: '~/Projects/shop-api', startedAt: AT_0912 },
    { id: 's2', tokenId: 't2', tokenName: 'cursor-work', clientName: 'cursor', folder: null, startedAt: AT_0912 },
    { id: 's3', tokenId: 't2', tokenName: 'cursor-work', clientName: null, folder: null, startedAt: AT_0912 },
  ],
  now: NOW,
  timeZone: undefined,
};

describe('folderLastSegment', () => {
  it('takes the last segment of a POSIX or Windows path, ignoring a trailing separator', () => {
    expect(folderLastSegment('~/Projects/shop-api')).toBe('shop-api');
    expect(folderLastSegment('~/Projects/shop-api/')).toBe('shop-api');
    expect(folderLastSegment('C:\\Users\\me\\reports')).toBe('reports');
    expect(folderLastSegment('~')).toBe('~');
  });

  it('keeps a path made only of separators as it is, and reads nothing as nothing', () => {
    expect(folderLastSegment('/')).toBe('/');
    expect(folderLastSegment('')).toBeNull();
    expect(folderLastSegment(null)).toBeNull();
    expect(folderLastSegment(undefined)).toBeNull();
  });
});

describe('sessionWhere', () => {
  it('prefers the folder, then the client', () => {
    expect(sessionWhere({ folder: '/a/b', clientName: 'cursor' })).toBe('b');
    expect(sessionWhere({ folder: null, clientName: 'cursor' })).toBe('cursor');
    expect(sessionWhere({ folder: null, clientName: null })).toBeNull();
  });
});

describe('agentsTabLabel and agentsBreadcrumb', () => {
  it('names the fixed pages', () => {
    expect(agentsTabLabel(HOME_PAGE, names)).toBe('Agents · Home');
    expect(agentsTabLabel({ kind: 'connect' }, names)).toBe('Agents · Connect an Agent');
    expect(agentsTabLabel({ kind: 'setup' }, names)).toBe('Agents · Setup & capabilities');
    expect(agentsTabLabel({ kind: 'activity' }, names)).toBe('Agents · All activity');
    expect(labels(agentsBreadcrumb(HOME_PAGE, names))).toEqual(['Agents', 'Home']);
  });

  it("names an Agent page by the token's name, or 'Agent' when it is not known", () => {
    expect(agentsTabLabel({ kind: 'agent', tokenId: 't2' }, names)).toBe('Agents · cursor-work');
    expect(labels(agentsPageCrumbs({ kind: 'agent', tokenId: 'gone' }, names))).toEqual(['Agent']);
  });

  it('names a live session by its Agent and its folder, else its client', () => {
    expect(agentsTabLabel({ kind: 'session', sessionId: 's1' }, names)).toBe('Agents · laptop-claude · shop-api · today 09:12');
    expect(labels(agentsBreadcrumb({ kind: 'session', sessionId: 's2' }, names))).toEqual(['Agents', 'cursor-work', 'cursor · today 09:12']);
  });

  it('prefers the live record over what the link carried', () => {
    expect(
      labels(agentsPageCrumbs({ kind: 'session', sessionId: 's1', agentName: 'old', where: 'elsewhere' }, names)),
    ).toEqual(['laptop-claude', 'shop-api · today 09:12']);
    expect(labels(agentsPageCrumbs({ kind: 'session', sessionId: 's3', where: 'elsewhere', startedAt: '2020-01-01T00:00:00.000Z' }, names))).toEqual([
      'cursor-work',
      'Session · today 09:12',
    ]);
  });

  it('falls back to what the link carried for an ended session, then to the kind', () => {
    expect(labels(agentsPageCrumbs({ kind: 'session', sessionId: 'ended', agentName: 'desktop', where: 'reports' }, names))).toEqual([
      'desktop',
      'reports',
    ]);
    expect(labels(agentsPageCrumbs({ kind: 'session', sessionId: 'ended' }, names))).toEqual(['Agent', 'Session']);
  });

  it("tells two sessions in one folder apart by their start: the link's for an ended one, a date past today", () => {
    const at = (h: number, m: number, d: number) => new Date(2026, 10, d, h, m).toISOString();
    const crumbs = (startedAt: string) =>
      labels(agentsPageCrumbs({ kind: 'session', sessionId: 'gone', agentName: 'desktop', where: 'shop-api', startedAt }, names));
    expect(crumbs(at(9, 12, 27))).toEqual(['desktop', 'shop-api · today 09:12']);
    expect(crumbs(at(18, 5, 26))).toEqual(['desktop', 'shop-api · yesterday 18:05']);
    expect(crumbs(at(8, 30, 20))).toEqual(['desktop', 'shop-api · Nov 20 08:30']);
    expect(agentsTabLabel({ kind: 'session', sessionId: 'gone', agentName: 'desktop', where: 'shop-api', startedAt: at(9, 12, 27) }, names)).toBe(
      'Agents · desktop · shop-api · today 09:12',
    );
  });

  it('writes that start in the zone dates are shown in', () => {
    const page = { kind: 'session', sessionId: 'gone', agentName: 'desktop', where: 'shop-api', startedAt: '2026-10-05T03:01:00.000Z' } as const;
    expect(labels(agentsPageCrumbs(page, { ...names, timeZone: 'America/New_York' }))).toEqual(['desktop', 'shop-api · Oct 4 23:01']);
    expect(labels(agentsPageCrumbs(page, { ...names, timeZone: 'Asia/Kolkata' }))).toEqual(['desktop', 'shop-api · Oct 5 08:31']);
  });
});

// X30 §19.8: every crumb but the last opens its page.
describe('crumbs carry the page they open', () => {
  it('opens Home from Agents, and the page in front from its own crumb', () => {
    expect(agentsBreadcrumb(HOME_PAGE, names)).toEqual([
      { label: 'Agents', page: HOME_PAGE },
      { label: 'Home', page: HOME_PAGE },
    ]);
    const activity = { kind: 'activity', connectionId: 'c1', sessionId: 's9' } as const;
    expect(agentsBreadcrumb(activity, names)).toEqual([
      { label: 'Agents', page: HOME_PAGE },
      { label: 'All activity', page: activity },
    ]);
    const agent = { kind: 'agent', tokenId: 't2' } as const;
    expect(agentsPageCrumbs(agent, names)).toEqual([{ label: 'cursor-work', page: agent }]);
  });

  it("opens a live session's Agent from its crumb, and the session from its own", () => {
    const page = { kind: 'session', sessionId: 's1' } as const;
    expect(agentsBreadcrumb(page, names)).toEqual([
      { label: 'Agents', page: HOME_PAGE },
      { label: 'laptop-claude', page: { kind: 'agent', tokenId: 't1' } },
      { label: 'shop-api · today 09:12', page },
    ]);
  });

  it("opens an ended session's Agent from the link's token, and leaves the crumb unlinked when none is known", () => {
    const linked = { kind: 'session', sessionId: 'gone', agentName: 'desktop', where: 'reports', tokenId: 't2' } as const;
    expect(agentsPageCrumbs(linked, names)[0]).toEqual({ label: 'desktop', page: { kind: 'agent', tokenId: 't2' } });
    expect(agentsPageCrumbs({ ...linked, tokenId: null }, names)[0]).toEqual({ label: 'desktop', page: null });
    expect(agentsPageCrumbs({ kind: 'session', sessionId: 'gone' }, names)[0]).toEqual({ label: 'Agent', page: null });
  });

  it('prefers the live session\'s token over the one the link carried', () => {
    expect(agentsPageCrumbs({ kind: 'session', sessionId: 's1', tokenId: 'stale' }, names)[0]?.page).toEqual({ kind: 'agent', tokenId: 't1' });
  });
});

describe('needsYouOnScreen', () => {
  it('is true only for the Agents tab in front on Home', () => {
    expect(needsYouOnScreen(true, HOME_PAGE)).toBe(true);
    expect(needsYouOnScreen(true, { kind: 'home', proposalId: 'p1' })).toBe(true);
  });

  it('is false with another tab in front, whatever page the Agents tab last showed', () => {
    expect(needsYouOnScreen(false, HOME_PAGE)).toBe(false);
  });

  it('is false on every other Agents page', () => {
    for (const page of [{ kind: 'connect' }, { kind: 'setup' }, { kind: 'activity' }, { kind: 'agent', tokenId: 't1' }, { kind: 'session', sessionId: 's1' }] as const) {
      expect(needsYouOnScreen(true, page)).toBe(false);
    }
  });
});

describe('viewKey', () => {
  it('names one entry per page, a session or an Agent by its id', () => {
    expect(viewKey({ kind: 'home' })).toBe('home');
    expect(viewKey({ kind: 'home', proposalId: 'p1' })).toBe('home');
    expect(viewKey({ kind: 'activity', tokenId: 't1' })).toBe('activity');
    expect(viewKey({ kind: 'session', sessionId: 's1' })).toBe('session:s1');
    expect(viewKey({ kind: 'agent', tokenId: 't1' })).toBe('agent:t1');
    expect(viewKey({ kind: 'connect' })).toBe('connect:');
    expect(viewKey({ kind: 'connect', tokenId: 't1' })).toBe('connect:t1');
    expect(viewKey({ kind: 'setup' })).toBe('setup');
  });
});

describe('restoreActivityFilters', () => {
  const saved = { tokenId: 't1', outcome: 'failed' } as const;

  it('gives a bare link to All activity the filters it last had', () => {
    expect(restoreActivityFilters({ kind: 'activity' }, saved)).toEqual({ kind: 'activity', tokenId: 't1', outcome: 'failed' });
    expect(restoreActivityFilters({ kind: 'activity', tool: undefined }, saved)).toEqual({ kind: 'activity', tool: undefined, ...saved });
  });

  it('lets a link that names a filter win, and leaves every other page alone', () => {
    const named = { kind: 'activity', sessionId: 's1' } as const;
    expect(restoreActivityFilters(named, saved)).toBe(named);
    expect(restoreActivityFilters(HOME_PAGE, saved)).toBe(HOME_PAGE);
    const bare = { kind: 'activity' } as const;
    expect(restoreActivityFilters(bare, undefined)).toBe(bare);
  });
});

describe('restoreActivityFilters with a call to open', () => {
  it('puts back no saved filter, so none can hide the call', () => {
    const page: AgentsPage = { kind: 'activity', callId: 'call-1' };
    expect(restoreActivityFilters(page, { outcome: 'refused', tokenId: 't1' })).toBe(page);
  });
});

describe('activityFiltersOf', () => {
  it('keeps only the filters that are set', () => {
    expect(activityFiltersOf({ kind: 'activity', tokenId: 't1', tool: undefined, since: 'hour' })).toEqual({ tokenId: 't1', since: 'hour' });
    // The call a link opened is not a filter, so it is not remembered as one.
    expect(activityFiltersOf({ kind: 'activity', callId: 'call-1', tool: 'find' })).toEqual({ tool: 'find' });
    expect(activityFiltersOf({ kind: 'activity' })).toEqual({});
  });
});

describe('withView', () => {
  it('sets fields on one page without touching the others, and returns the same map when nothing changed', () => {
    const views = new Map([['home', { scrollTop: 5 }]]);
    const next = withView(views, 'agent:t1', { sort: 'calls', sessionFilters: { hideEmpty: true, hasProblems: false, folder: '' } });
    expect(next.get('home')).toEqual({ scrollTop: 5 });
    expect(next.get('agent:t1')?.sort).toBe('calls');
    expect(withView(next, 'agent:t1', { sort: 'calls', sessionFilters: { hideEmpty: true, hasProblems: false, folder: '' } })).toBe(next);
    expect(views.has('agent:t1')).toBe(false);
  });

  it('drops a field set to undefined, and ignores dropping one that is not there', () => {
    const views = new Map([['activity', { openRowId: 'k1', scrollTop: 9 }]]);
    const next = withView(views, 'activity', { openRowId: undefined });
    expect(next.get('activity')).toStrictEqual({ scrollTop: 9 });
    expect(withView(next, 'activity', { openRowId: undefined })).toBe(next);
  });
});

describe('agentsTabShortLabel', () => {
  it('names the fixed pages like the full label', () => {
    expect(agentsTabShortLabel(HOME_PAGE, names)).toBe('Agents · Home');
    expect(agentsTabShortLabel({ kind: 'connect' }, names)).toBe('Agents · Connect an Agent');
    expect(agentsTabShortLabel({ kind: 'setup' }, names)).toBe('Agents · Setup & capabilities');
    expect(agentsTabShortLabel({ kind: 'activity' }, names)).toBe('Agents · All activity');
  });

  it('names an Agent page by the Agent, or Agent when not known', () => {
    expect(agentsTabShortLabel({ kind: 'agent', tokenId: 't2' }, names)).toBe('Agents · cursor-work');
    expect(agentsTabShortLabel({ kind: 'agent', tokenId: 'gone' }, names)).toBe('Agents · Agent');
  });

  it('names a session by its Agent only, where the full label adds the folder and time', () => {
    expect(agentsTabShortLabel({ kind: 'session', sessionId: 's1' }, names)).toBe('Agents · laptop-claude');
    expect(agentsTabLabel({ kind: 'session', sessionId: 's1' }, names)).toBe('Agents · laptop-claude · shop-api · today 09:12');
  });
});
