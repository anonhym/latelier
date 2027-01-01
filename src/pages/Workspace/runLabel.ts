import { formatShortcut } from '../../commands/shortcutLabel';
import { isMacRenderer } from '../../utils/platform';

/** What every Run button says: the shortcut this computer has (#1180). */
export const RUN_LABEL = `Run (${formatShortcut('⌘↵', isMacRenderer())})`;
