import React from 'react';
import { Button, Group, TextInput } from '@mantine/core';
import type { CollectionTab, LiveOp, LiveTabState } from '@shared/types';
import { DEFAULT_LIVE_TAB_STATE } from '@shared/defaults';
import { PaneState } from '../../../components/PaneState';
import { useTimeZone } from '../../../state/timeZone';
import { themeVars } from '../../../theme/themeVars';
import { formatClock } from '../../../utils/dateTime';
import { useShellSyntaxField } from '../useShellSyntaxField';
import { LiveChangeRow } from './LiveChangeRow';
import { endedText, LIVE_OPS, statusLine, type LiveFailure } from './liveFeed';
import { clearLive, pauseLive, resumeLive, startLive, stopLive, useLiveFeed } from './liveFeedStore';
import { LIVE_GRID, LIVE_OP_LABEL } from './liveLayout';

const ROWS_STEP = 200;

interface LiveViewProps {
  tab: CollectionTab;
  onPatch: (patch: Partial<LiveTabState>) => void;
  /** Filters the Documents view to one document and runs. */
  onShowDocument: (filter: string) => void;
}

const isNoFilter = (text: string): boolean => /^(?:\{\s*\})?$/.test(text.trim());

/** Why Live cannot run here, and the way out. */
function CannotRun({ failure, onRetry }: { failure: LiveFailure; onRetry: () => void }) {
  const again = (label: string) => (
    <Button size="xs" variant="default" onClick={onRetry}>
      {label}
    </Button>
  );
  switch (failure.kind) {
    case 'standalone':
      return (
        <PaneState
          title="This server can't send live changes"
          detail={
            <>
              Live needs a replica set or a sharded cluster, and this is a standalone server. To try it on your own
              server, start mongod with <code>--replSet rs0</code> and run <code>rs.initiate()</code> once.
            </>
          }
          actions={again('Check again')}
        />
      );
    case 'not-a-collection':
      return (
        <PaneState
          title="Live works on ordinary collections only"
          detail="MongoDB sends no changes for a view or a time-series collection. Open the collection the data is written to."
        />
      );
    case 'permission':
      return (
        <PaneState
          tone="error"
          title="Your user can't watch this collection. It needs the find and changeStream actions on it."
          detail={failure.message}
          actions={again('Try again')}
        />
      );
    case 'other':
      return <PaneState tone="error" title="Live could not start" detail={failure.message} actions={again('Try again')} />;
  }
}

