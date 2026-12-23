/** Read a source whose caret is written as `|`. One marker exactly, so a `||` in the source cannot pass for it. */
export function atCaret(marked: string): { source: string; pos: number } {
  const [before, after, ...more] = marked.split('|');
  if (after === undefined || more.length > 0) throw new Error(`expected one "|" in: ${marked}`);
  return { source: before! + after, pos: before!.length };
}
