import { createContext, use } from 'react';
import type { useQueryEditorController } from './useQueryEditorController';

export type QueryEditorController = ReturnType<typeof useQueryEditorController>;

/**
 * What the slots share beyond the workspace context. The value changes on every
 * render of `QueryEditorRoot`, which is every edit of the tab, so read it only
 * from the bar's own slots, never from anything drawn per result row (#310).
 */
export const QueryEditorContext = createContext<QueryEditorController | null>(null);

export function useQueryEditor(): QueryEditorController {
  const value = use(QueryEditorContext);
  if (!value) throw new Error('useQueryEditor must be called inside <QueryEditorRoot>');
  return value;
}
