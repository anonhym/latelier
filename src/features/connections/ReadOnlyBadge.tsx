import { themeVars as T } from '../../theme/themeVars';

/** The `RO` mark of a Read-Only Connection, on its navigator root and its Switcher rows. */
export function ReadOnlyBadge() {
  return (
    <span
      title="Read-only connection"
      style={{
        flexShrink: 0,
        fontSize: T.fsXs,
        fontWeight: 600,
        letterSpacing: 0.5,
        padding: '0 4px',
        borderRadius: T.rx,
        border: `1px solid ${T.warnBorder}`,
        background: T.warnSoft,
        color: T.warnText,
      }}
    >
      RO
    </span>
  );
}
