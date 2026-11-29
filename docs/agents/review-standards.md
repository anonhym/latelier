# Review standards

Rules a reviewer applies to a diff, on top of CLAUDE.md. Each one is a judgement
call no lint rule can make; a rule that becomes mechanical moves into
`eslint.config.js` and leaves this file.

## State derived from a stream

Code that keeps state from a stream of events (Read Log rows, IPC pushes,
tool-call outcomes) holds a **count per entity**, never an inference from the
last event.

- Events overlap. Two calls on one pair can both be paused; a refusal of a
  third call can land between a pause and its retry. "The last row was X, so
  the state is Y" is wrong as soon as two flows interleave.
- An event that concludes an earlier one says so explicitly (a flag or an id
  carried from the first), and is matched to it. Concluding "whatever is
  pending" by position is the same inference.

Look for: a boolean or enum updated from the newest event alone, a decrement
with no check that the event it undoes is the one being concluded, a status
recomputed from `rows.at(-1)`.

## Reading a log or a paged list

A read of a log, a table or a paged API pages **to the boundary it needs**, not
one page.

- A hydration that fills in rows a UI already shows reads back until it reaches
  the oldest of those rows, or the log ends.
- A filtered listing (`limit` applied after a `WHERE` or a JS filter) keeps
  reading pages until `limit` rows survive the filter, or a short page comes
  back.

Look for: a single `list({ limit })` followed by a `filter`, a "load the head"
that assumes everything it needs is in the first page, a test whose fixture is
shorter than one page.
