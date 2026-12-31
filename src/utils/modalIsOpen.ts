/** Whether a modal is open: one opened from inside a popover (a delete confirmation) is not a click outside it. */
export function modalIsOpen(): boolean {
  return document.querySelector('[aria-modal="true"]') !== null;
}
