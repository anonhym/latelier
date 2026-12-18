import React from 'react';
import { logFailure } from '../../utils/rendererLog';

/** A list read once and kept current; `loaded` is false until the first read has landed. */
export interface ListSnapshot<T> {
  list: readonly T[];
  loaded: boolean;
}

export interface ListStore<T> {
  /** The list as a hook: every surface reads this one copy, so none can disagree. */
  use: () => ListSnapshot<T>;
  /** Lists again; calls that land while a read runs coalesce into one more read. */
  refresh: () => Promise<void>;
  /** Keeps the store current for the caller's life: one read now, one more per change event. */
  useSync: () => void;
  /** Forgets everything; for tests. */
  reset: () => void;
}

/**
 * One shared list for the Agents surfaces (the Note Proposals, the Unreviewed
 * Notes): read in main, listed again on each change event the main process
 * pushes. A failed read is logged and keeps the last good list; a change
 * that arrived during it is still read.
 */
export function createListStore<T>(options: {
  label: string;
  read: () => Promise<T[]>;
  onChanged: (cb: () => void) => () => void;
}): ListStore<T> {
  const empty: ListSnapshot<T> = { list: [], loaded: false };
  let snapshot = empty;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const l of listeners) l();
  };
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  };

  let reading: Promise<void> | null = null;
  let again = false;
  const refresh = (): Promise<void> => {
    if (reading) {
      again = true;
      return reading;
    }
    reading = (async () => {
      try {
        do {
          again = false;
          try {
            snapshot = { list: await options.read(), loaded: true };
            emit();
          } catch (err) {
            // The last good list stays; a change that came in while this read ran still gets its own read.
            logFailure(`listing ${options.label}`, err);
          }
        } while (again);
      } finally {
        reading = null;
      }
    })();
    return reading;
  };

  return {
    use: () => React.useSyncExternalStore(subscribe, () => snapshot),
    refresh,
    useSync: () => {
      React.useEffect(() => {
        void refresh();
        try {
          return options.onChanged(() => void refresh());
        } catch (err) {
          logFailure(`subscribing to ${options.label}`, err);
          return undefined;
        }
      }, []);
    },
    reset: () => {
      snapshot = empty;
      emit();
    },
  };
}
