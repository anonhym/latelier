/**
 * Orders pastes against Runs. A paste takes the next number when it lands, and
 * a Run notes the latest one when it starts: a paste numbered above that landed
 * while the Run was in flight, so the Run's query never held it and its result
 * says nothing about it.
 */
let latest = 0;

/** Number the paste that just landed. */
export function nextPaste(): number {
  latest += 1;
  return latest;
}

/** The number of the latest paste, for a Run to note as it starts. */
export function latestPaste(): number {
  return latest;
}
