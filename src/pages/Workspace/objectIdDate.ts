const OBJECT_ID_HEX = /^[0-9a-fA-F]{24}$/;

/**
 * The moment an ObjectId was made: its first four bytes are seconds since the
 * epoch. Null when the text is not exactly 24 hex digits.
 */
export function objectIdTimestamp(hex: string): Date | null {
  if (!OBJECT_ID_HEX.test(hex)) return null;
  return new Date(Number.parseInt(hex.slice(0, 8), 16) * 1000);
}
