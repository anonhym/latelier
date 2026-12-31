import React from 'react';
import { ActionIcon, Button, Checkbox, Menu, NativeSelect, Switch, TextInput, UnstyledButton } from '@mantine/core';
import { IconDots } from '@tabler/icons-react';
import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { themeVars } from '../../theme/themeVars';
import type { AgentAccessState, AgentSessionRow, AgentSessionSort } from '@shared/types';
import { endReasonWords, shortId } from './activityRow';
import { AgentTokenDialogs } from './AgentTokenDialogs';
import { sessionWhere, type AgentsPage, type AgentsPageView } from './agentsPage';
import { ago, clock, dayAndClock, dayWord, ranFor, shownDateTime } from './agentsTime';
import { ClearSessionsDialog } from './ClearSessionsDialog';
import { deleteUnreviewedLabel } from './noteProposalView';
import { UnreviewedNotesDialog } from './UnreviewedNotesDialog';
import { unreviewedTotal, useUnreviewedNotes } from './unreviewedNotesStore';
import { useDeleteUnreviewed } from './useDeleteUnreviewed';
import { callCountParts, overlayLive, sessionsHeader } from './sessionList';
import { useAgentSessions } from './useAgentSessions';
import { useAgentTokenActions } from './useAgentTokenActions';
import { useNow } from './useNow';
import { useTimeZone } from '../../state/timeZone';

const T = themeVars;
/** How long typing in the folder field waits before it filters. */
const FOLDER_DEBOUNCE_MS = 250;
const FOLDER_MAX = 256;

const SORTS: ReadonlyArray<{ value: AgentSessionSort; label: string }> = [
  { value: 'started', label: 'Started' },
  { value: 'lastCall', label: 'Last call' },
  { value: 'calls', label: 'Calls' },
];

const TONE_COLOR = { neutral: undefined, warn: T.warnText, error: T.redText } as const;

/** What an empty, successful read says: never "has not connected yet" for an Agent that has sessions. */
function emptyText(sessionCount: number, hideEmpty: boolean, hasProblems: boolean, folder: string): string {
  if (folder !== '' || hasProblems) return 'No session matches these filters.';
  if (sessionCount === 0) return 'This Agent has not connected yet.';
  return hideEmpty ? 'Every session of this Agent is empty. Turn off Hide empty sessions to see them.' : 'No session to show.';
}

/**
 * An Agent's page (X30 §5.3): its name, when it was created and last used,
 * its sessions live and ended, and its menu: Copy setup again…, Rename…,
 * Revoke….
 */
