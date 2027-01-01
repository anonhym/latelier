import React from 'react';

/**
 * Whether the panel is wide enough (560px) for a condition's value box to sit
 * on the row's first line. Measured once for the whole tree, on the Inspector
 * (the panel, which resizes between 320 and 640; the window says nothing),
 * or on the root group when the builder renders outside an Inspector.
 */
export const WideContext = React.createContext(false);

/**
 * One step back in the drawer's tree history. A row's "Undo" notice calls it
 * rather than keeping a copy of the old row, so it is the same step the
 * toolbar's undo takes.
 */
export const FilterUndoContext = React.createContext<() => void>(() => {
  throw new Error('FilterUndoContext: a condition row rendered outside the filter drawer');
});
