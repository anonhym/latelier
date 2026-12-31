import React from 'react';
import { Button } from '@mantine/core';
import { List, useDynamicRowHeight, useListRef, type RowComponentProps } from 'react-window';
import { themeVars } from '../../theme/themeVars';
import { useRovingFocus } from '../../hooks/useRovingFocus';
import { listScrollerProps } from '../../hooks/listScrollerProps';
import { ScrollRestore } from './scrollRestore';
import { useLatest } from '../../commands/useLatest';
import type { AgentCallRow } from '@shared/types';
import { ActivityDetail } from './ActivityDetail';
import { outcomeTint, resultText, rowKind, targetText, type ActivityFilter, type QuerySeed } from './activityRow';
import { prependedCount, ROW_HEIGHT, rowIndexOf, selfSizedHeight, shouldLoadOlder } from './activityGrid';
import { clock, dayWord, shownDateTime } from './agentsTime';
import { useActivityRows } from './useActivity';
import { useNow } from './useNow';
import { useTimeZone } from '../../state/timeZone';

const T = themeVars;
const MONO = 'var(--atelier-font-mono, "JetBrains Mono", monospace)';
const COLUMNS = '58px 128px minmax(0,1fr) 150px';
const COLUMNS_WITH_AGENT = '58px minmax(0,150px) 128px minmax(0,1fr) 150px';
const ROW_ID_PREFIX = 'activity-row-';

