import React from 'react';
import { Button, Group } from '@mantine/core';
import type { LiveOp } from '@shared/types';
import { I } from '../../../icons';
import { themeVars } from '../../../theme/themeVars';
import { copyToClipboard } from '../../../utils/clipboard';
import { formatDocsForCopy, toMongoshLiteral } from '../../../utils/copyFormat';
import { formatLiveTime, type TimeZone } from '../../../utils/dateTime';
import { isRecord } from '../../../utils/displayValue';
import { JsonTree } from '../Aggregation/JsonTree';
import { useCopyFormat } from '../views/useCopyFormat';
import { getDocId } from '../views/docId';
import { updateSummary, type FeedChange } from './liveFeed';
import { LIVE_GRID, LIVE_OP_LABEL } from './liveLayout';

const MONO = '"JetBrains Mono", monospace';
/** Enough to fill the widest window; the rest is in the opened row. */
const SUMMARY_CHARS = 300;

const OP_COLORS: Record<LiveOp, { background: string; color: string }> = {
  insert: { background: themeVars.greenSoft, color: themeVars.greenText },
  update: { background: themeVars.accentSoft, color: themeVars.accentInk },
  replace: { background: themeVars.warnSoft, color: themeVars.warnText },
  delete: { background: themeVars.redSoft, color: themeVars.redText },
};

// Canonical EJSON, read as the views read a document: its sentinels stay objects.
const parse = (json: string | undefined): unknown => (json === undefined ? undefined : (JSON.parse(json) as unknown));

function summaryOf(change: FeedChange): string {
  if (change.op === 'delete') return 'The document is gone. Only its _id is sent.';
  if (change.tooLarge) return 'This change is over 1 MB, so its values are not shown.';
  if (change.op === 'update') {
    return updateSummary(
      Object.keys(parse(change.setJson) as object),
      change.removed ?? [],
      (change.truncated ?? []).map((t) => t.field),
    );
  }
  const doc = parse(change.documentJson);
  if (!isRecord(doc)) return 'The document was gone before it could be read.';
  // The `_id` has its own column.
  const rest = Object.fromEntries(Object.entries(doc).filter(([key]) => key !== '_id'));
  return toMongoshLiteral(rest, 'inline').slice(0, SUMMARY_CHARS);
}

function Detail({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div style={{ minWidth: 0 }}>
      <div style={{ fontSize: themeVars.fsXs, fontWeight: 600, color: themeVars.textMuted, marginBottom: 4 }}>{title}</div>
      {children}
    </div>
  );
}

function Names({ list }: { list: readonly string[] }) {
  return <div style={{ fontFamily: MONO, fontSize: themeVars.fsXs, overflowWrap: 'anywhere' }}>{list.join(', ')}</div>;
}

function OpenedChange({ change, onShowDocument }: { change: FeedChange; onShowDocument: (filter: string) => void }) {
  const [format] = useCopyFormat();
  const set = parse(change.setJson);
  const doc = parse(change.documentJson);
  const removed = change.removed ?? [];
  const shortened = (change.truncated ?? []).map((t) => `${t.field} (now ${t.newSize} long)`);
  const copy = () => {
    const whole = {
      operationType: change.op,
      at: { $date: change.at },
      _id: parse(change.idJson),
      ...(set === undefined ? {} : { updatedFields: set, removedFields: change.removed, truncatedArrays: change.truncated }),
      ...(doc === undefined ? {} : { document: doc }),
    };
    void copyToClipboard(formatDocsForCopy([whole], format), 'Change copied');
  };
  return (
    <div
      data-testid="live-change-detail"
      style={{
        display: 'grid',
        gap: themeVars.gapMd,
        padding: '10px 16px 12px 36px',
        background: themeVars.surface,
        borderBottom: `1px solid ${themeVars.border}`,
      }}
    >
      {isRecord(set) && Object.keys(set).length > 0 && (
        <Detail title="Fields set">
          <JsonTree value={set} />
        </Detail>
      )}
      {removed.length > 0 && (
        <Detail title="Fields removed">
          <Names list={removed} />
        </Detail>
      )}
      {shortened.length > 0 && (
        <Detail title="Arrays shortened">
          <Names list={shortened} />
        </Detail>
      )}
      {doc !== undefined && (
        <Detail title="Document after the change">
          <JsonTree value={doc} />
        </Detail>
      )}
      <Group gap="xs">
        {change.op !== 'delete' && (
          <Button variant="default" size="compact-xs" onClick={() => onShowDocument(`{"_id":${change.idJson}}`)}>
            Open in Documents
          </Button>
        )}
        <Button variant="default" size="compact-xs" onClick={copy}>
          Copy change
        </Button>
      </Group>
    </div>
  );
}

interface LiveChangeRowProps {
  change: FeedChange;
  timeZone: TimeZone;
  onShowDocument: (filter: string) => void;
}

/** One change of the feed, opening on what it did. Memoized: a busy feed adds rows many times a second. */
export const LiveChangeRow = React.memo(function LiveChangeRow({ change, timeZone, onShowDocument }: LiveChangeRowProps) {
  const T = themeVars;
  const [open, setOpen] = React.useState(false);
  const summary = React.useMemo(() => summaryOf(change), [change]);
  const label = LIVE_OP_LABEL[change.op];
  const id = getDocId({ _id: parse(change.idJson) }, timeZone);
  return (
    <li>
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        className="atelier-live-row"
        style={{
          ...LIVE_GRID,
          width: '100%',
          height: 30,
          border: 'none',
          borderBottom: `1px solid ${T.border}`,
          background: open ? T.surfaceRaised : 'transparent',
          color: T.text,
          fontSize: T.fsXs,
          textAlign: 'left',
          cursor: 'pointer',
        }}
      >
        <span aria-hidden="true" style={{ display: 'inline-flex', color: T.textMuted }}>
          {open ? I.chevD : I.chevR}
        </span>
        <span style={{ fontFamily: MONO, color: T.textMuted }}>{formatLiveTime(new Date(change.at), timeZone)}</span>
        <span>
          <span style={{ ...OP_COLORS[change.op], padding: '1px 6px', borderRadius: T.rx, fontWeight: 600 }}>{label}</span>
        </span>
        <span style={{ fontFamily: MONO, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{id}</span>
        <span style={{ fontFamily: MONO, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{summary}</span>
      </button>
      {open && <OpenedChange change={change} onShowDocument={onShowDocument} />}
    </li>
  );
});