export function AgentPage({
  page,
  state,
  onNavigate,
  view,
  onViewChange,
}: {
  page: Extract<AgentsPage, { kind: 'agent' }>;
  state: AgentAccessState;
  onNavigate: (page: AgentsPage) => void;
  /** How the page was left, and where it records that (X30 §5). */
  view?: AgentsPageView;
  onViewChange?: (patch: Partial<AgentsPageView>) => void;
}) {
  const now = useNow();
  const timeZone = useTimeZone();
  const token = state.tokens.find((t) => t.id === page.tokenId);
  const liveSessions = state.sessions.filter((s) => s.tokenId === page.tokenId);
  const liveIds = liveSessions.map((s) => s.id);
  const kept = view?.sessionFilters;
  const [sort, setSort] = React.useState<AgentSessionSort>(view?.sort ?? 'started');
  const [hideEmpty, setHideEmpty] = React.useState(kept?.hideEmpty ?? true);
  const [hasProblems, setHasProblems] = React.useState(kept?.hasProblems ?? false);
  const [folderInput, setFolderInput] = React.useState(kept?.folder ?? '');
  const [folder, setFolder] = React.useState(kept?.folder ?? '');
  // The sort and filters outlive the page, so coming back finds them as they were left.
  React.useEffect(() => onViewChange?.({ sort, sessionFilters: { hideEmpty, hasProblems, folder } }), [sort, hideEmpty, hasProblems, folder, onViewChange]);
  const [clearing, setClearing] = React.useState(false);
  React.useEffect(() => {
    const timer = setTimeout(() => setFolder(folderInput.trim()), FOLDER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [folderInput]);
  const sessions = useAgentSessions(page.tokenId, liveSessions, { sort, hideEmpty, hasProblems, folder });
  const actions = useAgentTokenActions();
  const unreviewed = useUnreviewedNotes();
  const [reviewingNotes, setReviewingNotes] = React.useState(false);
  const [trusting, setTrusting] = React.useState(false);
  // The shared list moves with each Keep and Delete; the count the state carries is the fallback until it is read.
  const unreviewedCount = unreviewed.loaded ? unreviewedTotal(unreviewed, page.tokenId) : (token?.unreviewedNoteCount ?? 0);
  const deleteUnreviewed = useDeleteUnreviewed(page.tokenId, token?.name ?? 'This Agent', unreviewedCount);
  // Turning it on asks in main's own dialog; a cancelled dialog leaves it off.
  const setTrust = (allow: boolean) => {
    setTrusting(true);
    api.agentAccess
      .setNoteTrust({ tokenId: page.tokenId, allow })
      .catch((err: unknown) => notify.error(getErrorMessage(err, 'Could not change this setting.')))
      .finally(() => setTrusting(false));
  };

  if (!token) {
    return (
      <div data-testid="agents-page-agent" style={{ fontSize: T.fsMd, color: T.textMuted }}>
        This Agent no longer exists: it was revoked.
      </div>
    );
  }
  const live = new Set(liveIds);
  // A live session's counts come from the live list, which moves with each call; the stored row is as old as the last read.
  const rows: AgentSessionRow[] = overlayLive(sessions.rows, new Map(liveSessions.map((l) => [l.id, l])), sort);

  return (
    <div data-testid="agents-page-agent" style={{ display: 'flex', flexDirection: 'column', gap: themeVars.gapLg }}>
      <div style={{ display: 'flex', alignItems: 'flex-end', gap: themeVars.gapMd, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <h1 style={{ margin: 0, fontSize: T.fsLg, fontWeight: 600, overflowWrap: 'anywhere' }}>{token.name}</h1>
          <div data-testid="agent-page-dates" style={{ fontSize: T.fsMd, color: T.textMuted, marginTop: 3 }}>
            Created {dayWord(token.createdAt, now, timeZone)} · {token.lastUsedAt ? <span title={shownDateTime(token.lastUsedAt, timeZone)}>last used {ago(token.lastUsedAt, now, timeZone)}</span> : 'never used'}
          </div>
        </div>
        <div style={{ marginLeft: 'auto', display: 'flex', gap: themeVars.gapXs, flexWrap: 'wrap' }}>
          <Button size="xs" variant="default" onClick={() => onNavigate({ kind: 'connect', tokenId: token.id })}>
            Copy setup again…
          </Button>
          <Button size="xs" variant="default" onClick={() => actions.askRename(token)}>
            Rename…
          </Button>
          <Button size="xs" variant="outline" styles={{ root: { borderColor: T.warnBorder, color: T.warn } }} onClick={() => void actions.revoke(token)}>
            Revoke…
          </Button>
        </div>
      </div>

      <section aria-labelledby="agent-notes-heading" data-testid="agent-notes" style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r, padding: '12px 16px' }}>
        <h2 id="agent-notes-heading" style={{ margin: 0, fontSize: T.fsMd, fontWeight: 600 }}>
          Notes
        </h2>
        <div style={{ marginTop: themeVars.gapSm }}>
          <Switch
            label="Save Notes without asking"
            description="Its Notes are saved marked Unreviewed, only where no Note exists. You can keep, edit or delete each one."
            checked={token.saveNotesUnreviewed}
            disabled={trusting}
            onChange={(e) => setTrust(e.currentTarget.checked)}
          />
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, flexWrap: 'wrap', marginTop: themeVars.gapSm, fontSize: T.fsSm, color: T.textMuted }}>
          <span data-testid="agent-unreviewed-count">{unreviewedCount} unreviewed {unreviewedCount === 1 ? 'note' : 'notes'}</span>
          <Button size="compact-xs" variant="default" disabled={unreviewedCount === 0} onClick={() => setReviewingNotes(true)}>
            Review
          </Button>
          <Button
            size="compact-xs"
            variant="outline"
            color="red"
            disabled={unreviewedCount === 0 || deleteUnreviewed.busy}
            onClick={() => void deleteUnreviewed.run()}
          >
            {deleteUnreviewedLabel(unreviewedCount)}
          </Button>
        </div>
      </section>

      <section aria-labelledby="agent-sessions-heading" style={{ background: T.surface, border: `1px solid ${T.border}`, borderRadius: T.r }}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: themeVars.gapSm, padding: '12px 16px 6px', flexWrap: 'wrap' }}>
          <h2 id="agent-sessions-heading" style={{ margin: 0, fontSize: T.fsMd, fontWeight: 600 }}>
            Sessions
          </h2>
          <span data-testid="agent-sessions-count" style={{ fontSize: T.fsSm, color: T.textMuted }}>
            {sessionsHeader(token.sessionCount, token.emptySessionCount, hideEmpty)}
          </span>
        </div>
        <div
          role="group"
          aria-label="Session filters"
          style={{ display: 'flex', alignItems: 'flex-end', gap: themeVars.gapMd, flexWrap: 'wrap', padding: '4px 16px 10px' }}
        >
          <NativeSelect
            size="xs"
            label="Sort by"
            value={sort}
            data={SORTS.map((o) => ({ value: o.value, label: o.label }))}
            onChange={(e) => setSort(e.currentTarget.value as AgentSessionSort)}
          />
          <TextInput
            size="xs"
            label="Folder"
            placeholder="Part of a folder"
            maxLength={FOLDER_MAX}
            value={folderInput}
            onChange={(e) => setFolderInput(e.currentTarget.value)}
          />
          <Checkbox size="xs" label="Hide empty sessions" checked={hideEmpty} onChange={(e) => setHideEmpty(e.currentTarget.checked)} />
          <Checkbox size="xs" label="Only with problems" checked={hasProblems} onChange={(e) => setHasProblems(e.currentTarget.checked)} />
          <Menu position="bottom-end" withinPortal>
            <Menu.Target>
              <ActionIcon variant="subtle" color="gray" size="sm" aria-label="More session actions" style={{ marginLeft: 'auto' }}>
                <IconDots size={14} />
              </ActionIcon>
            </Menu.Target>
            <Menu.Dropdown>
              <Menu.Item onClick={() => setClearing(true)}>Clear ended sessions…</Menu.Item>
            </Menu.Dropdown>
          </Menu>
        </div>
        {sessions.failed && (
          <div role="alert" style={{ display: 'flex', alignItems: 'center', gap: themeVars.gapSm, padding: '6px 16px 12px', fontSize: T.fsSm, color: T.redText }}>
            <span>Could not load this Agent's sessions.</span>
            <Button size="compact-xs" variant="default" onClick={sessions.reload}>
              Retry
            </Button>
          </div>
        )}
        {rows.length === 0 && !sessions.failed && (
          <p style={{ margin: 0, padding: '6px 16px 12px', fontSize: T.fsSm, color: T.textMuted }}>
            {sessions.loading ? 'Loading…' : emptyText(token.sessionCount, hideEmpty, hasProblems, folder)}
          </p>
        )}
        <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
          {rows.map((s) => {
            const isLive = live.has(s.id) && s.endedAt === null;
            return (
              <li key={s.id} data-testid="agent-page-session" data-live={isLive || undefined}>
                <UnstyledButton
                  onClick={() =>
                    onNavigate({
                      kind: 'session',
                      sessionId: s.id,
                      agentName: s.tokenName ?? token.name,
                      where: sessionWhere(s),
                      tokenId: token.id,
                      startedAt: s.startedAt,
                    })
                  }
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '10px minmax(0,1fr) auto',
                    gap: themeVars.gapSm,
                    alignItems: 'center',
                    width: '100%',
                    padding: '8px 16px',
                    borderTop: `1px solid ${T.border}`,
                    fontSize: T.fsMd,
                    color: isLive ? T.text : T.textMuted,
                  }}
                >
                  <span
                    aria-hidden
                    style={
                      isLive
                        ? { width: 8, height: 8, borderRadius: 4, background: T.greenDot }
                        : { width: 8, height: 8, borderRadius: 4, border: `1.5px solid ${T.textGhost}`, boxSizing: 'border-box' }
                    }
                  />
                  <span style={{ minWidth: 0 }}>
                    <span
                      data-testid="agent-page-session-where"
                      style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}
                      title={s.folder ?? undefined}
                    >
                      {sessionWhere(s) ?? 'unknown client'}
                    </span>
                    <span style={{ display: 'block', fontSize: T.fsSm, color: T.textGhost, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {[
                        [s.clientName ?? 'unknown client', s.clientVersion].filter(Boolean).join(' '),
                        isLive
                          ? `live · since ${clock(s.startedAt, timeZone)}`
                          : `${dayAndClock(s.startedAt, now, timeZone)}–${clock(s.endedAt, timeZone)} · ran ${ranFor(s.startedAt, s.endedAt)} · ${endReasonWords(s.endReason)}`,
                      ].join(' · ')}
                    </span>
                  </span>
                  <span style={{ textAlign: 'right', fontSize: T.fsSm, whiteSpace: 'nowrap' }}>
                    <span data-testid="agent-page-session-counts">
                      {callCountParts(s).map((part, i) => (
                        <React.Fragment key={part.text.split(' ')[1]}>
                          {i > 0 && ' · '}
                          <span data-tone={part.tone} style={{ color: TONE_COLOR[part.tone] }}>
                            {part.text}
                          </span>
                        </React.Fragment>
                      ))}
                    </span>
                    <span data-testid="agent-page-session-id" style={{ display: 'block', color: T.textGhost, fontFamily: 'var(--atelier-font-mono, monospace)' }}>
                      {shortId(s.id)}
                    </span>
                  </span>
                </UnstyledButton>
              </li>
            );
          })}
        </ul>
        {rows.length > 0 && !sessions.exhausted && (
          <div style={{ padding: '8px 16px', borderTop: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', gap: themeVars.gapSm }}>
            {sessions.moreFailed && (
              <span role="alert" data-testid="agent-sessions-more-failed" style={{ fontSize: T.fsSm, color: T.redText }}>
                Could not load older sessions.
              </span>
            )}
            <Button
              size="compact-xs"
              variant="subtle"
              color="gray"
              disabled={sessions.moreLoading}
              onClick={sessions.showMore}
              aria-label={sessions.moreFailed ? 'Retry loading older sessions' : undefined}
            >
              {sessions.moreFailed ? 'Retry' : 'Show more'}
            </Button>
          </div>
        )}
      </section>
      {reviewingNotes && <UnreviewedNotesDialog tokenId={token.id} agent={token.name} onClose={() => setReviewingNotes(false)} />}
      {clearing && <ClearSessionsDialog tokenId={token.id} onClose={() => setClearing(false)} onCleared={sessions.reload} />}
      <AgentTokenDialogs actions={actions} />
    </div>
  );
}
