import React from 'react';
import { Tooltip, VisuallyHidden } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import {
  compileFindOptions,
  findOptionProblems,
  limitWarning,
  READ_PREFERENCE_MODES,
  type FindOptionKey,
} from '../builder';
import type { OptionKey } from '../optionPills';
import { useCollectionWorkspace } from '../context';
import type { BuilderState } from '@shared/types';
import { useQueryEditor } from './context';
import { EDITOR_IDS } from './constants';
import { inputStyle } from './optionStyles';
import { SortEditor } from './SortEditor';

// W15 §4.4 — one copy, shown beside the read-only input and read to a
// screen reader. Two copies of a sentence like this drift the first time
// someone edits one.
const SKIP_EXPLANATION = 'Where the results start. The page selector below the results moves on from it';

/**
 * The option editors. One copy each, drawn in a pill's popover or in a grid
 * cell: the same input, the same Shell Syntax handling, the same validation
 * (W05 §9.2). Each is named by the visible label its host renders, under the
 * same id (W15 §5).
 */
export function OptionEditor({ optionKey, inPill }: { optionKey: Exclude<OptionKey, 'project'>; inPill: boolean }) {
  const T = themeVars;
  const { state, actions } = useCollectionWorkspace();
  const { capMs, limitHelp, pillOf, noticeId, handleOptionBlur } = useQueryEditor();
  const onPatch = actions.patch;
  const { builder } = state;
  const limitError = React.useMemo(() => limitWarning(builder.limit), [builder.limit]);

  const handleLimitChange = (v: string) => {
    onPatch({ builder: { ...builder, limit: v } });
  };
  // A new skip starts the results over: the pager goes back to its first page, as any edit of the query does (W07 §3).
  const handleSkipChange = (v: string) => {
    onPatch({ builder: { ...builder, skip: v }, page: 0 });
  };
  const handleOptionChange = (key: FindOptionKey, v: string) => {
    onPatch({ builder: { ...builder, [key]: v } as BuilderState });
  };

  // Where the page on screen starts: the Skip option, then the pager's pages. A skip the text
  // cannot be read as stays as typed, so the notice names what the field holds.
  const compiledSkip = compileFindOptions(builder).skip;
  const skipStart = compiledSkip + state.page * state.pageSize;
  const skipText = findOptionProblems(builder).skip ? (builder.skip ?? '') : skipStart > 0 ? String(skipStart) : '';

  const helpStyle: React.CSSProperties = { marginTop: 4, fontSize: T.fsXs, color: T.textMuted };

  const skipEditor = (inPill: boolean) => {
    const invalid = pillOf('skip').status === 'invalid';
    const input = (
      <input
        type="number"
        min={0}
        step={1}
        value={skipText}
        onChange={(e) => handleSkipChange(e.target.value)}
        onBlur={handleOptionBlur}
        placeholder="0"
        data-testid="query-bar-skip"
        aria-labelledby="query-bar-skip-label"
        aria-invalid={invalid}
        aria-describedby={[noticeId('skip'), 'query-bar-skip-help'].filter(Boolean).join(' ')}
        style={inputStyle(inPill, invalid)}
      />
    );
    return inPill ? (
      <>
        {input}
        <div id="query-bar-skip-help" style={helpStyle}>{SKIP_EXPLANATION}</div>
      </>
    ) : (
      <>
        <Tooltip label={SKIP_EXPLANATION} withArrow events={{ hover: true, focus: true, touch: false }}>
          {input}
        </Tooltip>
        <VisuallyHidden id="query-bar-skip-help">{SKIP_EXPLANATION}</VisuallyHidden>
      </>
    );
  };
  const limitEditor = (inPill: boolean) => {
    const input = (
      <input
        type="number"
        min={1}
        value={builder.limit}
        onChange={(e) => handleLimitChange(e.target.value)}
        onBlur={handleOptionBlur}
        placeholder="—"
        data-testid="query-bar-limit"
        aria-labelledby="query-bar-limit-label"
        aria-invalid={limitError !== null}
        aria-describedby={[noticeId('limit'), 'query-bar-limit-help'].filter(Boolean).join(' ')}
        style={inputStyle(inPill, limitError !== null)}
      />
    );
    return inPill ? (
      <>
        {input}
        <div id="query-bar-limit-help" style={helpStyle}>{limitHelp}</div>
      </>
    ) : (
      <>
        <Tooltip label={limitHelp} withArrow events={{ hover: true, focus: true, touch: false }}>
          {input}
        </Tooltip>
        <VisuallyHidden id="query-bar-limit-help">{limitHelp}</VisuallyHidden>
      </>
    );
  };
  const textOptionEditor = (
    key: 'collation' | 'hint' | 'maxTimeMS',
    placeholder: string,
    inPill: boolean,
  ) => {
    const invalid = pillOf(key).status === 'invalid';
    return (
      <input
        type={key === 'maxTimeMS' ? 'number' : 'text'}
        min={key === 'maxTimeMS' ? 1 : undefined}
        value={builder[key] ?? ''}
        onChange={(e) => handleOptionChange(key, e.target.value)}
        onBlur={handleOptionBlur}
        placeholder={placeholder}
        spellCheck={false}
        data-testid={`query-bar-${EDITOR_IDS[key]}`}
        aria-labelledby={`query-bar-${EDITOR_IDS[key]}-label`}
        aria-invalid={invalid}
        aria-describedby={noticeId(key)}
        style={inputStyle(inPill, invalid)}
      />
    );
  };
  const readPrefEditor = (inPill: boolean) => {
    const invalid = pillOf('readPreference').status === 'invalid';
    return (
      <select
        value={builder.readPreference ?? ''}
        onChange={(e) => handleOptionChange('readPreference', e.target.value)}
        onBlur={handleOptionBlur}
        data-testid="query-bar-readpref"
        aria-labelledby="query-bar-readpref-label"
        aria-invalid={invalid}
        aria-describedby={noticeId('readPreference')}
        // Opaque, like the app's other native selects: Chromium paints the
        // option list from the select's own background.
        style={{ ...inputStyle(inPill, invalid), background: T.surface, cursor: 'pointer' }}
      >
        <option value="">connection default</option>
        {READ_PREFERENCE_MODES.map((mode) => (
          <option key={mode} value={mode}>
            {mode}
          </option>
        ))}
        {/* A restored value the list does not have stays visible, so the
            problem it raises names what is selected. */}
        {invalid && <option value={builder.readPreference}>{builder.readPreference}</option>}
      </select>
    );
  };
  switch (optionKey) {
    case 'sort':
      return <SortEditor inPill={inPill} />;
    case 'limit':
      return limitEditor(inPill);
    case 'skip':
      return skipEditor(inPill);
    case 'collation':
      return textOptionEditor('collation', '{"locale":"en","strength":2}', inPill);
    case 'hint':
      return textOptionEditor('hint', '_id_ or {"a":1}', inPill);
    case 'maxTimeMS':
      return textOptionEditor('maxTimeMS', `max ${capMs}`, inPill);
    case 'readPreference':
      return readPrefEditor(inPill);
  }
}
