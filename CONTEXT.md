# L'Atelier — domain vocabulary

A desktop app for connecting to database servers — MongoDB and the SQL Engines — and exploring/editing their data. This glossary pins down the vocabulary the UI and code should use consistently.

The decisions behind this vocabulary live in `docs/adr/`. Two shape it most: [ADR 0001](./docs/adr/0001-data-view-home-connection-switcher.md) made the Data View the app's home, and [ADR 0006](./docs/adr/0006-multi-connection-data-view.md) moved connection identity from the view onto the tab — which is why **Active Connection** is not a term here and **Open Connection** and **Focused Tab** are.

## Language

### Connections and data

**Connection**:
A saved definition of how to reach one database server or cluster — its Engine, host, auth, TLS, SSH. Creating one is what the `NewConnection` form does. A Connection is a *saved* record; being *connected* (a live pooled client) is a separate runtime status.
_Avoid_: db, database, server profile, instance

**Engine**:
The kind of server a Connection reaches: MongoDB, PostgreSQL or MySQL. Fixed for the life of a Connection. PostgreSQL and MySQL are the **SQL Engines**.
_Avoid_: driver, backend, database type, dialect

**Dialect**:
The differences in SQL grammar and built-in types between the SQL Engines — how each spells a regex match, an array unnest or a JSON path. Only SQL Engines have a Dialect; MongoDB is an Engine, never a Dialect.
_Avoid_: engine (when only the grammar differs), flavour

**Database**:
One namespace *inside* a connected server, containing Collections on MongoDB, Schemas on PostgreSQL and Tables directly on MySQL (whose own word "schema" means a Database). Surfaced in the workspace navigator tree under its Connection's root once that Connection is open. Never call this a "connection."
_Avoid_: db (as a synonym for connection)

