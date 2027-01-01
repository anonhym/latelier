import { Button } from '@mantine/core';
import { useSettings } from '../pages/SettingsContext';
import { useVerboseLogging } from '../state/verboseLogging';

/** The sign that the log is recording contents, on every screen until it is turned off. */
export function VerboseLoggingBadge() {
  const on = useVerboseLogging();
  const settings = useSettings();
  if (!on) return null;
  return (
    <Button
      size="compact-xs"
      color="red"
      variant="filled"
      radius="xl"
      aria-label="Verbose logging on. Open its setting"
      onClick={() => settings.open('maintenance')}
      // Below dialogs and toasts, so it never covers one of their buttons.
      style={{ position: 'fixed', right: 12, bottom: 8, zIndex: 150 }}
    >
      Verbose logging on
    </Button>
  );
}