const ELLIPSIS: React.CSSProperties = { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' };

interface RowProps {
  rows: readonly AgentCallRow[];
  pending: ReadonlySet<string>;
  openId: string | null;
  now: number;
  today: string;
  columns: string;
  showAgent: boolean;
  /** The row the grid's roving focus names while the grid has focus, else -1. */
  activeIndex: number;
  /** The roving row: the only one whose own controls are in the Tab order. */
  tabStopIndex: number;
  setActiveIndex: (index: number) => void;
  onToggle: (id: string) => void;
  onOpenQuery: (seed: QuerySeed) => void;
  onOpenSession: ((row: AgentCallRow) => void) | undefined;
}

function cellStyle(extra?: React.CSSProperties): React.CSSProperties {
  return { minHeight: ROW_HEIGHT - 1, display: 'flex', alignItems: 'center', minWidth: 0, ...extra };
}

function ActivityRow({
  index,
  style,
  rows,
  pending,
  openId,
  now,
  today,
  columns,
  showAgent,
  activeIndex,
  tabStopIndex,
  setActiveIndex,
  onToggle,
  onOpenQuery,
  onOpenSession,
}: RowComponentProps<RowProps>) {
  const row = rows[index]!;
  const kind = rowKind(row);
  const tint = outcomeTint(kind);
  const open = openId === row.id;
  const timeZone = useTimeZone();
  const day = dayWord(row.ts, now, timeZone);
  const target = targetText(row);
  const result = resultText(row);
  const canOpenSession = opensSession(row, onOpenSession);
  return (
    <div
      id={`${ROW_ID_PREFIX}${index}`}
      role="row"
      aria-rowindex={index + 2}
      aria-expanded={open}
      data-testid="activity-row"
      data-refused={kind === 'refused' || undefined}
      data-failed={kind === 'failed' || undefined}
      data-call-id={row.id}
      onClick={() => {
        setActiveIndex(index);
        onToggle(row.id);
      }}
      style={{
        ...style,
        boxSizing: 'border-box',
        display: 'grid',
        gridTemplateColumns: columns,
        columnGap: themeVars.gapSm,
        alignContent: 'start',
        padding: '0 14px',
        fontSize: T.fsSm,
        cursor: 'pointer',
        borderTop: `1px solid ${T.border}`,
        background: tint ? tint.background : open ? T.surfaceActive : undefined,
        // The sighted counterpart of aria-activedescendant, an inset outline as the Table view paints it.
        outline: index === activeIndex ? `2px solid ${T.accent}` : undefined,
        outlineOffset: index === activeIndex ? -2 : undefined,
      }}
    >
      <div role="gridcell" style={cellStyle({ color: T.textGhost })} title={shownDateTime(row.ts, timeZone)}>
        <span style={ELLIPSIS}>{day === today ? clock(row.ts, timeZone) : `${day} ${clock(row.ts, timeZone)}`}</span>
      </div>
      {showAgent && (
        <div role="gridcell" data-testid="activity-agent" style={cellStyle()}>
          {canOpenSession ? (
            <button
              type="button"
              tabIndex={index === tabStopIndex ? 0 : -1}
              title={`Open this session: ${agentText(row)}`}
              onClick={(e) => {
                e.stopPropagation();
                onOpenSession?.(row);
              }}
              style={{ all: 'unset', cursor: 'pointer', color: T.accentInk, minWidth: 0, ...ELLIPSIS }}
            >
              {agentText(row)}
            </button>
          ) : (
            <span style={ELLIPSIS} title={agentText(row)}>
              {agentText(row)}
            </span>
          )}
        </div>
      )}
      <div role="gridcell" style={cellStyle()}>
        <span style={{ fontFamily: MONO, ...ELLIPSIS }} title={row.tool}>
          {row.tool}
        </span>
      </div>
      <div role="gridcell" style={cellStyle()}>
        <span style={{ fontFamily: MONO, ...ELLIPSIS }} title={target}>
          {target}
        </span>
      </div>
      <div role="gridcell" data-testid="activity-result" style={cellStyle({ justifyContent: 'flex-end', color: tint ? tint.color : T.textMuted })} title={result}>
        <span style={ELLIPSIS}>{result}</span>
      </div>
      {open && (
        // The detail is a cell of its own, across the row; a click inside it is the detail's, not the row's.
        <div role="gridcell" aria-colspan={showAgent ? 5 : 4} style={{ gridColumn: '1 / -1', margin: '0 -14px' }} onClick={(e) => e.stopPropagation()}>
          <ActivityDetail
            row={row}
            pending={pending.has(row.id)}
            onOpenQuery={onOpenQuery}
            onOpenSession={canOpenSession ? () => onOpenSession?.(row) : undefined}
          />
        </div>
      )}
    </div>
  );
}

/** Whether the row links to its session: it needs one, and a page that opens it. */
function opensSession(row: AgentCallRow, onOpenSession: ((row: AgentCallRow) => void) | undefined): boolean {
  return onOpenSession !== undefined && row.sessionId !== null;
}

/** "{Agent} · {client}"; a row written with no token reads as an unnamed Agent. Both came from the log: text only. */
function agentText(row: Pick<AgentCallRow, 'tokenName' | 'clientName'>): string {
  const agent = row.tokenName ?? 'Unknown Agent';
  return row.clientName ? `${agent} · ${row.clientName}` : agent;
}

/**
 * The Agent Read Log for one filter (X30 §5.2, §19.6): time, Agent (across
 * sessions), tool, target and result, newest first, appended live. It is a
 * `grid` of virtualized rows: one tab stop, arrows move between rows, Enter or
 * Space opens one's detail, and older rows load as the end comes into view
 * (or with Load older). A refused or failed row carries its tint.
 *
 * With `fill` the grid takes the height its parent gives it; without, it is as
 * tall as its rows, up to a cap, as a section of a page that scrolls.
 */
export function ActivityTable({
  filter,
  onOpenQuery,
  onOpenSession,
  showAgent = false,
  fill = false,
  empty = 'No Agent calls yet.',
  initialOpenRowId,
  initialScrollTop,
  onViewChange,
  seekCallId,
  seekNonce,
}: {
  filter: ActivityFilter;
  onOpenQuery: (seed: QuerySeed) => void;
  /** Opens a row's session: the Agent cell and the detail's View session use it. Absent, neither is offered. */
  onOpenSession?: (row: AgentCallRow) => void;
  /** The Agent column, for a table that spans sessions. */
  showAgent?: boolean;
  fill?: boolean;
  empty?: string;
  /** The call that was open, and how far the list was scrolled, when the page was left: put back on return. */
  initialOpenRowId?: string;
  initialScrollTop?: number;
  /** Told when a call opens or closes, and the scroll as the table goes away. */
  onViewChange?: (patch: { openRowId?: string; tableScrollTop?: number }) => void;
  /** A call a link named (X32 §6): opened, and brought into view once it is among the loaded rows. */
  seekCallId?: string;
  /** A fresh value for each landing of the same link: the call opens again after the user closed it. */
  seekNonce?: number;
}) {
  const { rows, pending, loading, exhausted, failed, olderFailed, loadOlder } = useActivityRows(filter);
  const [openId, setOpenId] = React.useState<string | null>(seekCallId ?? initialOpenRowId ?? null);
  const viewChange = useLatest(onViewChange);
  React.useEffect(() => viewChange.current?.({ openRowId: openId ?? undefined }), [openId, viewChange]);
  const now = useNow();
  const timeZone = useTimeZone();
  const today = dayWord(new Date(now).toISOString(), now, timeZone);
  // A different filter is a different list: its rows are measured afresh and the highlight starts at the top.
  const filterKey = JSON.stringify(filter);
  const rowHeight = useDynamicRowHeight({ defaultRowHeight: ROW_HEIGHT, key: filterKey });
  const listRef = useListRef(null);
  const roving = useRovingFocus({
    count: rows.length,
    idPrefix: ROW_ID_PREFIX,
    resetKey: filterKey,
    scrollToIndex: (i) => listRef.current?.scrollToRow({ index: i, align: 'auto' }),
    // The Agent cell's button, or an open detail's. A row with neither leaves Tab alone.
    rowHasControls: (i) => {
      const row = rows[i];
      return row !== undefined && (row.id === openId || (showAgent && opensSession(row, onOpenSession)));
    },
  });

  // The active row is a call, not a position: a call pushed live is prepended and every index below it
  // moves down one, so the highlight (and Enter) follow the call they were on.
  const followed = React.useRef<{ index: number; id: string | null } | null>(null);
  React.useLayoutEffect(() => {
    const prev = followed.current;
    const index = roving.activeIndex;
    if (prev && prev.index === index) {
      const at = rowIndexOf(rows, prev.id);
      if (at >= 0 && at !== index) {
        roving.setActiveIndex(at);
        followed.current = { index: at, id: prev.id };
        return;
      }
    }
    // Nothing was moved or focused yet: the top row is only where the highlight starts, and stays the newest call.
    const engaged = roving.highlightIndex >= 0 || index > 0;
    followed.current = { index, id: engaged ? (rows[index]?.id ?? null) : null };
  });

  // Rows pushed above a list that is scrolled down would slide what is in view: the offset grows by their height.
  // (A new filter's list starts empty, so its first rows are never read as pushed above the last one's.)
  const firstRowId = React.useRef<string | null>(null);
  React.useLayoutEffect(() => {
    const added = prependedCount(firstRowId.current, rows);
    firstRowId.current = rows[0]?.id ?? null;
    holdScrollOffset(listRef.current?.element ?? null, added * ROW_HEIGHT);
  }, [rows, listRef]);

  // The list is put back where it was left as rows arrive: older rows are read as the end comes into view,
  // so a position deeper than the first page is reached by trying again until it is, the log runs out, a
  // read of older rows fails, or the user scrolls.
  const [restorer] = React.useState(() => new ScrollRestore(initialScrollTop ?? 0));
  // The list's own element is handed to `listRef` only after the list's first render, which this component
  // is not told of; the grid's rowgroup is that element, and is in the DOM by the time this effect runs.
  const grid = React.useRef<HTMLDivElement>(null);
  const restoreScroll = React.useCallback(() => {
    const scroller = grid.current?.querySelector<HTMLElement>('[role="rowgroup"]');
    if (scroller && rows.length > 0) restorer.attempt(scroller, { settled: exhausted, failed: olderFailed });
  }, [rows.length, exhausted, olderFailed, restorer]);
  React.useLayoutEffect(restoreScroll);
  // A different filter is a different list, which starts at the top.
  const lastFilter = React.useRef(filterKey);
  React.useEffect(() => {
    if (lastFilter.current === filterKey) return;
    lastFilter.current = filterKey;
    restorer.reset();
  }, [filterKey, restorer]);
  React.useEffect(() => () => viewChange.current?.({ tableScrollTop: restorer.position }), [viewChange, restorer]);

  const toggle = React.useCallback((id: string) => setOpenId((cur) => (cur === id ? null : id)), []);

  // The linked call is brought into view once, the first time it is among the rows: older rows may have to load first.
  const seekIndex = seekCallId === undefined ? -1 : rowIndexOf(rows, seekCallId);
  const sought = React.useRef(false);
  // A link that lands while this table is already showing is a new ask: it opens its call and is sought afresh.
  const [lastSeek, setLastSeek] = React.useState({ callId: seekCallId, nonce: seekNonce });
  if (seekCallId !== lastSeek.callId || seekNonce !== lastSeek.nonce) {
    setLastSeek({ callId: seekCallId, nonce: seekNonce });
    if (seekCallId !== undefined) setOpenId(seekCallId);
  }
  React.useEffect(() => {
    sought.current = false;
  }, [seekCallId, seekNonce]);
  React.useEffect(() => {
    if (sought.current || seekIndex < 0) return;
    sought.current = true;
    roving.setActiveIndex(seekIndex);
    listRef.current?.scrollToRow({ index: seekIndex, align: 'center' });
  }, [seekIndex, seekNonce, roving, listRef]);
  const seekMissing = seekCallId !== undefined && seekIndex < 0 && !loading && !failed;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    roving.onKeyDown(e);
    if (e.defaultPrevented || e.target !== e.currentTarget) return;
    if (e.key !== 'Enter' && e.key !== ' ') return;
    const row = rows[roving.activeIndex];
    if (!row) return;
    // Space would otherwise page-scroll the list.
    e.preventDefault();
    toggle(row.id);
  };

  // The row count of the last ask for older rows: see `shouldLoadOlder`.
  const askedAt = React.useRef({ key: filterKey, count: -1 });
  const onRowsRendered = React.useCallback(
    ({ stopIndex }: { startIndex: number; stopIndex: number }) => {
      const asked = askedAt.current.key === filterKey ? askedAt.current.count : -1;
      if (!shouldLoadOlder(stopIndex, rows.length, exhausted, asked)) return;
      // Recorded once a read started: an ask that found one already out must be made again.
      if (loadOlder()) askedAt.current = { key: filterKey, count: rows.length };
    },
    [filterKey, rows.length, exhausted, loadOlder],
  );

  const columns = showAgent ? COLUMNS_WITH_AGENT : COLUMNS;
  const rowProps = React.useMemo<RowProps>(
    () => ({
      rows,
      pending,
      openId,
      now,
      today,
      columns,
      showAgent,
      activeIndex: roving.highlightIndex,
      tabStopIndex: roving.activeIndex,
      setActiveIndex: roving.setActiveIndex,
      onToggle: toggle,
      onOpenQuery,
      onOpenSession,
    }),
    [rows, pending, openId, now, today, columns, showAgent, roving.highlightIndex, roving.activeIndex, roving.setActiveIndex, toggle, onOpenQuery, onOpenSession],
  );

  return (
    <div data-testid="activity-table" style={{ minWidth: 0, display: 'flex', flexDirection: 'column', ...(fill ? { flex: 1, minHeight: 0 } : {}) }}>
      <div
        ref={grid}
        role="grid"
        aria-label="Agent calls"
        aria-rowcount={rows.length + 1}
        tabIndex={roving.containerProps.tabIndex}
        aria-activedescendant={roving.containerProps['aria-activedescendant']}
        onFocus={roving.containerProps.onFocus}
        onBlur={roving.containerProps.onBlur}
        onKeyDown={handleKeyDown}
        style={{ display: 'flex', flexDirection: 'column', ...(fill ? { flex: 1, minHeight: 0 } : {}) }}
      >
        <div
          role="row"
          aria-rowindex={1}
          style={{
            display: 'grid',
            gridTemplateColumns: columns,
            columnGap: themeVars.gapSm,
            padding: '0 14px',
            minHeight: 28,
            alignItems: 'center',
            fontSize: T.fsXs,
            color: T.textGhost,
            fontWeight: 500,
            borderTop: `1px solid ${T.border}`,
          }}
        >
          <span role="columnheader">Time</span>
          {showAgent && <span role="columnheader">Agent</span>}
          <span role="columnheader">Tool</span>
          <span role="columnheader">Target</span>
          <span role="columnheader" style={{ textAlign: 'right' }}>
            Result
          </span>
        </div>
        {rows.length === 0 ? (
          <p style={{ margin: 0, padding: '10px 14px', fontSize: T.fsSm, color: T.textMuted }}>
            {loading ? 'Loading…' : failed ? 'Could not read the Agent Read Log.' : empty}
          </p>
        ) : (
          <List<RowProps>
            // react-window labels its container `role="list"`; the rows are `row`s of the grid, in one group.
            role="rowgroup"
            {...listScrollerProps}
            listRef={listRef}
            data-testid="activity-scroll"
            rowComponent={ActivityRow}
            rowCount={rows.length}
            rowHeight={rowHeight}
            rowProps={rowProps}
            rowKey={rowKey}
            overscanCount={4}
            onRowsRendered={onRowsRendered}
            onScroll={(e) => restorer.onScroll(e.currentTarget)}
            style={fill ? { flex: 1, minHeight: 0 } : { height: selfSizedHeight(rows.length, (i) => rowHeight.getRowHeight(i) ?? ROW_HEIGHT) }}
          />
        )}
      </div>
      {seekMissing && (
        <p role="status" data-testid="activity-seek-missing" style={{ margin: 0, padding: '8px 14px', borderTop: `1px solid ${T.border}`, fontSize: T.fsSm, color: T.textMuted }}>
          {exhausted ? 'This call is not in the Agent Read Log.' : 'This call is not in the loaded rows.'}
        </p>
      )}
      {rows.length > 0 && !exhausted && (
        <div style={{ padding: '8px 14px', borderTop: `1px solid ${T.border}`, display: 'flex', alignItems: 'center', gap: themeVars.gapSm }}>
          {olderFailed && (
            <span role="alert" style={{ fontSize: T.fsSm, color: T.redText }}>
              Could not load older calls.
            </span>
          )}
          <Button size="compact-xs" variant={olderFailed ? 'default' : 'subtle'} color="gray" onClick={() => void loadOlder()}>
            {olderFailed ? 'Retry' : 'Load older'}
          </Button>
        </div>
      )}
    </div>
  );
}

/** Moves a scrolled list down by `by` pixels so what was in view stays; a list at the top keeps showing the newest rows. */
function holdScrollOffset(scroller: HTMLElement | null, by: number): void {
  if (scroller && scroller.scrollTop > 0) scroller.scrollTop += by;
}

/** A row keeps its place, and its measured height, by the call it shows, not by its index. */
function rowKey(index: number, props: RowProps): string {
  return props.rows[index]!.id;
}
