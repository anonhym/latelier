/** Up to this many characters, only a single edit is read as a typo. */
const SHORT_NAME = 5;

/** Levenshtein distance between two short names. */
export function editDistance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const substitution = previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1);
      current.push(Math.min(previous[j]! + 1, current[j - 1]! + 1, substitution));
    }
    previous = current;
  }
  return previous[b.length]!;
}

/**
 * The candidate a mistyped `name` most likely meant, or null. Within two edits
 * for a long name and one for a short one: two edits away from `$foo` there is
 * always some three-letter operator, and a wrong guess is worse than none.
 */
export function nearestName(name: string, candidates: Iterable<string>): string | null {
  let best: string | null = null;
  let bestDistance = name.length > SHORT_NAME ? 3 : 2;
  for (const candidate of candidates) {
    // Also what keeps a very long name from being compared letter by letter.
    if (Math.abs(candidate.length - name.length) >= bestDistance) continue;
    const distance = editDistance(name, candidate);
    if (distance < bestDistance) {
      best = candidate;
      bestDistance = distance;
    }
  }
  return best;
}
