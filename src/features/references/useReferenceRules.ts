import React from 'react';
import type { EffectiveReferenceRule, ReferenceRule } from '@shared/types';
import { getRulesSnapshot, refreshRules, subscribeRules, type CollectionRules } from './referenceRulesStore';

export interface UseReferenceRulesResult {
  /** What the Connection uses: its own rules plus its Family's shared ones it does not override. */
  rules: EffectiveReferenceRule[];
  byField: Map<string, ReferenceRule>;
  /** The first read for this Collection has settled; until then an empty `rules` says nothing. */
  loaded: boolean;
  loading: boolean;
  error: string | null;
  reload: () => Promise<void>;
}

const NO_COLLECTION: CollectionRules = { rules: [], loaded: false, loading: false, error: null };

/**
 * The enabled reference rules for a specific source collection, shared with
 * every other reader of it. Returns both the rule list and an index keyed by
 * `sourceField` so renderers can look up rules in O(1) while walking document
 * fields.
 */
export function useReferenceRules(
  connectionId: string | null,
  dbName: string | null,
  collection: string | null,
): UseReferenceRulesResult {
  const target = React.useMemo(
    () => (connectionId && dbName && collection ? { connectionId, dbName, collection } : null),
    [connectionId, dbName, collection],
  );
  const subscribe = React.useCallback(
    (listener: () => void) => (target ? subscribeRules(target, listener) : () => undefined),
    [target],
  );
  const { rules, loaded, loading, error } = React.useSyncExternalStore(subscribe, () =>
    target ? getRulesSnapshot(target) : NO_COLLECTION,
  );
  const reload = React.useCallback(async () => {
    if (target) await refreshRules(target);
  }, [target]);

  const byField = React.useMemo(() => {
    const map = new Map<string, ReferenceRule>();
    for (const r of rules) map.set(r.sourceField, r);
    return map;
  }, [rules]);

  return { rules, byField, loaded, loading, error, reload };
}
