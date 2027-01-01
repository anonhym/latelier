import React from 'react';
import type { FirstStepId, FirstStepsState } from '@shared/types';
import { api } from '../../api/atelier';
import { useHints } from '../../hints/HintsContext';
import { logFailure } from '../../utils/rendererLog';
import { FirstStepsContext, type FirstStepsValue } from './FirstStepsContext';
import { allDone, completeStep, COVERED_HINTS, FIRST_STEPS, FIRST_STEPS_PREF_KEY, initialFirstSteps, RESTARTED } from './steps';

function save(state: FirstStepsState): void {
  // What is on screen stays the truth for this session.
  void api.prefs
    .set(FIRST_STEPS_PREF_KEY, state)
    .catch((err) => logFailure('saving the First steps list', err));
}

async function load(): Promise<FirstStepsState> {
  const stored = await api.prefs.get<FirstStepsState>(FIRST_STEPS_PREF_KEY);
  if (stored) return stored;
  // Decided once, on the first run that has the feature: a Connection saved
  // later must not turn a new user into an existing one, nor the reverse.
  const first = initialFirstSteps((await api.conn.list()).length);
  save(first);
  return first;
}

/** Owns the First steps list (X06 §9). Sits inside `HintsProvider`, whose hints it holds back. */
export function FirstStepsProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<FirstStepsState | null>(null);
  const [finished, setFinished] = React.useState(false);
  // Two steps can complete in one tick, before either render: each builds on this.
  const stateRef = React.useRef<FirstStepsState | null>(null);
  // Steps done before the preference was read; applied once it is.
  const early = React.useRef<FirstStepId[]>([]);
  const { holdBack, dismiss } = useHints();

  const put = React.useCallback((next: FirstStepsState) => {
    stateRef.current = next;
    setState(next);
  }, []);

  const complete = React.useCallback(
    (id: FirstStepId) => {
      const cur = stateRef.current;
      if (!cur) {
        early.current.push(id);
        return;
      }
      const next = completeStep(cur, id);
      if (next === cur) return;
      put(next);
      save(next);
      const hint = FIRST_STEPS.find((s) => s.id === id)?.hint;
      if (hint) dismiss(hint);
      if (allDone(next)) setFinished(true);
    },
    [put, dismiss],
  );

  const completeRef = React.useRef(complete);
  React.useEffect(() => {
    completeRef.current = complete;
  }, [complete]);

  React.useEffect(() => {
    let cancelled = false;
    load()
      .then((loaded) => {
        // "Show first steps" can beat a slow read; what the user asked for stands.
        if (cancelled || stateRef.current) return;
        put(loaded);
        for (const id of early.current.splice(0)) completeRef.current(id);
      })
      // Unknown is not "new": with nothing read, no list is drawn and the hints stay free.
      .catch((err) => logFailure('reading the First steps list', err));
    return () => {
      cancelled = true;
    };
  }, [put]);

  const visible = state !== null && !state.hidden;
  React.useEffect(() => {
    holdBack(visible ? COVERED_HINTS : []);
  }, [visible, holdBack]);

  const value = React.useMemo<FirstStepsValue>(
    () => ({
      list: state && (visible || finished) ? state : null,
      finished,
      complete,
      toggleCollapsed: () => {
        const cur = stateRef.current;
        if (!cur) return;
        const next = { ...cur, collapsed: !cur.collapsed };
        put(next);
        save(next);
      },
      hide: () => {
        setFinished(false);
        const cur = stateRef.current;
        if (!cur || cur.hidden) return;
        const next = { ...cur, hidden: true };
        put(next);
        save(next);
      },
      restart: () => {
        early.current = [];
        setFinished(false);
        put(RESTARTED);
        save(RESTARTED);
      },
    }),
    [state, visible, finished, complete, put],
  );

  return <FirstStepsContext.Provider value={value}>{children}</FirstStepsContext.Provider>;
}
