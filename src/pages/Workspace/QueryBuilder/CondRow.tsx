import React from 'react';
import { Button, TextInput } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { notify } from '../../../theme/notifications';
import { getErrorMessage } from '../../../api/atelier';
import { recordOperatorPick, useBuilderPrefs } from '../../../state/builderPrefs';
import { valTypeFromDisplayType, opAppliesTo } from '../builder';
import {
  isCompilableOp,
  updateAt,
  insertAt,
  removeAt,
  wrapInGroup,
  toRawNode,
  type GroupNode,
  type CondNode,
  type NodePath,
} from '../filterTree';
import { useSuggestions } from '../../../features/fieldSuggestions/useSuggestions';
import { SuggestionPopover } from '../../../features/fieldSuggestions/SuggestionPopover';
import { DEFAULT_FIELD_SOURCES } from '../../../features/fieldSuggestions/sources';
import { operatorDisplay } from '../../../features/fieldSuggestions/operators';
import type { SuggestionContext } from '../../../features/fieldSuggestions/types';
import { CondValueEditor, type ValueNotice } from '../CondValueEditor';
import {
  convertedNoticeText,
  kindSwitchPatch,
  operatorSwitch,
  planFieldKind,
  removedNoticeText,
  sampleHintText,
  sampleShare,
} from '../kindChange';
import { useStructureEntries } from '../useStructureEntries';
import { condTypeWarning, condValueKind, valTypePatch } from '../condValue';
import { checkFieldType } from '../schemaSummary';
import { fieldTypeSplit } from '../fieldTypeSplit';
import { isMixedSplit } from '../mixedField';
import type { DisplayType } from '../../../utils/displayValue';
import { FilterUndoContext, WideContext } from './contexts';
import { insertRowKeepingFocus, moveRowKeepingFocus } from './focus';
import { GroupWithStrip } from './GroupWithStrip';
import { useRowDropHandlers } from './rowDrop';
import { IncludeBox, RowMenu } from './RowControls';
import { sameRowProps, type RowNotice, type RowPlaceProps, type TreeEditProps } from './rowTypes';
import { dimFor, groupPosition, pathKey, rowIdentity, sameRow, toggleDisabled } from './treeRows';
import { useOperatorBox } from './useOperatorBox';

