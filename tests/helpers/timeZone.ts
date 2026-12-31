import { act } from '@testing-library/react';
import { setTimeZone } from '../../src/state/timeZone';

/** Picks the zone dates are shown in, as the Settings control does, before or after a render. */
export async function showDatesIn(timeZone: string): Promise<void> {
  await act(() => setTimeZone(timeZone));
}

/** One moment whose day, hour or minute differs between the zones the specs use. */
export const MOMENT = '2026-11-18T03:01:24.000Z';
export const NEW_YORK = 'America/New_York';
export const KOLKATA = 'Asia/Kolkata';
/** `MOMENT` as the app writes it. */
export const MOMENT_IN = {
  UTC: '2026-11-18 03:01:24 UTC',
  [NEW_YORK]: '2026-11-17 22:01:24 EST',
  [KOLKATA]: '2026-11-18 08:31:24 GMT+5:30',
} as const;
