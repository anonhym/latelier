import React from 'react';
import { Switch } from '@mantine/core';
import { api, getErrorMessage } from '../../api/atelier';
import { notify } from '../../theme/notifications';
import { themeVars } from '../../theme/themeVars';
import { logFailure } from '../../utils/rendererLog';
import { AGENT_ACCESS_COPY } from '../agentAccess/agentAccessCopy';

/** The preference main reads when an Agent's request arrives while the window is in the background (X30 §8). */
export const NOTIFY_OUTSIDE_WINDOW_KEY = 'agents.notifyOutsideWindow';

/**
 * "Notify me when an Agent needs me and L'Atelier is in the background": off
 * until the user turns it on. Beside the Agent Access switch in Settings and
 * in Setup & capabilities. The dock badge needs no switch; this only gates the
 * OS notification.
 */
export function NotifyOutsideSwitch() {
  const [on, setOn] = React.useState(false);
  // A change made before the stored value arrives wins over it.
  const changed = React.useRef(false);
  React.useEffect(() => {
    let live = true;
    api.prefs
      .get<boolean>(NOTIFY_OUTSIDE_WINDOW_KEY)
      .then((v) => {
        if (live && !changed.current) setOn(v === true);
      })
      .catch((err: unknown) => logFailure('reading the notification preference', err));
    return () => {
      live = false;
    };
  }, []);
  const toggle = (next: boolean) => {
    changed.current = true;
    setOn(next);
    api.prefs.set(NOTIFY_OUTSIDE_WINDOW_KEY, next).catch((err: unknown) => {
      setOn(!next);
      notify.error(getErrorMessage(err, 'Could not save the notification preference.'));
    });
  };
  return (
    <Switch
      data-testid="agent-notify-outside"
      label={AGENT_ACCESS_COPY.notifyOutside}
      checked={on}
      onChange={(e) => toggle(e.currentTarget.checked)}
      styles={{ label: { fontSize: themeVars.fsSm } }}
    />
  );
}
