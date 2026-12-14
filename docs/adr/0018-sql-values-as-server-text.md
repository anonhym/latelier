# SQL values travel as Server Text

## Status

accepted

## Context

MongoDB values cross IPC as Canonical EJSON: typed sentinels that `bson` writes in the main process and the renderer parses once at the edge. The SQL Engines need their own answer. Their drivers' default JavaScript values lose data. The PostgreSQL driver research ([#873](https://github.com/anonhym/latelier/issues/873)) found that `pg` returns int8 and numeric as strings and corrupts jsonb numbers above 2^53. It also drops microseconds, turns `infinity` into `Infinity` (which serialises to `null`), and reads `timestamp` and `date` in the end user's local zone. Overriding the parser one type ID at a time leaks too: overriding int8 left int8[] on the default, and every array type has its own ID.

## Decision

- **A SQL value travels as its Server Text:** the exact text the server prints for it, or a NULL marker. The column header carries the type, so no cell carries a type tag. The main process gets that text with one catch-all parser that returns every column as text, arrays included.
- **A result is a column header plus rows by position.** Each header entry carries the name, type ID, type name, type modifier, and the source table and column IDs. Rows by position keep duplicate column names (`select a.id, b.id`), which keyed objects drop. Type details for user-defined types are cached per Connection and Database.
- **The output settings are fixed for every session.** Every connection is opened with `TimeZone=UTC`, `DateStyle=ISO,MDY`, `IntervalStyle=postgres`, `bytea_output=hex` and `extra_float_digits=1` in its startup options. Probes on PostgreSQL 15 and 17 showed two things. Those values override role and database settings. `DISCARD ALL` and `RESET ALL` also restore them, so the reset from [#876](https://github.com/anonhym/latelier/issues/876) keeps them. **Amended ([ADR 0019](0019-sql-filter-is-where-text.md)):** `standard_conforming_strings=on` is fixed too, because Query Builder values are now quoted literals in the filter text, and with it off a backslash could break out of the quotes.
- **Values go back as Server Text too.** A cell edit, a new row or a Query Builder value is sent as Server Text or NULL. The main process binds it as a parameter of the column's type, so the server's own input function checks it. The renderer checks cheap shapes only, for quick feedback. NULL is an explicit choice, never an empty box. **Amended ([ADR 0019](0019-sql-filter-is-where-text.md)):** a Query Builder value is a literal in the Filter Bar's text, not a bound parameter, because that text is the filter that runs. It is still Server Text, and the server still parses it with the column type's input function. Edits and new rows are unchanged.
- **The renderer never computes on a value.** It formats for display only: numbers digit for digit, `timestamptz` in UTC as MongoDB dates are, and json shown as a tree whose numbers keep their text.

## Considered Options

- **Reuse Canonical EJSON** (`$numberLong`, `$numberDecimal`, `$date`, `$binary`). Rejected: interval, `timestamp` without zone, uuid, inet, ranges and enums have no BSON match. `$date` holds only milliseconds. And a BSON type name on a PostgreSQL value invites the renderer to treat it as one.
- **Native JSON for the simple types** (bool, int2, int4, floats) and text for the rest. Rejected: two rules where one is enough, for parsing the renderer never needs.
- **The driver's typed values, with an override for each lossy type.** Rejected: the list of type IDs has no end (every array type, every extension type), and a missing entry loses data silently.

## Consequences

- A `SET TimeZone` or `SET DateStyle` typed in the free SQL editor changes Server Text until the connection is reset. The editor's rules ([#883](https://github.com/anonhym/latelier/issues/883)) have to account for it.
- The renderer needs small pure parsers for display only: array literals, and json that keeps number text. Neither is ever used to build a value sent back.
- The Pre-image that row editing keeps for the Audit Log and Undo ([#882](https://github.com/anonhym/latelier/issues/882)) holds Server Text.
- MySQL's text protocol also returns strings, so the rule carries over. Its fixed output settings belong to the MySQL Dialect work.
- Agent Access for SQL Connections, a later effort, gets values that lose nothing, with their types in the header.