export const CondRow = React.memo(function CondRow({
  node,
  path,
  getRoot,
  parentLogic,
  applyEdit,
  problem,
  readOnly,
  activeDropPath,
  setActiveDropPath,
  suggestionContext,
  canMoveUp,
  canMoveDown,
  excludedNoteId,
  notice,
  setNotice,
}: TreeEditProps & RowPlaceProps & {
  node: CondNode;
  path: NodePath;
  problem: string | undefined;
  suggestionContext: SuggestionContext | null;
  /** This row's notice, while the tree is still the one it speaks of. */
  notice: RowNotice | null;
  setNotice: (notice: RowNotice) => void;
}) {
  const T = themeVars;
  const fieldInputRef = React.useRef<HTMLInputElement>(null);
  const [fieldPopoverOpen, setFieldPopoverOpen] = React.useState(false);
  // A list closes 100ms after its box blurs, so a click on a row lands first.
  // That timer must not outlive the next focus, or it closes the list the
  // refocus just opened: a box refocused inside the 100ms lost its list.
  const fieldCloseTimer = React.useRef<number | undefined>(undefined);
  React.useEffect(
    () => () => window.clearTimeout(fieldCloseTimer.current),
    [],
  );
  const { items: fieldSuggestionItems } = useSuggestions(
    fieldPopoverOpen ? suggestionContext : null,
    node.field,
    { fieldSources: DEFAULT_FIELD_SOURCES },
  );

  const patch = (p: Partial<CondNode>, key?: string) =>
    applyEdit(updateAt(getRoot(), path, sameRow(node, { ...node, ...p })), key);
  const undoFilter = React.useContext(FilterUndoContext);
  const { autoConvert } = useBuilderPrefs();
  // Counts the times the field gave this row its type; the chip flashes on each.
  const [typeFlash, setTypeFlash] = React.useState(0);
  /** `base` with `p` applied, as the same row. */
  const rowWith = (from: GroupNode, base: CondNode, p: Partial<CondNode>) =>
    updateAt(from, path, sameRow(node, { ...base, ...p }));
  /**
   * The operator moves between one value and a list: `=` makes the value the
   * first chip, `$in` keeps the first chip, and what was dropped can be undone.
   */
  const changeOp = (op: string) => {
    const switched = operatorSwitch(node, op);
    // Leaving `$regex` drops its option letters (they mean nothing to any other operator), with Undo.
    const droppedOptions = node.op === '$regex' && op !== '$regex' && node.options ? node.options : null;
    const final = rowWith(getRoot(), node, {
      op,
      ...(switched ? { value: switched.value, ...(switched.valType ? { valType: switched.valType } : {}) } : {}),
      ...(droppedOptions ? { options: undefined } : {}),
    });
    applyEdit(final);
    if (droppedOptions) {
      setNotice({
        root: final,
        row: rowIdentity(node),
        kind: 'undo',
        text: `Pattern options ${[...droppedOptions].join(', ')} ${droppedOptions.length === 1 ? 'was' : 'were'} removed`,
        action: 'undo',
      });
    } else if (switched && switched.removed.length > 0) {
      setNotice({ root: final, row: rowIdentity(node), kind: 'undo', text: removedNoticeText(switched.removed), action: 'undo' });
    }
  };
  const {
    opInputRef,
    opCloseTimer,
    opPopoverOpen,
    setOpPopoverOpen,
    opValue,
    opToken,
    opSuggestionItems,
    setOpDraft,
    symbolResolvedByPopover,
    commitOpDraft,
    handleOpKeyDown,
  } = useOperatorBox(node, suggestionContext, changeOp);
  // Keystrokes in one text box of this row are one undo step, not one each:
  // the box's name becomes a key unique to this row.
  const patchBox = (p: Partial<CondNode>, box?: string) =>
    patch(p, box === undefined ? undefined : `${pathKey(path)}:${box}`);
  const rowDrop = useRowDropHandlers(node, path, getRoot, parentLogic, applyEdit, readOnly, activeDropPath, setActiveDropPath);
  // The sample is only a hint: it never blocks the row from printing.
  const structureEntries = useStructureEntries(suggestionContext, node.field.trim() !== '');
  const typeWarning = condTypeWarning(structureEntries, node);

  // The row meets a field the sample types as `typeName`. A blank box takes
  // the type. A value that reads as it converts, with an Undo; one that does
  // not stays, with an offer. A row sending null must stay null, or
  // `$ne: null` turns into `$ne: ""`, which matches null and missing fields.
  // `pickedField` is a field chosen from the list: it is its own undo step, so
  // the conversion's Undo leaves the field in place.
  const settleKind = (
    fieldName: string,
    typeName: DisplayType | undefined,
    share: ReturnType<typeof sampleShare>,
    pickedField?: string,
  ) => {
    const base: CondNode = pickedField === undefined ? node : { ...node, field: pickedField };
    const root = getRoot();
    const fieldStep = pickedField === undefined ? root : rowWith(root, node, { field: pickedField });
    const plan = planFieldKind(base, valTypeFromDisplayType(typeName), share, { autoConvert });
    if (plan.kind === 'adopt') {
      applyEdit(rowWith(root, node, { ...(pickedField === undefined ? {} : { field: pickedField }), ...plan.patch }));
      setTypeFlash((n) => n + 1);
      return;
    }
    if (pickedField !== undefined) applyEdit(fieldStep);
    if (plan.kind === 'convert') {
      const next = rowWith(fieldStep, base, plan.patch);
      applyEdit(next);
      setNotice({ root: next, row: rowIdentity(node), kind: 'undo', text: convertedNoticeText(plan.to, fieldName), action: 'undo' });
      setTypeFlash((n) => n + 1);
    } else if (plan.kind === 'hint') {
      setNotice({ root: fieldStep, row: rowIdentity(node), kind: 'hint', text: sampleHintText(fieldName, plan.to, plan.share), action: plan.to });
    }
  };
  // Every way out of the field box (Tab, Escape, a click away, a pick) ends
  // with the row typed like the sample says its field is. A pick does it
  // itself and flags this blur as already handled.
  const fieldPickedRef = React.useRef(false);
  // The field text when the box took focus: tabbing through without editing it
  // must keep a type the person chose by hand on a blank row.
  const fieldOnFocusRef = React.useRef<string | null>(null);
  const settleFieldType = () => {
    if (fieldPickedRef.current) {
      fieldPickedRef.current = false;
      return;
    }
    if (fieldOnFocusRef.current === node.field) return;
    const field = node.field.trim();
    const dominant = field === '' ? null : checkFieldType(structureEntries, field, '');
    if (!dominant) {
      // A field with two kinds has no dominant one: a blank row takes the
      // commoner (no share, so a typed value is never converted or flagged).
      const entry = field === '' ? undefined : structureEntries.get(field);
      const split = entry ? fieldTypeSplit(entry) : [];
      if (isMixedSplit(split)) settleKind(field, split[0]!.type as DisplayType, null);
      return;
    }
    settleKind(field, dominant.expectedType as DisplayType, sampleShare(structureEntries.get(field)));
  };
  const toValueNotice = (n: RowNotice): ValueNotice => {
    const action = n.action;
    return {
      kind: n.kind,
      text: n.text,
      actionLabel: action === 'undo' ? 'Undo' : `Use ${action}`,
      // "Use" always converts what it can: the notice only appears when the
      // value was left alone, and the person has now asked for the type.
      onAction: action === 'undo' ? undoFilter : () => patch(kindSwitchPatch(node, action, { autoConvert: true })),
    };
  };
  // Escape stays with the box: it closes the list when one is showing (the
  // popover has already claimed that key) and otherwise leaves the box. Either
  // way the Inspector around the builder must not see it, since it closes on
  // an Escape nobody took.
  const handleFieldKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    const listWasClosed = !e.defaultPrevented;
    e.preventDefault();
    e.stopPropagation();
    if (listWasClosed) fieldInputRef.current?.blur();
  };
  const remove = () => applyEdit(removeAt(getRoot(), path));
  const wrap = () => applyEdit(wrapInGroup(getRoot(), path, '$and'));
  // NOT over any subtree is a one-child `$nor`: no new node kind, and it
  // prints and parses as plain MongoDB.
  const negate = () => applyEdit(wrapInGroup(getRoot(), path, '$nor'));
  const duplicate = () => applyEdit(insertAt(getRoot(), path.slice(0, -1), { ...node }));
  const move = (delta: number) => moveRowKeepingFocus(getRoot(), path, delta, applyEdit);
  const insert = (offset: 0 | 1) => insertRowKeepingFocus(getRoot(), path, offset, applyEdit);
  // Converts on the *typed* op, not only the committed one: `toRawNode` falls
  // back to a blank pending raw node whenever the op is uncompilable (below),
  // regardless of which uncompilable text it was given, so a still-drafted
  // `$elemMatch` converts the same as a committed one would.
  const convertToRaw = () => applyEdit(updateAt(getRoot(), path, toRawNode({ ...node, op: opToken })));
  const toggle = () => applyEdit(updateAt(getRoot(), path, sameRow(node, toggleDisabled(node))));
  const dim = dimFor(node);

  // §6 — typing an unmodelled op (e.g. $elemMatch) is no longer a dead end:
  // offer a one-click escape to a raw clause the instant the op looks
  // unencodable, independent of whether the row currently has a print
  // problem (a pending row with an empty field never has one — §5.4). Keyed
  // on the draft (`opToken`), not the committed `node.op` — the whole point
  // is not waiting for a commit that would otherwise never come for text
  // like `$elemMatch`.
  const showConvertToRaw = opToken.startsWith('$') && !isCompilableOp(opToken);
  // With a usable operator, a print problem can only be about the value, so
  // it shows under the value input as that input's description; an operator
  // problem stays on the row.
  const valueProblem = isCompilableOp(node.op) ? problem : undefined;
  const opProblem = valueProblem === undefined ? problem : undefined;
  // Advice only (W04 §2c): the row still prints and runs.
  const opMismatch = !opProblem && isCompilableOp(node.op) && !opAppliesTo(node.op, node.valType);

  const wide = React.useContext(WideContext);
  const kind = condValueKind(node);
  // Operator column: a fixed width per displayed operator text (`>=` is 2
  // chars, `$regex` 6, `$bitsAllClear` 13), from the committed operator rather than the draft, so typing in the box never moves the row.
  const opLength = operatorDisplay(node.op).length;
  const opWidth = opLength > 10 ? 118 : opLength > 5 ? 92 : 56;
  const valueOnFirstLine = kind === 'box' && wide;
  const hasSwitch = kind === 'exists' || kind === 'boolean';
  const columns = [
    '16px',
    `minmax(${hasSwitch ? 64 : 96}px, ${valueOnFirstLine ? '2fr' : '1fr'})`,
    `${opWidth}px`,
    ...(valueOnFirstLine ? ['minmax(0, 3fr)'] : hasSwitch ? ['var(--sw-w)'] : []),
    '24px',
  ].join(' ');
  const firstLine: React.CSSProperties = { gridRow: 1, opacity: dim, minWidth: 0 };

  return (
    <div
      className="cond-row"
      onDragOver={rowDrop.onDragOver}
      onDrop={rowDrop.onDrop}
      data-row-path={pathKey(path)}
      style={{
        position: 'relative',
        display: 'flex',
        flexDirection: 'column',
        gap: T.gapXs,
        marginBottom: 8,
        paddingBottom: 8,
        borderBottom: `1px solid ${T.border}`,
        background: rowDrop.isActive ? T.accentSoft : undefined,
        boxShadow: rowDrop.isActive ? `inset 0 0 0 1.5px ${T.accent}` : undefined,
        transition: 'background 120ms, box-shadow 120ms',
      }}
    >
      <div
        className={hasSwitch ? 'cond-switch-grid' : undefined}
        style={{ display: 'grid', gridTemplateColumns: columns, columnGap: T.gapXs, alignItems: 'center' }}
      >
        <div style={{ gridRow: 1, gridColumn: 1, display: 'flex', alignItems: 'center' }}>
        <IncludeBox
          node={node}
          label={node.field.trim() ? `Include condition ${node.field}` : 'Include condition'}
          readOnly={readOnly}
          onToggle={toggle}
          describedBy={excludedNoteId}
        />
        </div>
        <div style={{ ...firstLine, gridColumn: 2 }}>
          <TextInput
            ref={fieldInputRef}
            placeholder="field"
            value={node.field}
            disabled={readOnly}
            onChange={(e) => {
              patchBox({ field: e.target.value }, 'field');
              if (!fieldPopoverOpen) setFieldPopoverOpen(true);
            }}
            onFocus={() => {
              window.clearTimeout(fieldCloseTimer.current);
              fieldOnFocusRef.current = node.field;
              setFieldPopoverOpen(true);
            }}
            onKeyDown={handleFieldKeyDown}
            onBlur={() => {
              settleFieldType();
              fieldCloseTimer.current = window.setTimeout(() => setFieldPopoverOpen(false), 100);
            }}
            size="xs"
            styles={{ input: { height: 30, minHeight: 30 } }}
          />
          <SuggestionPopover
            open={fieldPopoverOpen}
            items={fieldSuggestionItems}
            anchorRef={fieldInputRef}
            onSelect={(s) => {
              if (s.kind === 'field') {
                // A null row has no value to retype, and a row with a value
                // already chose its type (a starter, or typing): only a blank
                // row takes the suggestion's type, or `$ne: null` turns into
                // `$ne: ""`, which matches null and missing fields.
                // The blur that follows runs against this render's stale row;
                // the flag tells it the pick already settled the type.
                fieldPickedRef.current = true;
                const blank = node.value.trim() === '';
                const dominant = checkFieldType(structureEntries, s.path, '');
                settleKind(
                  s.path,
                  blank ? s.type : (dominant?.expectedType as DisplayType | undefined),
                  dominant ? sampleShare(structureEntries.get(s.path)) : null,
                  s.path,
                );
              }
              setFieldPopoverOpen(false);
              fieldInputRef.current?.blur();
            }}
            onClose={() => setFieldPopoverOpen(false)}
          />
        </div>
        <div style={{ ...firstLine, gridColumn: 3 }}>
          <TextInput
            ref={opInputRef}
            placeholder="$op"
            value={opValue}
            disabled={readOnly}
            onChange={(e) => {
              setOpDraft(e.target.value);
              if (!opPopoverOpen) setOpPopoverOpen(true);
            }}
            onFocus={() => {
              window.clearTimeout(opCloseTimer.current);
              setOpPopoverOpen(true);
            }}
            onKeyDown={handleOpKeyDown}
            onBlur={() => {
              commitOpDraft();
              opCloseTimer.current = window.setTimeout(() => setOpPopoverOpen(false), 100);
            }}
            aria-invalid={!!opProblem}
            title={opProblem}
            error={!!opProblem}
            size="xs"
            styles={{ input: { fontFamily: 'monospace', height: 30, minHeight: 30, paddingInline: 6 } }}
          />
          <SuggestionPopover
            open={opPopoverOpen}
            items={opSuggestionItems}
            anchorRef={opInputRef}
            label="Operator suggestions"
            // Headers only over the unfiltered catalog. Focusing the box puts
            // the committed op in the token, which filters the list, so the
            // grouped view shows on a blank row or once the box is cleared.
            groupOperators={opToken.trim() === ''}
            onSelect={(s) => {
              if (s.kind === 'operator') {
                // The popover blurs the input on its way out, so the blur
                // handler runs next — against the *stale* `node.op`, because
                // this patch has not rendered yet. Without the flag, choosing
                // `$in` after typing `>` would land `$gt`: two patches in one
                // tick, and `patch` spreads a stale `node` rather than taking a
                // functional update.
                symbolResolvedByPopover.current = true;
                changeOp(s.name);
                recordOperatorPick(s.name).catch((err: unknown) =>
                  notify.error(getErrorMessage(err, 'Failed to save the operator ranking.')),
                );
                // A pick is itself a commit (per the issue's fix shape) — clear
                // the draft so the box falls back to `node.op` (about to become
                // `s.name`) instead of showing the typed text the pick replaced.
                setOpDraft(null);
              }
              setOpPopoverOpen(false);
              opInputRef.current?.blur();
            }}
            onClose={() => setOpPopoverOpen(false)}
          />
        </div>
        <CondValueEditor
          key={rowIdentity(node)}
          node={node}
          readOnly={readOnly}
          problem={valueProblem}
          onPatch={patchBox}
          onTypeChange={(vt) => patch(kindSwitchPatch(node, vt))}
          suggestionContext={suggestionContext}
          wide={wide}
          dim={dim}
          notice={notice && toValueNotice(notice)}
          typeFlash={typeFlash}
          sampleEntry={node.field.trim() === '' ? undefined : structureEntries.get(node.field.trim())}
          sampleWarning={
            typeWarning
              ? `Sample: ${typeWarning.field} is ${typeWarning.expectedType} in ${typeWarning.percent}% of documents that have it`
              : undefined
          }
        />
        <div style={{ gridRow: 1, gridColumn: -2, display: 'flex', justifyContent: 'flex-end' }}>
          <RowMenu
            ariaLabel={`Condition options ${groupPosition(path)}`}
            disabled={readOnly}
            onConvertToRaw={convertToRaw}
            onWrap={wrap}
            onNegate={negate}
            onInsert={insert}
            onDuplicate={duplicate}
            onRemove={remove}
            valueType={
              kind === 'box' ? undefined : { current: node.valType, onChange: (vt) => patch(valTypePatch(node, vt)) }
            }
            onMove={move}
            canMoveUp={canMoveUp}
            canMoveDown={canMoveDown}
            rowKey={pathKey(path)}
          />
        </div>
      </div>

      {showConvertToRaw && (
        <Button
          variant="subtle"
          color="yellow"
          size="compact-xs"
          disabled={readOnly}
          onClick={convertToRaw}
          styles={{ root: { alignSelf: 'flex-start', fontSize: T.fsXs, padding: '0 4px' } }}
        >
          Convert to raw clause
        </Button>
      )}

      {opProblem && (
        <span role="alert" style={{ fontSize: T.fsXs, color: T.warn, lineHeight: 1.3 }}>
          {opProblem}
        </span>
      )}
      {opMismatch && (
        <span role="note" style={{ fontSize: T.fsXs, color: T.warn, lineHeight: 1.3 }}>
          {node.op} doesn&apos;t apply to {node.valType}
        </span>
      )}
      <GroupWithStrip target={rowDrop.groupWith} rowKey={pathKey(path)} what="condition" />
    </div>
  );
}, sameRowProps);
