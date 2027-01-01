import React from 'react';
import { Button, Tooltip } from '@mantine/core';
import { themeVars } from '../../../theme/themeVars';
import { I } from '../../../icons';
import { useTextareaAutocomplete } from '../../../features/fieldSuggestions/useTextareaAutocomplete';
import { formatShortcut } from '../../../commands/shortcutLabel';
import { isMacRenderer } from '../../../utils/platform';
import { useCollectionWorkspace } from '../context';
import { useCrossPaste } from '../crossPaste';
import { FILTER_FLOOR, FILTER_MIN } from '../toolbarLayout';
import { QueryExpandModal } from '../QueryExpandModal';
import { useQueryEditor } from './context';
import { barGroupStyle } from './barStyles';

/** The Filter: its label, the box with the error underline, and Expand. */
export function FilterField() {
  const T = themeVars;
  const { state, actions } = useCollectionWorkspace();
  const { suggestionContext, problem, filterField, raise, shown, noticeId, layout } = useQueryEditor();
  const onPatch = actions.patch;
  const onFilterPaste = useCrossPaste('filter');
  const { queryRaw, builder } = state;

  const [expandOpen, setExpandOpen] = React.useState(false);

  const textareaRef = React.useRef<HTMLTextAreaElement>(null);
  const autocomplete = useTextareaAutocomplete({
    textareaRef,
    suggestionContext,
    stageOp: '$match',
    onReplace: (next) => onPatch({ queryRaw: next }),
  });

  const mirrorRef = React.useRef<HTMLDivElement>(null);
  const errorRange = shown?.notice.clause === 'filter' ? (shown.notice.range ?? null) : null;

  const handleBlur = () => {
    autocomplete.onBlur();
    raise({ queryRaw: filterField.commitNow().text, builder }, false);
  };
  const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
    onPatch({ queryRaw: e.target.value });
    autocomplete.probe();
  };

  // Once every control has collapsed, the filter holds its floor until the row wraps.
  const fieldMin = layout.runCompact ? FILTER_FLOOR : FILTER_MIN;
  const groupStyle = barGroupStyle(layout);

  return (
    <>
      <div
        data-testid="query-bar-filter-group"
        style={{
          ...groupStyle,
          alignItems: 'flex-start',
          columnGap: T.gapSm,
          flex: layout.wrap ? '1 1 100%' : '1 1 0',
          // On one line the group holds the box's minimum, so the options
          // group, not the filter, gives way when set options run long.
          minWidth: layout.wrap ? 0 : 'min-content',
          boxSizing: 'border-box',
        }}
      >
        <label
          id="query-bar-filter-label"
          htmlFor="query-bar-filter"
          style={{ ...groupStyle, fontSize: T.fsXs, fontWeight: 600, color: T.textMuted, flexShrink: 0 }}
        >
          Filter
        </label>
        {/* The field is a box, so its edge shows empty or full. */}
        <div
          data-testid="query-bar-filter-box"
          style={{
            flex: '1 1 0',
            minWidth: layout.wrap ? 0 : fieldMin,
            margin: '8px 0',
            minHeight: 28,
            display: 'flex',
            alignItems: 'flex-start',
            boxSizing: 'border-box',
            border: `1px solid ${T.borderMed}`,
            borderRadius: 6,
            background: T.bg,
          }}
        >
        <div style={{ position: 'relative', flex: 1, minWidth: 0, display: 'flex' }}>
        <textarea
          id="query-bar-filter"
          ref={textareaRef}
          value={queryRaw}
          onChange={handleChange}
          onKeyUp={autocomplete.probe}
          onClick={autocomplete.probe}
          onFocus={autocomplete.probe}
          onBlur={handleBlur}
          onPaste={onFilterPaste}
          onScroll={(e) => {
            if (mirrorRef.current) mirrorRef.current.scrollTop = e.currentTarget.scrollTop;
          }}
          spellCheck={false}
          data-testid="query-bar-input"
          aria-invalid={shown?.notice.clause === 'filter'}
          aria-describedby={noticeId('filter')}
          placeholder={`{ field: value } — press ${formatShortcut('⌘↵', isMacRenderer())} to run`}
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: '"JetBrains Mono", monospace',
            fontSize: T.fsSm,
            padding: '3px 8px',
            border: 'none',
            borderBottom: `1px solid ${problem?.clause === 'filter' && queryRaw !== '{}' ? T.warn : 'transparent'}`,
            background: 'transparent',
            color: T.text,
            resize: 'vertical',
            minHeight: 26,
            maxHeight: 240,
            boxSizing: 'border-box',
            outline: 'none',
            lineHeight: 1.5,
          }}
          rows={1}
        />
        {errorRange ? (
          // Same box and type as the textarea with transparent text, so the
          // marked span sits exactly under the offending characters.
          // ponytail: a visible textarea scrollbar narrows its text, which can wrap the mirror differently.
          <div
            ref={mirrorRef}
            aria-hidden="true"
            data-testid="query-bar-error-range"
            style={{
              position: 'absolute',
              inset: 0,
              pointerEvents: 'none',
              overflow: 'hidden',
              whiteSpace: 'pre-wrap',
              overflowWrap: 'break-word',
              fontFamily: '"JetBrains Mono", monospace',
              fontSize: T.fsSm,
              padding: '3px 8px',
              borderBottom: '1px solid transparent',
              boxSizing: 'border-box',
              lineHeight: 1.5,
              color: 'transparent',
            }}
          >
            {queryRaw.slice(0, errorRange.start)}
            <mark
              style={{
                background: 'transparent',
                color: 'transparent',
                textDecoration: `underline wavy ${T.redText}`,
                textUnderlineOffset: 3,
              }}
            >
              {queryRaw.slice(errorRange.start, errorRange.end)}
            </mark>
            {queryRaw.slice(errorRange.end)}
          </div>
        ) : null}
        </div>
        <Tooltip label="Expand" withArrow>
          <Button
            variant="subtle"
            size="compact-xs"
            px={4}
            onClick={() => setExpandOpen(true)}
            aria-label="Expand query filter"
            data-testid="query-bar-expand-btn"
            h={22}
            style={{ flexShrink: 0, marginTop: 1 }}
          >
            {I.expand}
          </Button>
        </Tooltip>
        {autocomplete.popover}
        </div>
      </div>

      {expandOpen && (
        <QueryExpandModal
          queryRaw={queryRaw}
          onApply={(next) => onPatch({ queryRaw: next })}
          onClose={() => setExpandOpen(false)}
        />
      )}
    </>
  );
}