**Collection**:
A container of documents inside a Database, on the MongoDB Engine only. The unit a MongoDB workspace tab is opened against.
_Avoid_: table (that is the SQL Engines' word)

**Table**:
A container of rows with declared, typed columns, on a SQL Engine. The unit a SQL workspace tab is opened against — the SQL Engines' counterpart of a Collection, never called one.
_Avoid_: collection, relation

A View or Materialized View opens the same kind of tab as a Table, with row editing off — a badged variant, as a MongoDB view is of a Collection.

**Schema**:
A named namespace of Tables inside a PostgreSQL Database — the level between Database and Table in the navigator and the Location Bar. MySQL has none. Bare *schema* always means this; the MongoDB section of Structure is the *sampled schema*, always qualified.
_Avoid_: namespace (that is `database.collection` on MongoDB)

**Structure**:
The view within a Collection tab showing the collection's *observed shape* (the sampled schema) and its *access paths* (indexes) — as opposed to Documents, which shows contents. One stacked pane, not a set of tabs: the insight it exists to produce is the join between the two ("this field is filtered on, and nothing indexes it"). Replaces the former Schema view, which becomes a section within it. Its label in the UI is "Schema & indexes"; Structure stays the name in code, in stored tab state and in this vocabulary.
_Avoid_: schema (unqualified — that is the PostgreSQL level; this view's section is the *sampled schema*), info, overview (collides with the server tab's section of that name)

**Data View** (a.k.a. **Workspace**):
The tabbed, IDE-like screen where the user browses Databases/Collections and runs queries. It holds one navigator root per Connection in use (open, Dormant or pinned), and one tab strip whose tabs may belong to different Connections.
_Avoid_: editor, explorer

**Connection Switcher**:
A lightweight popup, opened from `+ Open connection` above the navigator, that lists every saved Connection (Pinned, Recent, then All) and opens the full Connections table ("Manage connections"), where adding, importing and exporting live — the entry point that replaces bouncing out to a separate connections screen.
_Avoid_: database picker

**Location Bar**:
The breadcrumb in the title bar — Connection, Database, Collection — stating the Focused Tab's identity once. Each segment opens a list of its siblings; the first opens the Connection Switcher. Removed on 2026-12-18: the status bar now names the Focused Tab's Connection.
_Avoid_: switcher pill, header breadcrumb

**Status Bar**:
The band along the bottom of the Data View: the Focused Tab's Connection and nothing else. The last Run (count, duration, plan) and the pager are on the result bar above the rows.

**Inspector**:
The right-hand panel of a Collection tab, closed by default. It hosts the Query Builder and the query plan, one at a time. It never hosts document editing; that is the Document Editor.
_Avoid_: drawer, side panel, builder pane

**Server Tab**:
The tab holding one Connection's server-level screens (Overview, Monitor, Collections, Users, Roles). At most one per Connection.
_Avoid_: connection manager, detail screen

**Preview Tab**:
The single tab a plain click in the navigator reuses, drawn with an italic label until something keeps it (a double-click, an edit, a pin).

**Open Connection**:
A Connection with a live client, browsable in the Data View. Several Connections can be open at the same time, each with its own navigator root and its own tabs. Opening one is a deliberate action; so is closing one, which closes its tabs after a confirmation.
_Avoid_: active connection (retired — there is no longer a single one), current connection

**Dormant Connection**:
A Connection the Data View is holding a place for — it has tabs and a navigator root, but no live client. Produced by a launch restore, or by a Connection dropping on its own (network loss, server restart) — never by an explicit disconnect, which removes the Connection from the Data View entirely (a pinned one keeps its navigator root). A Dormant Connection shows no Databases, no Collections and no documents; one click on its root or one of its tabs wakes it into an Open Connection.
_Avoid_: greyed connection, stale connection, cached connection

**Focused Tab**:
The one tab the Data View is showing. Its Connection, Database and Collection are the answer to "where am I" — that identity belongs to the tab, not to the view. A new tab opens against the Connection of the navigator root it was opened from.
_Avoid_: active tab, selected tab

**Tab Group**:
The run of tabs in the tab strip that belong to one Connection. While tabs of two or more Connections are open, each group sits under a header filled with its Connection's colour; clicking the header collapses or expands the group, and the header is brighter when the group holds the Focused Tab. With one Connection's tabs open there is no header: each tab's colour stripe carries the Connection. Groups are separated by a gap. A Tab Group is not a menu: it carries no Connection actions.
_Avoid_: chip, connection chip, tab section

**Read-Only Connection**:
A Connection with a persisted flag under which L'Atelier refuses every write on every path it controls, on any Engine. On MongoDB that covers document writes, collection/database/index/user admin operations, `$out`/`$merge` aggregation stages, and script/shell-pane writes. On a SQL Engine it covers any statement that writes or changes the session. Enforced in the main process, never only hidden in the renderer, because the shell pane is unsandboxed (see [ADR 0005](docs/adr/0005-read-only-connection-enforcement.md)). The promise is the same on every Engine: L'Atelier holds to it, and only the server's role makes it a guarantee (see [ADR 0017](docs/adr/0017-sql-read-only-role-check.md)). A whole-connection property, not scoped to individual Databases within it. Unrelated to the pre-existing `readOnly` prop on components like `ScriptEditor`/`BuilderPane`, which is renderer-only editor/view state and enforces nothing against MongoDB.
_Avoid_: read-only mode (ambiguous with the unrelated UI-state prop of the same name)

**Role Check**:
The check L'Atelier runs on the role behind a Read-Only Connection on a SQL Engine, asking whether that role can reach server-side writes the app cannot see. Its result is *confirmed*, meaning the role has no known way past the read-only layers, or *not confirmed*, meaning it has one or the check could not tell. Write grants alone do not fail it. A Connection that is *not confirmed* stays read-only and is labelled. MongoDB Connections have no Role Check.
_Avoid_: privilege check (it does not measure write grants), enforced / not enforced (L'Atelier enforces read-only either way), safe / unsafe

**Connection Family**:
A named set of Connections that reach separate deployments of the same schema — one per client, say — and so share configuration: Reference Rules, Row Summaries and Notes. A Connection belongs to at most one Family. Shared configuration applies to a Collection by Database and Collection name, so it reaches every member whose server has a Database and Collection of those names, and nothing anywhere else. The data is never shared: members are separate servers, which is why a value copied on one member is worth a warning when it is used on another.
_Avoid_: connection group, group (a Tab Group is the run of tabs belonging to one Connection), cluster (MongoDB's own term for a replica set or sharded deployment)

**Override**:
A member Connection's own value for a setting its Connection Family shares, which wins over the shared value on that Connection only. A Reference Rule override replaces the shared Rule for the same Database, Collection and source field, or switches it off. A Note override replaces the shared Note for the same target, or hides it. A Connection's setting that has no shared counterpart is a local setting, not an Override.

**Catalog**:
Everything L'Atelier knows about what a Connection holds and how it is linked: its Notes, its effective Reference Rules and the sampled schema. It describes data and never contains it. Read by the user and by Agents alike.
_Avoid_: memory, knowledge base (both suggest it remembers data or conversations), data dictionary, overview

**Note**:
A short plain text saying what one Database, Collection or field path means: its purpose, a unit, what a code stands for. At most one per target and owner, shared through a Connection Family like a Reference Rule. A Note stays until the user deletes it, even when its target is renamed or no longer seen. Every Note that applies to a Connection Shared with Agents can be read by its Agents; there is no private Note. It is not a place for data: L'Atelier looks for values such as emails and ids in it, and what it cannot detect is the writer's responsibility.
_Avoid_: description, comment (the server's own term on an operation or a Table), annotation, memory

**Unreviewed Note**:
A Note an Agent saved without the user's approval, which only an Agent the user has allowed to do so can write. It is marked with that Agent's name, for the user and for other Agents, until the user keeps, edits or deletes it. It never replaces a Note the user wrote or reviewed, and never travels in a Family Export.
_Avoid_: draft (it is already in effect), pending Note (a Proposal is what waits)

**Family Export**:
A file holding one Connection Family's shared configuration — its Reference Rules, Row Summaries and reviewed Notes — and nothing else: no Connections, no member list, no Overrides or local settings, no secrets, so no passphrase. Written from a Family as a whole. **Applied**, never imported: the user picks the target — any existing Family, or a new one made from the file — and the name inside the file only suggests one. Applying merges into the target, asking on each setting that already exists for the same Database, Collection and source field, and never deletes anything; members' Overrides are left as they are and still win. Applies to Families only.
_Avoid_: family import, template, profile; never call it a Connection Export

**Agent**:
An external AI client (Claude Code, Claude Desktop, Cursor) connected to L'Atelier over MCP. It reads only through the app and never sees a host, connection string or credential (see [X27](specs/X27-agent-access.md)).
_Avoid_: assistant, bot, AI mode, MCP client (an implementation word)

**Agent Access**:
The app-wide setting that lets Agents in, off by default and turned on only through a confirmation in the main process. With it off, nothing listens.
_Avoid_: MCP server (the implementation, not the setting), agent mode

**Shared with Agents**:
A persisted flag on one Connection that makes it visible to Agents while it is an Open Connection and Agent Access is on. Agents only ever read through it, whatever the Connection's own Read-Only flag says. Never copied by Duplicate, Connection Export, Import or a Connection Family.
_Avoid_: exposed, published, agent-enabled

**Agent Token**:
The secret one named Agent presents to L'Atelier. Stored only as a hash, shown once, revocable and regenerable. It lives in the Agent client's own configuration, never in the renderer.
_Avoid_: API key, password

**Agent Bridge**:
The app's own binary started with `--agent-stdio`: the program an Agent client launches, which forwards between the Agent's stdio and the running app's local socket. It never starts the app and holds no credentials.
_Avoid_: shim, proxy, MCP server

**Agent Read Log**:
The record of every Agent tool call, refused ones included: who asked, on which Connection, what, and how much came back. Separate from the Audit Log, which records writes only.
_Avoid_: agent audit log, agent history

**Connection Export**:
A file holding one or more Connections, written by **Export** and read by **Import**. Carries Connections only — never their saved queries, tabs or Audit Log, never their Connection Family or its shared configuration — and never credential file paths. Importing one always adds new Connections; it never changes an existing one.
_Avoid_: backup (implies the whole app state), config, profile

**Checked Connection**:
A row ticked in the Connections table for a batch action — export or delete. Not the same as the *selected* row, whose details are open. A search unchecks the rows it hides, so a batch never reaches a Connection the user cannot see.
_Avoid_: selected (that is the open row), marked

**Export Passphrase**:
The passphrase that protects the secrets inside a Connection Export. A Connection Export without secrets has none.
_Avoid_: password (that word belongs to the Connection's own credentials)

**Import Source**:
What the Import Wizard was given: a Connection Export, a MongoDB Compass export, Pasted URIs, or Unknown JSON. Detected by the wizard, never chosen by the user.
_Avoid_: format (a Connection Export has a `format` field; an Import Source is wider), provider

**Field Mapping**:
The user's assignment of an Unknown JSON file's field paths (e.g. `servers.0.host`) to Connection fields such as Connection string, Host or Password. Only Unknown JSON has one; known Import Sources map themselves. Never remembered between imports.
_Avoid_: schema, template

### Query language and surfaces

**Shell Syntax**:
Query text as a person writes it in mongosh — unquoted keys, single-quoted strings, trailing commas, regex literals like `/^acme/i`, and value constructors like `ObjectId("…")` or `ISODate("…")`. It is the syntax of every MongoDB tutorial and forum answer, and the syntax users paste in. It is *not* a serialization format; nothing is ever stored or transmitted as Shell Syntax — every surface that accepts it rewrites it to Canonical EJSON in the box, when the user finishes it: on blur, and again on the action itself (Run, Explain, Save, Insert), because a click can land before a blur ever fires.

Accepted on the four read-query surfaces (Filter Bar, sort, projection, aggregation stage bodies) and, since the edit and insert drawers were added, on those too. Arithmetic and other computed expressions are rejected rather than deferred: they would need an evaluator, and that is the thing [ADR 0004](docs/adr/0004-shell-syntax-input.md) exists to avoid.
_Avoid_: relaxed MQL, loose JSON, JS syntax

**Canonical EJSON**:
Extended JSON v2 in canonical form — strict JSON with explicit type sentinels (`{"$oid": …}`, `{"$date": …}`). The single wire format for MongoDB values between renderer and main, and the only form a MongoDB query surface stores. Values on a SQL Engine never travel as EJSON. Corresponds to `relaxed: false` in `bson`.
_Avoid_: strict JSON, EJSON (unqualified)

**Relaxed EJSON**:
Extended JSON v2 in relaxed form, where some types collapse to plain JSON values. The word "relaxed" belongs to this concept alone — never use it for Shell Syntax, which is a different idea entirely.

**Readable EJSON**:
Canonical EJSON with only the sentinels that re-parse to the identical BSON unwrapped (an Int32 as a plain number, a date as `{"$date": "<ISO>"}`). It is the default form of a copied document and of the Document Editor's JSON view. Unlike Relaxed EJSON it never loses a type or a digit.
_Avoid_: relaxed JSON, pretty EJSON

**Server Text**:
The exact text a SQL Engine's server prints for a value, under the output settings L'Atelier fixes for every session (UTC, ISO dates). It is the only form a SQL value takes between renderer and main, in both directions: read from a cell, and sent back as an edit, a new row or a Query Builder value, which the server then parses as the column's type. It never loses a digit or a microsecond. NULL is a separate marker, never a Server Text, and is never an empty string.
_Avoid_: raw value, string value, SQL EJSON

**Filter Bar**:
The single-line text surface in the Data View that holds a tab's filter: a find filter as Canonical EJSON on a Collection, a SQL condition (the body of a WHERE clause, without the keyword) on a Table. The text it holds is what the query actually runs. It holds the filter only; sort, the column or field list and paging each have their own surface.
_Avoid_: query bar, search box

**Query Builder**:
The structured, row-per-condition panel beside the Filter Bar. It presents the same filter as editable rows, and stays in two-way sync with the Filter Bar. It is a view of the Filter Bar's text, never a second copy of the filter: on every Engine the text is the truth.
_Avoid_: filter panel, builder pane

**Raw Clause**:
A part of the filter that the Query Builder shows as editable text, because it cannot present it as a row: a MongoDB operator it does not model, or a SQL condition that is not a column compared with values. It runs exactly as written.
_Avoid_: raw node, custom row, SQL row

**Row Summary**:
The fields a collapsed row in the Tree view shows beside its `_id`. A saved, per-Collection choice, shareable through a Connection Family; with none saved, the row shows the first visible fields of the tab's Fields list. Independent of the Fields list otherwise: choosing a Row Summary hides no column and changes no projection.
_Avoid_: preview fields, preview (a Preview Tab and an aggregation stage preview are other things)

**Saved Script**:
A script kept by name, with the database and timeout it runs with. It belongs to one Connection, not to a Collection, and its name is unique there. A script tab can be linked to one; a script tab on its own is not a Saved Script, even though its text survives a relaunch. It never holds a run's result.
_Avoid_: snippet, stored procedure, script file

**Copy Origin**:
The Connection, Database and Collection that the most recent data-bearing copy came from. A data-bearing copy is one carrying data from a server: a value, a document id, one or more documents, aggregation output, or text selected inside a result view. Only the most recent one is remembered, in memory, for as long as the app runs. Any other in-app copy clears it, such as a field or collection name, a query, a pipeline or a connection string, because those are the same on every server.

**Cross-Connection Paste**:
Pasting, into a query surface (the Filter Bar, a Query Builder value, sort, projection or an aggregation stage body), text that contains a distinctive value whose Copy Origin is a different Connection from the Focused Tab's. A distinctive value is an ObjectId, a UUID, or a string or number of at least 6 characters, never a boolean, null or a short value. The paste always goes through, followed by a warning, because Connections are separate servers and the value almost certainly belongs to the other one. Members of the same Connection Family are no exception: shared Database and Collection names are what make the mistake easy. The same Connection with a different Collection is never a Cross-Connection Paste, and neither is a paste into the Document Editor or the shell.

### Editing documents

**Document Editor**:
The popup for writing one document by hand, whether changing an existing one or creating a new one. It shows a single draft through two views, **Fields** (one typed row per field) and **JSON** (the whole document as text). Saving a change records one Operation containing only what changed.
_Avoid_: edit drawer, insert drawer, edit popup, replace mode, update mode

**Quick Edit**:
Changing a single value in place, where it is displayed, without opening the Document Editor.
_Avoid_: inline edit (as a user-facing name)

### Operations and history

**Operation**:
One attempt to change document state on a server — replacing, updating or deleting documents, inserting many at once, or dropping/renaming the container they live in. The unit of the Audit Log. An attempt that failed is still an Operation; a read never is.
_Avoid_: action, event, mutation, write

**Query**:
A read the user might want to run again. The unit of recent queries, and never an Operation — the two histories are separate on purpose.

**Run**:
Executing the Focused Tab's current Query — the Filter Bar's filter plus sort and projection — against its Collection or Table. Always a read, never an Operation, on every Connection: on a SQL Engine it runs in a read-only transaction whether or not the Connection is a Read-Only Connection, because a SQL condition can call a function that writes. It always includes the latest Query Builder edits; there is no separate "apply" step before it.
_Avoid_: execute, search, apply

**Audit Log**:
The durable, per-Connection record of Operations. Survives relaunch; dies with its Connection. Distinct from the transient notification history, which records failures the user might otherwise miss and keeps nothing.
_Avoid_: activity log, history, event log

**Pre-image**:
The document or documents as they existed immediately before an Operation. Captured only when small enough to be worth keeping, and held in memory for the running session only — never written to disk, so a restart forgets them, and only the most recent ones are kept even within a session.
_Avoid_: snapshot, backup, previous version

**Reversible**:
Property of an Operation whose Pre-image was captured. Decided once, when the Operation is recorded. It is a statement about what was *kept*, not a promise that Undo will succeed.

**Undo**:
Putting back what an Operation changed. Only offered on a Reversible Operation, and refused at the moment of use if the target has changed since — so Operations on the same document unwind in reverse order.
_Avoid_: revert, rollback, restore

