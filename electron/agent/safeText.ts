/**
 * Characters that must never reach one of main's own dialogs from a name:
 * every control, format (zero-width and bidi overrides), private-use,
 * unassigned and surrogate code point (`\p{C}`), plus the line and paragraph
 * separators. They let a name forge lines in the dialog or reorder what the
 * user reads around it.
 */
const UNSAFE = /[\p{C}\p{Zl}\p{Zp}]/u;
const UNSAFE_RUN = /[\p{C}\p{Zl}\p{Zp}]+/gu;

export function hasUnsafeChars(text: string): boolean {
  return UNSAFE.test(text);
}

/**
 * A name that came from outside main (the renderer, the database, a server's
 * role list), made safe to print in a dialog: each run of unsafe characters
 * becomes one space, and the result is trimmed.
 */
export function displayName(text: string, maxChars = 80): string {
  return text.replace(UNSAFE_RUN, ' ').trim().slice(0, maxChars);
}

/** The longest piece of an Agent's own text (a key, an operator) an error message may repeat back. */
export const MAX_ECHOED_CHARS = 64;

/** What stands in for text that cannot be shown safely. */
export const UNPRINTABLE = '(unprintable)';

/**
 * A key or an operator name the Agent sent, made fit to repeat in an error
 * message to that same Agent: cut to 64 characters, and replaced outright when
 * what is left holds a control, format or separator character. The cut comes
 * first, so an unsafe character beyond it never costs the name.
 */
export function echoKey(text: string): string {
  // By code point, so a character beyond the basic plane is never cut in two.
  let cut = '';
  let count = 0;
  for (const char of text) {
    if (count === MAX_ECHOED_CHARS) break;
    cut += char;
    count += 1;
  }
  return hasUnsafeChars(cut) ? UNPRINTABLE : cut;
}
