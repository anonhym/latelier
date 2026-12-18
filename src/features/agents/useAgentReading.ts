import React from 'react';
import { api } from '../../api/atelier';
import { logFailure } from '../../utils/rendererLog';
import { READING_WINDOW_MS } from './homeModel';

/**
 * True for `READING_WINDOW_MS` after each Agent call, from the live `call-event`
 * push alone. It reads no log: the status bar draws it in Databases mode, where
 * nothing else has asked for the Agent Read Log.
 */
export function useAgentReading(): boolean {
  const [reading, setReading] = React.useState(false);
  React.useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let off: (() => void) | undefined;
    try {
      off = api.agentAccess.onCall(() => {
        setReading(true);
        clearTimeout(timer);
        timer = setTimeout(() => setReading(false), READING_WINDOW_MS);
      });
    } catch (err) {
      logFailure('subscribing to Agent calls', err);
    }
    return () => {
      clearTimeout(timer);
      off?.();
    };
  }, []);
  return reading;
}
