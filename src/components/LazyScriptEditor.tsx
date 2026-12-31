import React from 'react';
import type { ScriptEditorProps } from './ScriptEditor';

// CodeMirror is the largest thing the renderer can do without at startup, so
// this is the only module that may load it, and it does so on first use.
// Import the editor from here; a static import of './ScriptEditor' anywhere
// pulls all of CodeMirror back into the startup chunk.
const Editor = React.lazy(() => import('./ScriptEditor').then((m) => ({ default: m.ScriptEditor })));

export function ScriptEditor(props: ScriptEditorProps) {
  return (
    // The boundary is here so that no caller's subtree is swapped for a
    // fallback. The placeholder takes the editor's box, so nothing around it
    // moves, and carries no test id: it is not the editor.
    <React.Suspense
      fallback={<div aria-busy="true" style={{ height: props.height ?? '100%', width: '100%', overflow: 'hidden' }} />}
    >
      <Editor {...props} />
    </React.Suspense>
  );
}