/** The collection tab's Live view: its changes as they happen (W21 §2). */
export function LiveView({ tab, onPatch, onShowDocument }: LiveViewProps) {
  const T = themeVars;
  const timeZone = useTimeZone();
  const feed = useLiveFeed(tab.id);
  const { filter, hidden } = tab.state.live ?? DEFAULT_LIVE_TAB_STATE;
  const field = useShellSyntaxField({ value: filter, commit: (next) => onPatch({ filter: next }) });
  const [rows, setRows] = React.useState(ROWS_STEP);

  const active = feed.status !== 'idle';
  const filterChanged = active && (isNoFilter(filter) ? feed.filter !== '' : field.outcome.kind !== 'failed' && filter !== feed.filter);

  const start = () => {
    const { text, outcome } = isNoFilter(filter) ? { text: '', outcome: null } : field.commitNow();
    if (outcome?.kind === 'failed') return;
    void startLive(tab.id, { connectionId: tab.connectionId, dbName: tab.dbName, collection: tab.collection }, text);
  };
  const toggle = (op: LiveOp) => {
    const next = hidden.includes(op) ? hidden.filter((o) => o !== op) : [...hidden, op];
    // With every kind off the feed would look broken rather than filtered.
    if (next.length < LIVE_OPS.length) onPatch({ hidden: next });
  };

  const shown = React.useMemo(() => feed.changes.filter((c) => !hidden.includes(c.op)), [feed.changes, hidden]);
  const clock = (iso: string) => formatClock(new Date(iso), timeZone);
  const ended = endedText(feed, clock);
  const notices = [
    ended,
    active && feed.filter !== '' && !hidden.includes('delete')
      ? 'With a filter, deletes are left out: MongoDB sends no document to compare.'
      : null,
    feed.skipped > 0
      ? `${feed.skipped.toLocaleString('en-US')} changes came too fast to show. A filter brings fewer.`
      : null,
  ].filter((n): n is string => n !== null);

  return (
    <div data-testid="live-view" style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>
      <Group
        gap="xs"
        wrap="nowrap"
        align="flex-start"
        style={{ padding: '8px 12px', borderBottom: `1px solid ${T.border}`, flexShrink: 0 }}
      >
        <TextInput
          size="xs"
          aria-label="Live filter"
          placeholder="Filter on the changed document, e.g. { status: 'paid' }"
          value={filter}
          onChange={(e) => {
            field.onChange(e.currentTarget.value);
            onPatch({ filter: e.currentTarget.value });
          }}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
            e.preventDefault();
            start();
          }}
          error={field.refusal}
          description={filterChanged ? 'Press Enter to apply' : undefined}
          inputWrapperOrder={['input', 'description', 'error']}
          errorProps={{ role: 'alert' }}
          spellCheck={false}
          style={{ flex: 1, minWidth: 0 }}
          styles={{ input: { fontFamily: '"JetBrains Mono", monospace' } }}
        />
        {active ? (
          <>
            {feed.status === 'paused' ? (
              <Button size="xs" onClick={() => resumeLive(tab.id)}>
                Resume
              </Button>
            ) : (
              <Button size="xs" variant="default" disabled={feed.status === 'starting'} onClick={() => pauseLive(tab.id)}>
                Pause
              </Button>
            )}
            <Button size="xs" variant="default" onClick={() => stopLive(tab.id)}>
              Stop
            </Button>
          </>
        ) : (
          <Button size="xs" onClick={start}>
            Start
          </Button>
        )}
      </Group>

      <Group
        gap="xs"
        style={{ padding: '6px 12px', borderBottom: `1px solid ${T.border}`, flexShrink: 0, fontSize: T.fsXs, color: T.textMuted }}
      >
        <Group gap={T.gapXs} role="group" aria-label="Kinds of change shown">
          {LIVE_OPS.map((op) => {
            const on = !hidden.includes(op);
            return (
              <Button
                key={op}
                size="compact-xs"
                variant={on ? 'light' : 'default'}
                aria-pressed={on}
                onClick={() => toggle(op)}
                style={on ? undefined : { color: T.textMuted }}
              >
                {LIVE_OP_LABEL[op]}
              </Button>
            );
          })}
        </Group>
        <span data-testid="live-status" style={{ flex: 1, minWidth: 0 }}>
          {statusLine(feed, hidden, clock)}
        </span>
        <Button size="compact-xs" variant="subtle" disabled={feed.received === 0 && feed.skipped === 0} onClick={() => clearLive(tab.id)}>
          Clear
        </Button>
      </Group>

      {/* Always mounted, so a screen reader hears a stream that ended. */}
      <div role="status">
        {notices.map((notice) => (
          <div
            key={notice}
            style={{
              padding: '6px 12px',
              fontSize: T.fsXs,
              color: notice === ended ? T.warnText : T.textMuted,
              background: notice === ended ? T.warnSoft : T.surface,
              borderBottom: `1px solid ${T.border}`,
            }}
          >
            {notice}
          </div>
        ))}
      </div>

      {feed.failure ? (
        <CannotRun failure={feed.failure} onRetry={start} />
      ) : shown.length === 0 ? (
        active || feed.received > 0 ? (
          <PaneState
            title={feed.changes.length > 0 ? 'No change of the kinds shown' : 'No changes yet'}
            detail={active ? 'New changes appear here as they happen.' : undefined}
          />
        ) : (
          <PaneState
            title="Watch this collection change"
            detail="Inserts, updates and deletes appear here as they happen, from the moment you press Start. Nothing is written to the server."
          />
        )
      ) : (
        <div style={{ flex: 1, minHeight: 0, overflow: 'auto' }}>
          <div
            aria-hidden="true"
            style={{
              ...LIVE_GRID,
              position: 'sticky',
              top: 0,
              height: 26,
              background: T.surfaceRaised,
              borderBottom: `1px solid ${T.border}`,
              fontSize: T.fsXs,
              fontWeight: 600,
              color: T.textMuted,
            }}
          >
            <span />
            <span>Time</span>
            <span>Change</span>
            <span>_id</span>
            <span>What changed</span>
          </div>
          <ul aria-label="Changes, newest first" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
            {shown.slice(0, rows).map((change) => (
              <LiveChangeRow key={change.key} change={change} timeZone={timeZone} onShowDocument={onShowDocument} />
            ))}
          </ul>
          {shown.length > rows && (
            <Group justify="center" p="xs">
              <Button size="compact-xs" variant="default" onClick={() => setRows((n) => n + ROWS_STEP)}>
                Show older changes
              </Button>
            </Group>
          )}
        </div>
      )}
    </div>
  );
}
