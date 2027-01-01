import React from 'react';
import { ActionIcon, Button, Group, Text, Tooltip } from '@mantine/core';
import { themeVars } from '../../theme/themeVars';
import { I } from '../../icons';
import { api, getErrorMessage, isIpcError } from '../../api/atelier';
import { ejsonStringify } from '../../utils/ejson';
import { isRecord, shownText, toDisplayValue } from '../../utils/displayValue';
import type { ReferenceResolveResult, ReferenceRule } from '@shared/types';
import { isSameReferenceTarget, makeFrameId, renderDisplayTemplate } from './display';
import { useReferenceRules } from './useReferenceRules';
import { ReferenceChip } from './ReferenceChip';
import type { TimeZone } from '../../utils/dateTime';
import { useFirstSteps } from '../firstSteps/FirstStepsContext';
import { useTimeZone } from '../../state/timeZone';

export interface ReferenceFrame {
  id: string;
  rule: ReferenceRule;
  /** Value from the source field: EJSON-encoded as the results carry it, or BSON objects in a restored frame. */
  value: unknown;
  label: string;
  /** A document picked from a list, shown from the list's own copy. */
  picked?: boolean;
  /**
   * The Connection the frame was opened on. A shared (Family-owned) rule names
   * no server, so a drawer pinned across a tab switch must keep reading through
   * this one rather than the newly focused tab's.
   */
  connectionId?: string;
}

export interface ReferenceDrawerProps {
  stack: ReferenceFrame[];
  /** The Connection the drawer's collection tab is on: the one a shared (Family-owned) frame's rules are read through. */
  connectionId: string;
  pinned: boolean;
  onPush: (frame: ReferenceFrame) => void;
  onPop: () => void;
  onClose: () => void;
  onTogglePin: () => void;
  width: number;
}

interface LoadedFrame {
  result: ReferenceResolveResult | null;
  loading: boolean;
  error: string | null;
  /** Opened from a list with its document in hand, so there is nothing to resolve. */
  picked?: boolean;
}

/**
 * The Connection a frame's rule reads through: its owner when a Connection
 * owns it, else the Connection the frame was opened on, else the tab's. A
 * frame persisted before rules had an owner carries `connectionId` on its
 * rule instead, so that is read too.
 */
function frameConnectionId(frame: ReferenceFrame, tabConnectionId: string): string {
  const legacy = (frame.rule as { connectionId?: unknown }).connectionId;
  if (typeof legacy === 'string') return legacy;
  if ('connectionId' in frame.rule.owner) return frame.rule.owner.connectionId;
  return frame.connectionId ?? tabConnectionId;
}

