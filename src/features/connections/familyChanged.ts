// A Family change (joining, leaving, deleting, applying an export) happens in a
// dialog with no common parent to the mounted readers, so it announces itself
// here and every reader re-asks for what its Connection now uses.
const changed = new EventTarget();

export function notifyReferenceRulesChanged(): void {
  changed.dispatchEvent(new Event('changed'));
}

/** Runs `listener` on every Family change. Returns the unsubscribe. */
export function onFamilyChanged(listener: () => void): () => void {
  changed.addEventListener('changed', listener);
  return () => changed.removeEventListener('changed', listener);
}
