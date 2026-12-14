# Read-only on SQL Engines: app-owned layers plus a Role Check

## Status

accepted

## Context

[ADR 0005](0005-read-only-connection-enforcement.md) enforces a Read-Only Connection in the main process for MongoDB. It already concedes that "MongoDB roles remain the authoritative control": an escaped script can still write to a deployment that needs no authentication.

On PostgreSQL the app layers are fixed by [#876](https://github.com/anonhym/latelier/issues/876). A parser gate admits one statement and refuses writes, transaction control and session changes. The app owns a `BEGIN READ ONLY` … `ROLLBACK` transaction around that statement. The pooled connection is reset before reuse. Probes on PostgreSQL 14 to 19 show those layers stop every write a role's *grants* allow: an `INSERT` grant still fails with `25006` inside the read-only transaction. They do not stop writes that a `SELECT` reaches through a function call the gate cannot see:

- **A superuser** can call `lo_export` (it writes a server file that survives `ROLLBACK`), the replication-slot functions and `pg_switch_wal`.
- **`dblink`, when it is installed and the role can execute it.** Its remote session commits on its own.

What is new on SQL is not a weaker promise. The user's own query is a path the app controls, and it can still reach server-side effects.

## Decision

- **One promise on every Engine.** L'Atelier refuses every write on every path it controls, and only the server's role makes that a guarantee. SQL read-only is not a second kind with its own name.
- **Role Check.** For a Read-Only SQL Connection, each Engine's runtime checks the connecting role through its probe. It runs at Test, each time a Database's pool opens, and when the flag is turned on for an open Connection. There is no polling. The check reports *confirmed* or *not confirmed*. A check that errors, a pooler that hides the role, or a grant the check cannot survey counts as *not confirmed*, never as safe. Connections that are not Read-Only are never checked. MongoDB has no Role Check.
- **The check fails on escapes, not on write grants.** On PostgreSQL the escapes are superuser, an executable `dblink`, and any attribute that unlocks server-side writes from a `SELECT`, such as `REPLICATION`. A role with `INSERT` and no escape is *confirmed*. The exact catalog query for each escape is fixed by the spec. MySQL brings its own escape set when its runtime lands.
- **A failed check labels the Connection and restricts nothing.** The flag and every app layer stay on. The connection form's Test shows the result and its reason. The Status Bar's Read-only badge reads "Read-only · not confirmed" for as long as the result holds, with the reason and the failing Databases on hover or focus. Saving and connecting are never blocked. That copy is provisional until the Claude Design review.
- **Checked per Database, shown per Connection.** Superuser is cluster-wide, but `dblink` and grants differ per Database. The Connection shows the worst result among the Databases opened so far and names the ones that failed.

## Considered Options

- **Refuse the Read-Only flag when the check fails.** Rejected: it removes the safety net from exactly the people who need it, such as someone browsing production as `postgres`. Without the flag, a stray `UPDATE` goes through.
- **Block the connection.** Rejected: it locks local development out of read-only, since a superuser is the usual local role.
- **Refuse the free SQL editor while the check fails**, the counterpart of ADR 0005 refusing the MongoDB shell pane. Rejected: the shell pane was refused because any guard on it can be walked around with `require`. Here every accidental write is still stopped, and an escape needs a deliberate call to a specific function. Refusing the editor would make it unusable for every superuser to close a gap that only a deliberate call opens.
- **Deny the escape functions by name in the gate.** Rejected: a view or a `SECURITY DEFINER` wrapper hides the call from the parse tree.

## Consequences

- When an administrator changes the role's grants while the app is connected, the app sees the change only at the next pool open.
- Agent Access for SQL Connections, a later effort, has to apply the Role Check. An agent's `SELECT` can reach the same escapes as the user's.
- The Role Check is only as complete as its escape set. A new server-side escape found later is a gap in the check, not in the promise, which already names the role as the guarantee.
