/** Moves focus to the navigator's tree, when the sidebar draws one. */
export function focusNavigator(): void {
  document.querySelector<HTMLElement>('[role="tree"][aria-label="Databases and collections"]')?.focus();
}
