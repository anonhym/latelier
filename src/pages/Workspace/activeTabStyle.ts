import { themeVars } from '../../theme/themeVars';

/**
 * The one "this tab is selected" cue, shared by the workspace tab strip, the
 * Agents tab and the collection view strip: an accent underline drawn inside
 * the tab. Nothing else on a tab may draw a bottom line, so it never competes
 * with another cue.
 */
export const ACTIVE_TAB_SHADOW = `inset 0 -2px 0 ${themeVars.accent}`;

/** The drag-over cue: a bar at a tab's left edge, so it cannot be read as the active underline. */
export const DROP_BAR_SHADOW = `inset 2px 0 0 ${themeVars.accentBorder}`;

/**
 * A Connection's colour as the strip and the navigator draw it. In the dark theme the strip
 * lightens it (`--atelier-conn-lift`, index.css) so a deep colour still reads
 * on the dark surface; in the light theme the lift is 0% and this is the colour.
 */
export function liftedColor(color: string): string {
  return `color-mix(in srgb, ${color}, white var(--atelier-conn-lift))`;
}
