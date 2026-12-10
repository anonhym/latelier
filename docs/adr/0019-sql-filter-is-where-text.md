# The SQL filter is WHERE text, and Query Builder values are literals in it

## Status

accepted

## Context

On a MongoDB Collection the Filter Bar's text is the truth, and the Query Builder is an editable view of it ([W13](../../specs/W13-filter-tree-editor.md)). Whatever the view cannot model becomes a Raw Clause, so the two can never disagree. A SQL Table needs the same promise ([#880](https://github.com/anonhym/latelier/issues/880)). [ADR 0018](0018-sql-values-as-server-text.md) also said a Query Builder value is bound as a parameter of the column's type. Those two rules conflict: a bound parameter is not text, so a filter whose values are parameters cannot be the text it runs.

The SQL parser is libpg_query compiled to WASM, and it runs in the main process ([#874](https://github.com/anonhym/latelier/issues/874)). The renderer cannot parse SQL itself.

## Decision

- **The Filter Bar's text is the truth on a SQL Table too.** It holds one SQL boolean expression, the body of a WHERE clause without the keyword, and that text is what runs. The Query Builder is a view of it: its rows are parsed from the text and printed back into it.
- **A Query Builder value is a quoted literal in that text, not a bound parameter.** The renderer prints the value's Server Text in single quotes, with `'` doubled. It adds no cast where PostgreSQL can infer the type from the column, so the literal stays untyped and the server parses it with the column type's own input function. That is the check ADR 0018 asked for. An explicit `::type` is printed only where inference fails, such as `= ANY(col)` or a value inside a function call. Numbers and booleans print bare.
- **`standard_conforming_strings=on` joins the fixed startup options.** A role or database can turn it off, and then a backslash inside `'…'` becomes an escape, which would let a printed value break out of its quotes.
- **The renderer prints; the main process parses.** Printing needs only identifier and literal quoting, so a pure printer in the renderer updates the text on every row edit with no IPC. The main process parses text into rows when the Filter Bar loses focus, when the Query Builder opens, and before a Run. Text that is not exactly one boolean expression never runs. That covers a syntax error, a second statement, or a trailing `ORDER BY`. The main process refuses the Run with the parser's message and position.
- **The main process builds the statement it runs from what it parsed, never by pasting text together.** It parses the Filter Bar's text as exactly one boolean expression, and the sort box's text as exactly one sort list and nothing else. It then builds the SELECT from those parse trees, with its own column list, LIMIT and OFFSET. Checking each fragment alone is not enough: `true --` is one valid expression, but pasted in front of the app's `ORDER BY … LIMIT` it would comment them out and read the whole table. So would a trailing `/*`. What runs is exactly what was parsed, and nothing typed in either box can reach a part the app adds.
- **Only a Query Builder edit rewrites the text.** SQL has no canonical form to repair to, so text the user typed stays as typed. A Query Builder edit reprints the whole filter, apart from Raw Clauses, which keep the user's original text.
- **The SQL filter tree is its own type**, as ADR 0016 requires. It has the same container shape as W13's (row, Raw Clause, group), but none of its content is shared with MongoDB.

## Considered Options

- **The tree as the truth, with the text as a generated preview.** Rejected: the two Engines would then need different mental models, and a hand-typed condition the tree cannot hold would need a home outside it.
- **Lift every literal into a `$n` parameter at Run.** Rejected: some literals must stay constants. `numeric(10,2)` and `date_trunc('day', …)` are two examples, so the lift would have to know which ones to leave alone. It would buy nothing that a correctly quoted literal, parsed by the column type's input function, does not.
- **Parse in the renderer as well.** Rejected: that would mean a second SQL grammar, which could disagree with the one the main process enforces.

## Consequences

- A saved SQL query stores the filter as text, like a saved find ([#885](https://github.com/anonhym/latelier/issues/885)).
- The security boundary for any text a user types is the main process's parse-and-build step, not the renderer. The printer's quoting still matters, because a badly quoted value would change the filter's meaning, so property tests have to show that printed text parses back to the same rows for any value.
- The statement the server receives is reprinted from the parse trees, so it carries none of the user's comments or layout. The Filter Bar still shows the text as typed.
- The stage pipeline ([#881](https://github.com/anonhym/latelier/issues/881)) joins many user fragments into one statement, and follows the same rule: every stage is parsed on its own, and the chain is built from the trees.
- A Query Builder edit loses comments and layout between terms. W13 accepted the same trade-off.
- MySQL spells literals, quoting and the escape setting differently. That belongs to the MySQL Dialect work.
- Row edits and new rows are unaffected: they stay bound parameters, as ADR 0018 says.
