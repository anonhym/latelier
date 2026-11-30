# L'Atelier is one multi-engine app, split by Engine at the Connection

L'Atelier was built as a MongoDB client, and every layer above the IPC plumbing speaks MongoDB: the connection record, the query surfaces, EJSON on the wire, the Structure view. Users who also work with SQL databases want the same tool there — a Query Builder for the beginner, a stage pipeline and a free editor for the power user — rather than a second app with a second connection list.

**Decision.** L'Atelier supports SQL Engines inside the same app, and the split runs along the **Engine** of each Connection.

- **One app, one connection list, one Data View.** Tabs from different Engines sit side by side in the same tab strip.
- **The Engine belongs to the Connection** and is fixed for its life. Every surface that needs Engine-specific behaviour reads it from the Connection behind the tab.
- **No query language is abstracted over the Engines.** MongoDB keeps its own query surfaces and EJSON; the SQL Engines get their own, compiled to SQL. What the Engines share is the plumbing — the IPC envelope, the app's own store, the secrets vault, tabs, history — and a thin contract for a Connection's runtime: connect, disconnect, ping, status, read-only.
- **The interaction model is shared, the semantics are not.** A SQL Table tab offers the same kinds of surface as a MongoDB Collection tab — a Query Builder synced with the Filter Bar, a stage pipeline, a free editor — each built on SQL concepts (a WHERE tree, a chain of CTEs), not on translated MongoDB operators.
- **PostgreSQL is the first SQL Engine; MySQL follows** as a Dialect of the same SQL surfaces.

## Considered Options

- **A sibling SQL app on a shared core.** Rejected: it duplicates the shell, splits the user's connections across two apps, and doubles the release train for the part users see as one tool.
- **One query abstraction over MongoDB and SQL** (a common filter and pipeline model with a translator per Engine). Rejected: `find` and `aggregate` do not map onto SQL without loss in both directions, and the abstraction would weaken the MongoDB surfaces to the common subset.

## Consequences

- **Collection** becomes MongoDB-only vocabulary; the SQL Engines say **Table**. Shared surfaces name the unit a tab opens against per Engine, never with one word for both.
- The connection record gains an Engine, and its MongoDB-specific fields (SRV, MongoDB auth mechanisms) stop applying to every Connection.
- Agent Access stays MongoDB-only until an effort of its own extends it.
