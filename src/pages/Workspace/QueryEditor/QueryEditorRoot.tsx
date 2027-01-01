import React from 'react';
import { themeVars } from '../../../theme/themeVars';
import type { SuggestionContext } from '../../../features/fieldSuggestions/types';
import { FeatureHint } from '../../../hints/FeatureHint';
import { useFeatureHint } from '../../../hints/useFeatureHint';
import { useElementWidth } from '../../../hooks/useElementWidth';
import { useCollectionWorkspace } from '../context';
import { QueryEditorContext } from './context';
import { useQueryEditorController } from './useQueryEditorController';

/** Owns what the slots share and draws the bar's box around them. */
export function QueryEditorRoot({
  suggestionContext,
  runShortcutRef,
  children,
}: {
  suggestionContext: SuggestionContext | null;
  /** See `QueryBar`'s prop of the same name. */
  runShortcutRef?: React.Ref<() => void>;
  children: React.ReactNode;
}) {
  const T = themeVars;
  const { state } = useCollectionWorkspace();
  const { builder } = state;
  // The row's collapse steps (W05 §10.3) follow the width and nothing else.
  const [rootRef, rootWidth] = useElementWidth<HTMLDivElement>();
  const controller = useQueryEditorController(suggestionContext, runShortcutRef, rootRef, rootWidth);
  const findOptionsHint = useFeatureHint('find.options', !!builder.collation?.trim() || !!builder.hint?.trim());

  return (
    <QueryEditorContext.Provider value={controller}>
      <div
        ref={rootRef}
        style={{
          borderBottom: `1px solid ${T.border}`,
          background: T.surface,
          flexShrink: 0,
        }}
      >
        {children}
        <FeatureHint
          id="find.options"
          visible={findOptionsHint.visible}
          onDismiss={findOptionsHint.dismiss}
        />
      </div>
    </QueryEditorContext.Provider>
  );
}