export function ReferenceDrawer({
  stack,
  connectionId,
  pinned,
  onPush,
  onPop,
  onClose,
  onTogglePin,
  width,
}: ReferenceDrawerProps) {
  const timeZone = useTimeZone();
  const { complete: completeFirstStep } = useFirstSteps();
  const T = themeVars;
  const [loaded, setLoaded] = React.useState<Record<string, LoadedFrame>>({});
  const topFrame = stack[stack.length - 1];

  // Drop entries that are no longer in the stack so navigating deeply doesn't
  // leak every resolved doc for the session.
  React.useEffect(() => {
    const ids = new Set(stack.map((f) => f.id));
    setLoaded((prev) => {
      let changed = false;
      const next: Record<string, LoadedFrame> = {};
      for (const [id, entry] of Object.entries(prev)) {
        if (ids.has(id)) next[id] = entry;
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [stack]);

  React.useEffect(() => {
    if (!topFrame || loaded[topFrame.id]?.picked) return;
    let cancelled = false;
    setLoaded((prev) => {
      if (prev[topFrame.id]) return prev;
      return { ...prev, [topFrame.id]: { result: null, loading: true, error: null } };
    });
    void (async () => {
      try {
        const result = await api.refs.resolve({
          ruleId: topFrame.rule.id,
          // A shared rule names no server, so it is read through the Connection the frame belongs to.
          connectionId: frameConnectionId(topFrame, connectionId),
          valueEjson: ejsonStringify(topFrame.value),
        });
        if (cancelled) return;
        setLoaded((prev) => ({
          ...prev,
          [topFrame.id]: { result, loading: false, error: null },
        }));
        if (result.found) completeFirstStep('follow-reference');
      } catch (err) {
        if (cancelled) return;
        setLoaded((prev) => ({
          ...prev,
          [topFrame.id]: {
            result: null,
            loading: false,
            error: isIpcError(err) ? err.message : getErrorMessage(err, 'Failed to resolve'),
          },
        }));
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [topFrame?.id]);

  const nestedRules = useReferenceRules(
    topFrame ? frameConnectionId(topFrame, connectionId) : null,
    topFrame?.rule.targetDb ?? null,
    topFrame?.rule.targetCollection ?? null,
  );

  if (!topFrame) return null;

  const frame = loaded[topFrame.id];
  const docs = frame?.result?.documents ?? [];
  const isList = docs.length > 1;
  const singleDoc = docs.length === 1 ? docs[0] : null;
  const docRecord = isRecord(singleDoc) ? singleDoc : null;
  const title =
    docRecord && topFrame.rule.displayTemplate
      ? renderDisplayTemplate(topFrame.rule.displayTemplate, docRecord, timeZone)
      : isList
        ? `${docs.length} matches in ${topFrame.rule.targetCollection}`
        : topFrame.rule.targetCollection;

  const handleNestedClick = (rule: ReferenceRule, field: string, value: unknown) => {
    if (isSameReferenceTarget(topFrame, rule, value)) return;
    onPush({
      id: makeFrameId(rule),
      rule,
      value,
      label: field,
      connectionId: frameConnectionId(topFrame, connectionId),
    });
  };

  // Drilling into one element of a multi-doc list opens the document already in
  // hand. Resolving again by its targetField could not: the field may be dotted
  // or outside the rule's projection, and a value two documents share would only
  // resolve back to this list.
  const handleListPick = (doc: Record<string, unknown>) => {
    const id = makeFrameId(topFrame.rule);
    const result = { ruleId: topFrame.rule.id, found: true, documents: [doc], durationMs: 0 };
    setLoaded((prev) => ({ ...prev, [id]: { result, loading: false, error: null, picked: true } }));
    onPush({
      id,
      rule: topFrame.rule,
      value: doc[topFrame.rule.targetField] ?? doc._id,
      // Kept with the tab, so its dates are UTC; the trail writes them in the shown zone.
      label: pickedLabel(topFrame.rule, doc, 'UTC'),
      picked: true,
      connectionId: frameConnectionId(topFrame, connectionId),
    });
  };

  return (
    <div
      role="complementary"
      aria-label="Reference drawer"
      style={{
        width,
        display: 'flex',
        flexDirection: 'column',
        borderLeft: `1px solid ${T.borderMed}`,
        background: T.surface,
        boxShadow: T.shadowLg,
        height: '100%',
        overflow: 'hidden',
        flexShrink: 0,
      }}
    >
      <Group
        gap={themeVars.gapXs}
        wrap="nowrap"
        style={{
          padding: '8px 10px',
          borderBottom: `1px solid ${T.border}`,
          background: T.surfaceRaised,
          flexShrink: 0,
        }}
      >
        <Tooltip label={stack.length > 1 ? 'Back' : 'Top of stack'} withArrow>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            onClick={onPop}
            disabled={stack.length <= 1}
            aria-label="Back"
          >
            {I.chevL}
          </ActionIcon>
        </Tooltip>
        <div style={{ flex: 1, overflow: 'hidden' }}>
          <BreadcrumbTrail stack={stack} loaded={loaded} />
        </div>
        <Tooltip label={pinned ? 'Unpin (close on tab switch)' : 'Pin open'} withArrow>
          <Button
            variant={pinned ? 'light' : 'default'}
            size="compact-xs"
            onClick={onTogglePin}
            aria-pressed={pinned}
          >
            {pinned ? 'Pinned' : 'Pin'}
          </Button>
        </Tooltip>
        <Tooltip label="Close" withArrow>
          <ActionIcon
            variant="subtle"
            color="gray"
            size="sm"
            onClick={onClose}
            aria-label="Close reference drawer"
          >
            {I.close}
          </ActionIcon>
        </Tooltip>
      </Group>

      <div style={{ flex: 1, overflowY: 'auto', overflowX: 'hidden' }}>
        <div
          style={{
            padding: '10px 12px',
            borderBottom: `1px solid ${T.border}`,
            background: T.surface,
          }}
        >
          <Text fz={T.fsXs} c="dimmed" tt="uppercase" style={{ letterSpacing: '0.06em' }}>
            {topFrame.rule.targetDb}.{topFrame.rule.targetCollection}
          </Text>
          <Text size="sm" fw={600} mt={4}>
            {title}
          </Text>
        </div>

        {frame?.loading && (
          <div style={{ padding: 14, color: T.textMuted, fontSize: T.fsSm }}>Loading…</div>
        )}
        {frame?.error && (
          <div style={{ padding: 14, color: T.warn, fontSize: T.fsSm }}>{frame.error}</div>
        )}
        {frame && !frame.loading && !frame.error && frame.result && !frame.result.found && (
          <div style={{ padding: 14, color: T.textMuted, fontSize: T.fsSm }}>
            No matching document.
          </div>
        )}
        {frame && !frame.loading && !frame.error && isList && (
          <DocList
            docs={docs}
            displayTemplate={topFrame.rule.displayTemplate}
            onPick={handleListPick}
          />
        )}
        {frame && !frame.loading && !frame.error && !isList && docRecord && (
          <DocFields
            doc={docRecord}
            rulesByField={nestedRules.byField}
            onFollow={handleNestedClick}
          />
        )}
      </div>
    </div>
  );
}

/** What the trail calls a document picked from a list. */
function pickedLabel(rule: ReferenceRule, doc: Record<string, unknown>, timeZone: TimeZone): string {
  return (rule.displayTemplate ? renderDisplayTemplate(rule.displayTemplate, doc, timeZone) : '') || rule.targetCollection;
}

function BreadcrumbTrail({ stack, loaded }: { stack: ReferenceFrame[]; loaded: Record<string, LoadedFrame> }) {
  const timeZone = useTimeZone();
  const labelOf = (f: ReferenceFrame): string => {
    const entry = loaded[f.id];
    const doc = entry?.picked ? entry.result?.documents[0] : undefined;
    return isRecord(doc) ? pickedLabel(f.rule, doc, timeZone) : f.label;
  };
  return (
    <Group gap={themeVars.gapXs} wrap="nowrap" style={{ overflow: 'hidden' }}>
      {stack.map((f, i) => {
        const last = i === stack.length - 1;
        return (
          <React.Fragment key={f.id}>
            {i > 0 && (
              <Text size="xs" c="dimmed" span>
                {'›'}
              </Text>
            )}
            <Text size="xs" c={last ? undefined : 'dimmed'} fw={last ? 600 : 400} truncate>
              {labelOf(f)}
            </Text>
          </React.Fragment>
        );
      })}
    </Group>
  );
}

interface DocListProps {
  docs: unknown[];
  displayTemplate?: string | null;
  onPick: (doc: Record<string, unknown>) => void;
}

/**
 * Render a multi-doc result as a clickable list. Each row resolves its label
 * via the rule's display template (falling back to `_id` / first scalar
 * field), and clicking pushes a child frame for that single doc.
 */
function DocList({ docs, displayTemplate, onPick }: DocListProps) {
  const timeZone = useTimeZone();
  const T = themeVars;
  return (
    <div>
      {docs.map((doc, idx) => {
        if (!isRecord(doc)) {
          return (
            <div
              key={idx}
              style={{
                padding: '8px 12px',
                borderBottom: `1px solid ${T.border}`,
                fontSize: T.fsSm,
                color: T.textMuted,
                fontStyle: 'italic',
              }}
            >
              (non-object document)
            </div>
          );
        }
        const label =
          (displayTemplate ? renderDisplayTemplate(displayTemplate, doc, timeZone) : '') ||
          fallbackLabel(doc, timeZone);
        return (
          <Button
            key={idx}
            onClick={() => onPick(doc)}
            variant="subtle"
            color="gray"
            size="compact-sm"
            fz={T.fsSm}
            fw={400}
            fullWidth
            radius={0}
            justify="space-between"
            rightSection={<span style={{ color: T.accent }}>↗</span>}
            styles={{
              root: { borderBottom: `1px solid ${T.border}`, color: T.text },
              inner: { width: '100%' },
              // `minWidth: 0` is what actually lets the label ellipse: it is a
              // nowrap flex item, so without it the display-template text
              // pushes the ↗ out instead of truncating.
              label: {
                flex: 1,
                minWidth: 0,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                display: 'block',
                height: 'auto',
                textAlign: 'left',
              },
            }}
          >
            {label}
          </Button>
        );
      })}
    </div>
  );
}

function fallbackLabel(doc: Record<string, unknown>, timeZone: TimeZone): string {
  const id = doc._id;
  if (id !== undefined && id !== null) {
    return shownText(toDisplayValue(id), timeZone);
  }
  // Pick the first non-object scalar so the list isn't a sea of "{n}"s.
  for (const [, v] of Object.entries(doc)) {
    if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
      return String(v);
    }
  }
  return '(unnamed)';
}

interface DocFieldsProps {
  doc: Record<string, unknown>;
  rulesByField: Map<string, ReferenceRule>;
  onFollow: (rule: ReferenceRule, field: string, value: unknown) => void;
}

function DocFields({ doc, rulesByField, onFollow }: DocFieldsProps) {
  const timeZone = useTimeZone();
  const T = themeVars;
  const entries = Object.entries(doc);
  if (entries.length === 0) {
    return (
      <div style={{ padding: 14, color: T.textMuted, fontSize: T.fsSm, fontStyle: 'italic' }}>
        Document is empty.
      </div>
    );
  }

  return (
    <div>
      {entries.map(([field, value]) => {
        const dv = toDisplayValue(value);
        const rule = rulesByField.get(field);
        return (
          <div
            key={field}
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: themeVars.gapXs,
              padding: '6px 12px',
              borderBottom: `1px solid ${T.border}`,
              fontSize: T.fsXs,
            }}
          >
            <span
              style={{
                color: T.textMuted,
                fontFamily: 'monospace',
                minWidth: 100,
                maxWidth: 160,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                flexShrink: 0,
              }}
            >
              {field}
            </span>
            <span
              style={{
                color: T.text,
                fontFamily: 'monospace',
                flex: 1,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
              }}
            >
              {dv.type === 'string' ? `"${dv.display}"` : shownText(dv, timeZone)}
            </span>
            {rule && (
              <ReferenceChip
                rule={rule}
                onHover={() => {}}
                onLeave={() => {}}
                onClick={() => onFollow(rule, field, value)}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}
