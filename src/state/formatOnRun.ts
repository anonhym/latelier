import { api } from '../api/atelier';
import { logFailure } from '../utils/rendererLog';

/** Format stages on run (A03 §3.1). Off until the user turns it on: it rewrites typed text. */
export const FORMAT_ON_RUN_PREF_KEY = 'ui.aggregation.formatOnRun';

// Module-level so a Run reads it without waiting on IPC, and a change in
// Settings reaches every open tab.
let enabled = false;

export function applyFormatOnRun(next: boolean): void {
  enabled = next;
}

export function formatOnRun(): boolean {
  return enabled;
}

export function loadFormatOnRun(): void {
  api.prefs
    .get<boolean>(FORMAT_ON_RUN_PREF_KEY)
    .then((stored) => applyFormatOnRun(stored === true))
    .catch((err: unknown) => logFailure('reading the format on run setting', err));
}
