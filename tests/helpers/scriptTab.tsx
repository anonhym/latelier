import type { ComponentProps } from 'react';
import { ScriptTab as BareScriptTab } from '../../src/pages/Workspace/ScriptTab';

const noActions = { open: () => {}, renamed: () => {}, deleted: () => {} };

/** `ScriptTab` for specs that are not about its Saved scripts list. */
export function ScriptTab(props: Omit<ComponentProps<typeof BareScriptTab>, 'savedScripts'>) {
  return <BareScriptTab savedScripts={noActions} {...props} />;
}
