# X27 — Agent Access: read-only MCP access to shared Connections

> **Status: Implemented.** §1–§17 shipped; where §16 names a part of §4.5, §5.2, §8, §11 or the Scope, §16 is what ships. The UI of §11.3 and §12 is superseded by [X30](./X30-agents-mode.md).
>
> **Amended 2026-12-10:** §17 is Implemented.
>
> **Amended 2026-12-17:** the default size budget is 64 KiB, with `maxKiB` to raise it (§9.2); the metadata line comes first and nothing follows the closing tag (§9.3); every tool has a `title` and `idempotentHint` (§8); one `INVALID_INPUT` wording (§9.4, §17.2); `serverInfo.version` is the app version.
>
> **Amended 2026-12-17 (load limits):** up to 16 calls wait for a slot, each for at most 15 s, and opening a Connection's agent client is limited to 5 s and happens before a slot is taken (§6.2, §6.4, §17.2); a `DB_ERROR` for an unknown operator or stage names it when the Agent itself sent that exact `$name` (§9.4, §17.2).

## Purpose

Users already ask AI coding agents (Claude Code, Claude Desktop, Cursor) questions whose answers sit in their MongoDB data: "how many orders failed yesterday", "what does a `subscription` document look like", "which index does this query use". Today the agent either gets a connection string, and with it everything the database user can do, or it gets nothing.

L'Atelier already holds the user's connections, their credentials in the vault, and a main process that enforces read-only. X27 lets an **Agent** read through the app instead: it reaches only the Connections the user has explicitly shared, only while they are open, only for reads, and never sees a host, URI or credential. The app is the gate, and it records what every Agent read.

The design was settled in a discussion that started from a study of the official MongoDB MCP server (`docs/research/mongodb-mcp-server.md`, §7 lists what is copied from it and what is not). An independent adversarial review then reshaped the read path, the pipeline rules, revocation and the Agent Read Log.

## Threat model

**Defended against:**

- **An Agent that does what its prompt tells it.** Document contents are untrusted input to the model, and a document can carry text written to steer it (prompt injection). Whatever the Agent is talked into, it can only read, only from shared Connections, only within the limits below, and every read is logged.
- **Another OS user on the same machine.** The socket is reachable by the owning user only (§4.3; see the Windows caveat there).
- **A compromised renderer.** The renderer displays untrusted document contents. It cannot turn Agent Access on, share a Connection, or see a token: each of those is a main-process action behind a main-process dialog.
- **Load on production.** Every Agent operation is bounded in time, size and concurrency, and labelled so a DBA can find it.

**Not defended against, stated on purpose:**

- **A process running as the same OS user** can read the Agent client's configuration file, which holds the token in plaintext (§5.3), and then read whatever that token can read. That is the same trust level as the Agent itself. Revoking or regenerating the token is the recovery.
- **The database user's own privileges.** As [ADR 0005](../docs/adr/0005-read-only-connection-enforcement.md) and [ADR 0014](../docs/adr/0014-out-of-process-script-runner.md) say, the app's checks are not a hard guarantee; a database user with only read roles is. §3.3 checks the user's privileges and warns.

## Scope

### In

- A global **Agent Access** switch, off by default, that only main can turn on.
- A per-Connection **Shared with Agents** flag, off by default, set only through a main-process dialog that also checks the database user's privileges.
- A local socket server in main speaking MCP, and an **Agent Bridge**: a small separate Rust executable shipped inside the app bundle, which an Agent client launches as a stdio MCP server.
- Named **Agent Tokens**: stored hashed, shown once, revocable and regenerable.
- An agent-only read path with its own client per shared Connection, its own limits, and no side effects on the user's history or the quit prompt.
- Ten read-only tools (§8), a stage allowlist for pipelines, and a namespace denylist.
- Revocation that cancels in-flight work.
- An **Agent Read Log** table, encrypted per X21, with retention, and a read count in the UI.
- A Settings section, a status-bar Agents control that shares the focused Connection, share actions on the navigator root, and a marker on shared Connections.

### Out — deliberately

- **Any write.** No write tool, no write grant, no `$out`/`$merge`, no shell or script. A later spec may add writes; nothing here prepares for them.
- **Scoping below the Connection** (a database or collection allowlist inside a shared Connection). The flag is on/off for iteration 1; the system namespaces in §7.3 are always denied.
- **HTTP or any network listener.** See §14.
- **Atlas tools, `$search`/`$vectorSearch`, server logs, `currentOp`, cluster administration.**
- **A viewer for the Agent Read Log.** Iteration 1 stores it and shows a count. The viewer is a follow-up.
- **Letting an Agent open, wake or connect a Connection, or start the app.**
- **PII redaction or tokenisation of results.** Researched in `docs/research/pii-tokenization-for-agents.md` and dropped for iteration 1.

## Dependencies

- [F04](./F04-ipc-bridge.md): IPC envelope and router, for the renderer-facing channels in §13.
- [F05](./F05-mongo-client-pool.md), [X16](./X16-multi-connection.md): Open Connections, pool status events.
- [F06](./F06-app-lifecycle.md): startup and the teardown sequence.
- [X13](./X13-operation-audit-log.md) and [ADR 0002](../docs/adr/0002-audit-log-scope.md): the Audit Log stays writes-only; the Agent Read Log is a separate table.
- [X21](./X21-encryption-at-rest.md): column encryption for Mongo-derived values in the Agent Read Log.
- [C13](./C13-connection-export-import.md): Connection Export must not carry the new flag.
- [X23](./X23-connection-families.md) and [X24](./X24-family-export.md): Shared with Agents is a property of one Connection and is never shared through a Family or a Family Export.
- [ADR 0005](../docs/adr/0005-read-only-connection-enforcement.md): read handles and their limits.
- New toolchain: Rust, to build the Agent Bridge. The build script builds it with `cargo build --release` for each target, and CI and the release workflow install the toolchain with pinned versions. The crate has no dependencies.
- New dependency: the MCP TypeScript SDK. Its package name and major version are pinned at implementation, because v2 split the SDK into separate packages.

## 1. Terms

- **Agent**: an external AI client connected to L'Atelier over MCP.
- **Agent Access**: the app-wide setting that lets Agents in.
- **Shared with Agents**: a persisted flag on one Connection that makes it visible to Agents while it is open.
- **Agent Token**: the secret an Agent presents, one per named Agent.
- **Agent Bridge**: the `latelier-agent-bridge` executable, relaying an Agent's stdio to the app's socket. While the app is away it answers the client's requests itself (§17.15); otherwise it is a relay.
- **Agent Read Log**: the record of every Agent tool call.

"MCP server" stays an implementation word. Avoid "assistant", "bot" and "AI mode" in the UI.

## 2. Gates

An Agent can reach a Connection only while **all three** hold:

1. **Agent Access** is on.
2. The Connection is **Shared with Agents**.
3. The Connection is an **Open Connection**: `pool.status(id).status === 'connected'`.

The gates are evaluated **on every handle acquisition**, not once per tool call, and again after each `await` that returns data (§10). They are evaluated by `AgentGate` (§6.1), which never calls `connect`: `MongoPool.readDb`/`readClient` connect a closed Connection on demand (`getClientInternal`), so a check in the tool followed by a service call would let an Agent wake a Dormant Connection if it dropped in between.

A Connection that is shared but not open is listed by `list_connections` with `state: "unavailable"` and its name only, so the Agent can ask the user to open it instead of concluding there is nothing. When no Connection is shared at all, the answer ends with an app-written note after the envelope: "No Connection is shared with Agents yet. Ask the user to share one in L'Atelier (Agents page)."

## 3. Turning it on

### 3.1 Agent Access

- Stored in `app_state` under a key that is **not** in `electron/ipc/prefKeys.ts`, so the renderer cannot write it. This follows the `PLAINTEXT_FALLBACK_KEY` pattern in `electron/main.ts`.
- The renderer asks; main shows a native confirmation dialog explaining what Agents can and cannot do; only a confirmed dialog sets the key. Turning it off needs no confirmation.
- `AppStateService.subscribe` starts and stops the socket server live (§4.4).

### 3.2 Shared with Agents

- A new column on `connections` (`share_with_agents INTEGER NOT NULL DEFAULT 0`), added by a new append-only migration. Mapped to `shareWithAgents: boolean` in `shared/types.ts`.
- Set only by a dedicated channel (`agentAccess:set-shared`), and only after a main-process dialog. The general connection create/update schemas (`electron/ipc/schemas/connection.ts`) do **not** declare the field. They are non-strict `z.object`s, so a `shareWithAgents` key in a `conn:create` or `conn:update` payload is stripped and never reaches the repository.
- **Never copied**: not by Duplicate, not by Connection Export (the field is excluded explicitly in `electron/services/connectionExportFormat.ts`, which today serialises `readOnly`), not by Import (imports arrive unshared), not by a Family or Family Export.
- Unsharing needs no confirmation and takes effect immediately (§10).
- **Sharing while Agent Access is off** asks both questions in one main-process dialog: it carries §3.1's explanation and §3.3's privilege result, and its confirm button is **Turn on and share**. Confirming turns Agent Access on and then writes the flag; cancelling changes neither. Without this, a share made while Agent Access is off would succeed and leave nothing visible, since the marker (§12.3) shows only while Agent Access is on.

### 3.3 Privilege check

When the user asks to share a Connection, main runs `connectionStatus` with `showPrivileges: true` on it (the Connection must be open; otherwise the dialog asks the user to open it first) and shows the result in the share dialog:

- **Read-only user**: "This user can only read."
- **User with write or admin actions**: a warning naming the roles, recommending a read-only database user. It warns; it does not block.
- **No authenticated user** (a server with auth off, or an empty result): "Cannot verify: this server does not require authentication, so anything that reaches it can write." Never shown as a pass.
- **The command fails**: "Could not check this user's privileges", with the error code. Not a pass either.

The check runs each time the flag is turned on, and nothing is cached. The shared marker's tooltip repeats the last result.

## 4. Transport

### 4.1 Shape

```
Agent client ──stdio──▶ Agent Bridge (latelier-agent-bridge) ──socket──▶ main: AgentServer ──▶ AgentGate ──▶ agent client per Connection
```

There is no HTTP server and no TCP port. Every Agent client in scope supports stdio servers.

### 4.2 Agent Bridge

> Amended on 2026-12-10 by §17.8: the exit-3 line names its cause, the refusal lines say how to fix them, a mid-session close prints a line, and the bridge gains `--version` and `--doctor`. Amended on 2026-12-17 by §17.15: the bridge outlives the app. It keeps the client's session alive while L'Atelier is away, reconnects, and `--doctor` checks the token.

- The bridge is **a separate Rust executable**, `latelier-agent-bridge`, in a `bridge/` crate, using the standard library only (no dependencies). It is built for every target the app ships, copied into the bundle as an extra resource, unpacked from the asar, and signed and notarized with the app on macOS and signed on Windows.
- It is not the Electron binary. A spike measured `--agent-stdio` on the Electron binary at about 185 ms median to the first handshake byte, about 214 MB RSS across three processes (the main process plus two Chromium helpers), and a short Foreground activation state before `app.dock.hide()` could run. A Rust spike measured about 2 ms median, 1.9 MB RSS, 296 KB on disk, and no Dock registration at all. See §14.
- The bridge opens no window, database, vault or Mongo client. It reads `LATELIER_AGENT_TOKEN` from its environment (and refuses a token with characters outside `A-Z a-z 0-9 - _`, so it can never build a malformed handshake), connects to the socket (§4.3), sends the handshake (§4.5), then relays the client's messages to the app and the app's to the client until the client closes its input, and exits. It reads the messages only as lines, to keep the client's session alive across the app's absence (§17.15). It never logs the token.
- If the socket is not reachable (the app is not running, or Agent Access is off), the bridge writes one line to stderr, "L'Atelier is not running or Agent Access is off", and keeps waiting for it (§17.15); it exits 3 only if the client closes its input before the app was ever reached. A missing or malformed token exits 2. If the app refuses the handshake (unknown or revoked token, or an unsupported protocol) it prints one stderr line ("L'Atelier refused this Agent token", or "L'Atelier does not support this bridge's protocol version") and exits 4. On Windows, if the pipe is not served by a process of the current user (or that cannot be checked), it sends no token, prints one stderr line and exits 5. It never starts the app.
- Because the bridge is separate, `electron/main.ts` needs no early-dispatch change: there is no second mode of the app, no interaction with `requestSingleInstanceLock()`, and the `runAsNode` fuse stays off.

### 4.3 Socket

- **macOS and Linux**: a Unix domain socket `agent.sock` inside a directory `agent/` under `userData`, created with mode `0700`, the socket itself `0600`. If the full path would exceed the platform limit (about 104 bytes on macOS, 108 on Linux; long E2E temp dirs hit this), it falls back to a short per-user directory (`$TMPDIR/latelier-<uid>/`, also `0700`). A stale socket file is removed at start only when nothing answers on it.
- **Windows**: a named pipe `\\.\pipe\latelier-agent-<random suffix>`. The bridge reads the suffix from the file under `userData`, so it needs no user SID. Node's `net` module cannot set a pipe DACL, and the default security descriptor is not owner-only. The Windows threat model therefore relies on the token alone against other users (decided, open question 2). The pipe name carries a random suffix generated at first enable and stored in a file under `userData` that only the owning user can read, so the name is not guessable by another user, but this is not an access control. The suffix is fresh on every start, and the endpoint file is cleared at launch and before listening, so a crash cannot leave a name a later process could squat. Before it sends the token the bridge checks that the pipe server runs as the current user. Settings → Agent Access and the share dialog say so on Windows in plain words. A native ACL helper is a possible follow-up, not part of this spec.
- The bridge derives the socket path from the app's platform-default `userData` location (and tries the short-path fallback above if the first is absent), so the client configuration does not hold it. `LATELIER_AGENT_SOCKET`, if set, overrides it; the E2E tests use that for their throwaway `userData`. Settings shows the path for troubleshooting.

### 4.4 Lifecycle

- **Starts** when Agent Access is on, after the pool and services are built in `app.whenReady()`.
- **A failed start is recorded.** When the switch is on and the server cannot listen, `AgentAccessState.listenError` carries a short reason and the app logs the error code only: another program answering on the socket ("another copy of L'Atelier or another program is already listening on the Agent socket"), `EADDRINUSE` ("the socket path is in use"), `EACCES` or `EPERM` ("permission was denied on the socket folder"), anything else ("an unexpected error (see the log)"). It clears on a successful start and when the switch goes off.
- **Stops** when Agent Access is turned off: the listener closes, every live session closes, and in-flight work is cancelled (§10). Turning it back on while that stop is still running waits for the stop to finish.
- **At quit**, "stop agent server" is the **first** step of the teardown sequence in `beginShutdown`, before the pool disconnects. Agent work does not count in `runningWork()` and never triggers the quit prompt. A call that arrives from the moment the quit starts is refused `CANCELLED` (§10), and the stop uses the quit budgets even when an access-off stop was already running.
- **Test instances** (`ATELIER_USER_DATA_DIR` set) put the socket under their throwaway `userData`, so parallel or leftover instances never collide.

### 4.5 Handshake and sessions

> Amended by [X29](./X29-agent-access-mcp-2026.md) §2 and §3: each session is served in the protocol era the client opens with, and client info comes from each request in the 2026-07-28 era.

- The bridge's first line on the socket is `{"agentToken":"<token>","protocol":1}\n`. Main hashes the token and compares it in constant time against the stored hashes (§5). A `protocol` value main does not support is refused the same way, so a bridge and an app that drifted apart fail loudly instead of mis-speaking. On failure it writes one JSON-RPC error line and closes. On success the rest of the stream belongs to MCP.
- Main runs one MCP `Server` per socket connection, over the SDK's `StdioServerTransport` constructed on the socket's own streams (the SDK supports this for Unix sockets). `maxBufferSize` is set to 1 MiB, so an oversized message closes that session only.
- `initialize.clientInfo` (name and version) is recorded with the token's name on every Agent Read Log row.
- The session's token is re-checked on every tool call, so a revoked token stops a live session at its next call.

## 5. Agent Tokens

### 5.1 Model

A new table `agent_tokens`: `id` (UUID), `name` (user-chosen, e.g. "Claude Code, laptop"), `token_hash` (SHA-256 of a 32-byte random token), `created_at`, `last_used_at`. The plaintext token is never stored.

### 5.2 Actions

- **Add Agent**: name it. Main generates the token and shows it once, in a main-owned dialog, with a **Copy configuration** button.
- **Copy configuration** is a button of that main-owned dialog, so no IPC channel can trigger it. It puts a ready-to-paste client snippet on the clipboard through main's `clipboard.writeText`. The command is the absolute path of the fixed per-user copy of the bridge executable (§15 question 5), there are no args, and `env.LATELIER_AGENT_TOKEN` holds the token. Snippets are offered for Claude Code, Claude Desktop and Cursor. For Claude Code the dialog offers two: **Copy Claude Code command**, first, puts `claude mcp add latelier --scope user -e LATELIER_AGENT_TOKEN=<token> -- <bridge path>` on the clipboard, and **Copy for Claude Code (JSON)** puts the `.mcp.json` form. The server name comes before `-e`, which takes several values. The bridge path is one shell word: bare when it holds only `A-Z a-z 0-9 _ . / -`, otherwise double-quoted with `\ " $ \`` escaped on macOS and Linux (the macOS path holds a space and an apostrophe), and double-quoted as it is on Windows. After a copy, the dialog's note says what to do next (for the command: run it in a terminal, then `claude mcp list`). The token never crosses IPC to the renderer, and the renderer cannot read it back off the clipboard: `electron/security/permissions.ts` denies it `clipboard-read`, and that denial stays a requirement of this spec.
- **Regenerate**: a new token replaces the hash and the old token stops working at once, live sessions included.
- **Revoke**: the row is deleted; live sessions using it close.
- The list shows name, created and last used. It never shows the token.

### 5.3 Logging

No log line, error or Agent Read Log row ever carries a token. `electron/log.ts` redacts the key `token` by field name only, so the handshake parser must never log the raw line or a header-like structure.

## 6. Agent read path

### 6.1 `AgentGate`

A small main-process module in front of the pool, with the same `readDb`/`readClient` shape the services use:

- It checks the three gates (§2) and the session's token on every acquisition.
- It returns the Connection's **agent client** (§6.2), never the user's pooled client, and never calls `MongoPool.connect`.
- It registers each operation's `AbortController` under its Connection id for revocation (§10).

### 6.2 Agent client per shared Connection

- Each shared Open Connection gets a separate `MongoClient`, opened lazily on the first Agent call, from the same URI, credentials and TLS as the pooled client, with `maxPoolSize: 2`, and with `serverSelectionTimeoutMS` and `connectTimeoutMS` each the smaller of the Connection's own setting and 5,000 ms, so opening it, and any later server selection, never waits more than 5 s (the driver's default is 30 s), and a lower limit the user chose is kept. Agent queries never queue behind, or block, the user's own UI, even when the user set `maxPoolSize: 1`. The cost is up to two extra server connections per shared Connection.
- It is closed when the Connection closes or drops, when its flag is turned off, when Agent Access is turned off, and at quit.
- SSH-tunnelled Connections: the connection schema refuses SSH tunnels today (`SSH_UNSUPPORTED_MESSAGE` in `electron/ipc/schemas/connection.ts`), and `MongoPool.openControlClient` refuses them too. When tunnels land, an SSH-tunnelled Connection stays unshareable with Agents until a follow-up spec makes the agent client reuse the tunnel (decided, open question 3). `agentAccess:set-shared` refuses it with a clear message.

### 6.3 No side effects on the user's workspace

The Agent path does not call `QueryService.find`, `AggregationService.run` or `MetaService.sampleSchema` as they are:

- They record to `recent_queries`. Agent reads never appear in the user's recent queries.
- `AggregationService.run` increments the quit-prompt counter, takes its `maxTimeMS` from the user's Query time limit (X01 §4), hard-codes `allowDiskUse: true`, and runs `instrument()` alongside every run. None of that applies to Agents.
- `QueryService.find` loads the whole batch and then throws when it exceeds the byte cap. Agents get a truncated result instead (§9.2).
- `MetaService.sampleSchema` turns every error into an empty sample. Agents get the error.

So the Agent tools use their own small find, count and aggregate functions over `AgentGate`, sharing only the pure helpers (EJSON encoding, write-stage set, error mapping). No agent conditionals are threaded through the UI services.

### 6.4 Load limits

> Amended on 2026-12-10 by §17.9: `distinct` returns at most 1,000 values. Amended on 2026-12-17: the queue holds 16 and a queued call waits at most 15 s; the agent client's open has its own 5 s limit.

| Limit | Value |
| --- | --- |
| `maxTimeMS` on every operation | 10 000 ms |
| `allowDiskUse` | `false` |
| Concurrent Agent operations per Connection | 2 run; up to 16 more wait; beyond that the call fails with `BUSY` at once |
| Wait for a slot | at most 15 000 ms, then the call fails with `BUSY` |
| Opening the agent client | at most 5 000 ms (server selection and the socket connect), then the call fails with `UNREACHABLE` |
| `skip` | at most 10 000 |
| Pipeline | at most 30 stages, at most 64 KiB as JSON |
| Filter, projection, sort | at most 16 KiB each as JSON |
| Result size | 64 KiB of text by default; `find` and `aggregate` take `maxKiB` (1 to 1,024) to raise it to 1 MiB; `explain_find`, `explain_aggregate` and `collection_schema` answer one item and keep 1 MiB (§9.2) |
| `comment` on every command | `"latelier-agent"`, so a DBA can find Agent operations in `currentOp`, the profiler and the slow-query log |

**Order of admission.** A call is admitted in this order: the gates and the token; the Connection's agent client, opened on first use under its 5 s limit and shared by every call that arrives meanwhile; then a slot. The client comes first, so a server that is slow to answer holds no slot. `maxTimeMS` bounds the server-side work of a running call to 10 s; server selection can take up to 5 s on top of that, but only on the call that opens the client. Calls that wait on that shared open are not counted in the queue: when it resolves they take a slot or queue in the order they arrived, and any beyond the 2 + 16 that fit are refused `BUSY` then. A call that is not first in line waits in a queue of 16, each for at most 15 s. A call that finds the queue full fails `BUSY` at once; a call whose wait ran out fails `BUSY` with its own wording (§17.2) and is not run. A parallel batch of ten reads on one Connection therefore all succeed, two at a time. A call waits at most 5 s for the client, then at most 15 s for a slot, then its work runs for at most 10 s.

## 7. What an Agent may run

### 7.1 Find options

`find` accepts `filter`, `projection`, `sort`, `limit` and `skip` only, through a strict zod schema. Everything else (`hint`, `let`, `collation`, `readConcern`, `comment`, `allowDiskUse`, `maxTimeMS`, `batchSize`, `tailable`) is rejected, not ignored.

### 7.2 Pipeline stages

An **allowlist**, checked on every stage, and recursively inside `$facet`, `$lookup.pipeline` and `$unionWith.pipeline`:

`$match`, `$project`, `$addFields`, `$set`, `$unset`, `$group`, `$sort`, `$limit`, `$skip`, `$unwind`, `$count`, `$sortByCount`, `$bucket`, `$bucketAuto`, `$facet`, `$replaceRoot`, `$replaceWith`, `$lookup`, `$graphLookup`, `$unionWith`, `$sample`, `$redact`, `$densify`, `$fill`, `$setWindowFields`, `$geoNear`.

Anything else is refused with `STAGE_NOT_ALLOWED`, naming the stage. That includes `$out`, `$merge`, `$collStats`, `$indexStats`, `$planCacheStats`, `$changeStream`, `$currentOp`, `$listSessions`, `$documents`, `$search` and `$vectorSearch`, and any stage a future server version adds. The existing `writeStages.ts` check stays as a second line.

### 7.3 Server-side JavaScript

`$where`, `$function` and `$accumulator` are refused **anywhere**: filter, projection (find projections accept aggregation expressions), sort, and every stage at any depth. The scan is recursive over keys. The error tells the Agent to use `$expr` instead.

This is about load, not deprecation: MongoDB deprecated these operators in 8.0, and 9.0 brought them back on a WASM engine. They run a JavaScript function per document, which is slow and easy to point at a large collection.

### 7.4 Namespaces

Denied in every tool, for every Agent:

- the databases `admin`, `local` and `config`;
- any collection whose name starts with `system.`.

These names are checked on the tool's own target, on `$lookup.from`, `$graphLookup.from` and `$unionWith.coll` (string form). The object form of `from` (`{ db, coll }`, used by Atlas Data Federation), or any `from` or `coll` that is not a string, is refused outright with `INVALID_INPUT` ("$lookup.from must be a collection name string", naming the stage), and a denied name with `NAMESPACE_DENIED` (§17.2). `$lookup` joins only within the same database (MongoDB documents this for `$lookup`; for `$graphLookup` and `$unionWith` it is to verify), so checking the collection names covers the reachable set.

The same rule filters `list_databases` and `list_collections`, so the Agent is never shown what it cannot read.

## 8. Tools

> Amended by [X29](./X29-agent-access-mcp-2026.md) §4: in the 2026-07-28 era, a call on a shared Connection that is closed can pause and ask the user to open it.
>
> Amended on 2026-12-10 by §17.4 and §17.9: every input field carries a description, results say when a collection does not exist and how to read the next page, `list_connections` says why a Connection's databases are missing, and three tools join: `distinct`, `server_info` and `collection_stats`.
>
> Amended by [X31](./X31-catalog.md) §5: three read tools join, `describe_database`, `describe_collection` and `search_catalog`. They read Notes through `NotesService.effective`, keep every name and Note inside §9.3's envelope, leave out a Note on a §7.4 namespace, and write one Agent Read Log row each. `describe_database` and `search_catalog` keep 64 KiB; `describe_collection` answers one item and keeps 1 MiB, like `collection_schema`; it does not sample a view or a time-series collection, and `describe_database` reads no count for a time-series collection.
>
> Amended by [X31](./X31-catalog.md) §5.4: two tools write, and only app state, never a database: `propose_reference_rule` and `submit_notes`. `submit_notes` carries the same annotation as `propose_reference_rule`: submitting the same Notes again replaces the lines of the same Note Proposal.
>
> Amended by [X28](./X28-agent-proposals.md) §4.4 (Draft): `show_query` is a third tool that writes app state only, a request in main's memory for the user to look at a query, never a database. It carries the same annotation as `propose_reference_rule`, reads no documents and runs nothing.

> Amended by [X32](./X32-app-links.md) §7.1: a client that draws MCP App cards gets one on `propose_reference_rule` and `show_query`, beside the text result, which does not change, and the card's own tool, `open_in_latelier`, which only brings the app forward.

Every tool has a short `title` (also in `annotations.title`, for clients that read only that), and `annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: false }`: a read changes nothing, so repeating it is safe. `propose_reference_rule` keeps its own annotation, `{ readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }` ([X28](./X28-agent-proposals.md) §4): it writes app state, and filing the same pair again returns the same Proposal. Every tool has a strict input schema. The server reports the app's own version as `serverInfo.version`, so a client's log says which L'Atelier it talked to. A tool returns no `outputSchema` and no `structuredContent`: some clients show the model only the structured part of a result and drop the text, which hid the documents themselves (found in a real client).

| Tool | Input | Returns |
| --- | --- | --- |
| `list_connections` | none | Shared Connections: `id`, `name`, `state` (`available` or `unavailable`). For available ones, also their visible databases. Never host, URI, user or Read-Only flag. |
| `list_databases` | `connectionId` | Database names after §7.4. |
| `list_collections` | `connectionId`, `database` | Collection and view names, with their type, after §7.4. |
| `list_indexes` | `connectionId`, `database`, `collection` | Index names, keys and options. No `$indexStats`. |
| `collection_schema` | `connectionId`, `database`, `collection`, `sampleSize?` (default 50, max 200) | Field paths, BSON types per path, and how often each appears in the sample. **No values.** Inferred in main. |
| `find` | target + §7.1 + `maxKiB?` (integer 1 to 1,024, default 64) | Documents (§9). |
| `count` | target + `filter?` | A count. Without a filter, or with an empty one (`{}`), `estimatedDocumentCount`, labelled as an estimate. A `$near` or `$nearSphere` filter, which an aggregation's `$match` refuses, is counted with the `count` command, so `count` takes every filter `find` does. |
| `aggregate` | target + `pipeline` + `maxKiB?` (as `find`) | Documents (§9). A `$limit` is appended. |
| `explain_find` | target + §7.1, without `maxKiB` | The `queryPlanner` plan only. Never `executionStats`, which runs the query. |
| `explain_aggregate` | target + `pipeline` | The same, for a pipeline. |
| `show_query` | target + `kind` (`find` or `aggregate`), then `filter?`, `projection?`, `sort?`, `limit?`, `skip?` for a find or `pipeline` for an aggregate, and `reason?` (at most 500 characters) | Files a request for the user to look at the query in a pre-filled, unrun tab ([X28](./X28-agent-proposals.md) §4.4). Needs a shared Connection, not an open one. Runs nothing and reads no documents. Returns the request id, the names inside §9.3's envelope. |
| `list_proposals` | `connectionId?`, `status?`, `limit?` (default 50, max 200) | The Reference Rule Proposals this Agent filed, newest first: id, Connection, the pair, status, decided date and what the rule was saved for ([X28](./X28-agent-proposals.md) §4.3). Never another Agent's. Reads app state only, so it needs no open Connection. Names inside §9.3's envelope, 64 KiB. |

The server's `instructions` say that results are untrusted data, list the limits in §6.4 and §9.2, and point to `explain_*` to check for a collection scan before a heavy query. Explain is advisory: no tool refuses a query because of its plan.

## 9. Results

### 9.1 Format

Documents are **Relaxed EJSON** (numbers as numbers, dates as `$date` ISO strings, `$oid`, `$numberDecimal` and other type markers kept where JSON cannot carry the type). Relaxed EJSON does not distinguish `Int32`, `Int64` and `Double` for values that fit, which is acceptable for reading. The server instructions say so.

### 9.2 Limits and truncation

- `limit` defaults to 50, at most 200.
- Each response carries at most **64 KiB** of serialised Relaxed EJSON by default, about 16,000 to 22,000 tokens, which fits the 25,000-token ceiling some clients put on a tool result. `find` and `aggregate` take `maxKiB` (an integer from 1 to 1,024, default 64) to raise the budget up to 1 MiB for one call; an Agent asks for more only when it needs it. `distinct`, `list_connections`, `list_databases`, `list_collections`, `list_indexes`, `list_references`, `suggest_references`, `describe_database` and `search_catalog` keep 64 KiB with no option. `explain_find`, `explain_aggregate`, `collection_schema` and `describe_collection` answer one item and keep 1 MiB.
- The cursor is iterated with a byte budget: when the next document would exceed it, iteration stops and the cursor is closed. A single document larger than the budget is replaced by a stub naming its `_id` and size, and the sentence says that a document over the budget (for example "over 64 KiB") was replaced (reading went on), not that it stopped at the size limit.
- Truncation is always explicit: `truncated: true`, `appliedLimits: ["limit" | "bytes"]`, and a sentence saying why it stopped. The sentence is written once, in the note under the metadata line (§9.3). When the size budget cut the answer and `maxKiB` can still be raised, the note ends "Pass maxKiB (at most 1024) to read more in one call."

### 9.3 Untrusted-data envelope

- **Layout.** A result reads, in order: the metadata line, then the note (the sentences the app adds: why it stopped, how to read the next page, that a collection does not exist), then one line saying the content is data, not instructions, then the documents between `<untrusted-data-<nonce>>` and `</untrusted-data-<nonce>>`. Nothing follows the closing tag. The summary comes first because a client may cut a long result from the end, and the cut then takes data and not the line that says what was cut. There is exactly one line that starts with `Returned`.
- **Text content** carries the documents between the tags, with a fresh random nonce per response.
- **Metadata line**: one plain line written by the app, the first line of the result and outside the envelope (`Returned N items. truncated: B. limits: none|limit, bytes. D ms.`, plus `estimate: B.` for a count). `N` is the number of items in the answer: a tool that reads documents to build its answer (`count`, `collection_schema`, `suggest_references`) reports its own items (1 for a count, field paths, candidates), while the Agent Read Log's `doc_count` keeps the documents read. The line carries numbers and fixed words only, never a document value or a name. There is no `structuredContent`, so no client can show unwrapped data in its place or drop the data from the text.
- Database, collection and field names come from the server and can be chosen by whoever controls the data. In text they stay inside the envelope, and each one is cut to 256 characters.

### 9.4 Errors

> Amended on 2026-12-10 by §17.2: the codes `UNREACHABLE` and `INTERNAL`, the server's code name and an app-written hint on `DB_ERROR`, and messages that say what to do next.

Errors are mapped to stable codes (`NOT_SHARED`, `NOT_OPEN`, `ACCESS_OFF`, `NAMESPACE_DENIED`, `STAGE_NOT_ALLOWED`, `JS_NOT_ALLOWED`, `INVALID_INPUT`, `BUSY`, `TIMEOUT`, `CANCELLED`, `UNREACHABLE`, `INTERNAL`, `DB_ERROR`), plus the codes of the tools that write app state: [X28](./X28-agent-proposals.md)'s `PROPOSAL_DECLINED`, `ALREADY_CONFIGURED` and `PROPOSAL_LIMIT`, [X31](./X31-catalog.md)'s `NOTE_HAS_VALUE`, and `show_query`'s `QUERY_DECLINED` and `QUERY_LIMIT` (X28 §4.4). They come with a short message the app wrote, and the message says what the Agent can do next where there is something to do. The driver's own message (`errmsg`) is never forwarded, because it can echo field values, namespaces and hosts.

The text of an error result is one line: `<CODE>: <app message>`. On `DB_ERROR` it is followed by ` (server code <n> <codeName>)` and, when the app knows the code, ` Hint: <hint>`:

- `<n>` is the server's numeric error code.
- `<codeName>` is the server's code name (for example `QueryExceededMemoryLimitNoDiskUseAllowed`), included only when it matches `^[A-Za-z0-9]{1,64}$`; anything else is left out, and the number stands alone.
- The hint is written by the app, chosen from a fixed table keyed by the numeric code (§17.2). A code the table does not know gets no hint. Nothing in the hint comes from the server's reply, with one narrow exception: when the reply says an operator or stage is unknown, and the exact `$name` it names is an object key in the `filter`, `projection`, `sort` or `pipeline` the Agent itself sent, the text names that token (` Unknown operator $gte2.` or ` Unknown stage $macth.`, before the hint). The token is the Agent's own text, never the server's: a token the Agent did not send as a key, a string value such as `"$price"`, and every other part of the reply are not used. §17.2 has the rule.

Which code applies:

- `UNREACHABLE`: the agent client could not reach or log in to the Connection's server: server selection, network and TLS failures, a closed topology, and a MongoDB driver error while the agent client is being opened (an authentication failure included). The Agent Bridge uses the same code, in the same `UNREACHABLE: <message>` form, when it cannot reach L'Atelier itself (§17.15).
- `INTERNAL`: anything thrown that is not a MongoDB driver error and not one the app raised on purpose: a defect in L'Atelier, not the Agent's input. That includes a failure that is not a driver error while the agent client is being opened. Also a call whose Agent Read Log row cannot be written (§11.2).
- `DB_ERROR`: any other MongoDB driver error.

Results stay text-only: codes and hints are in the text line, never in `structuredContent`.

## 10. Revocation and in-flight work

Each of these cancels every Agent operation in flight on the affected Connections, through the `AbortController`s `AgentGate` registered (the driver's `signal` option, as `QueryService` already uses):

| Event | Affects |
| --- | --- |
| Agent Access turned off | every Connection; also closes the listener and every session |
| Shared with Agents turned off | that Connection |
| Connection closes, drops or is deleted | that Connection (via the pool's `status` event) |
| Token revoked or regenerated | that token's sessions |
| App quit | everything, first in the teardown |
| MCP `notifications/cancelled` from the client | that one request (the SDK exposes it as the handler's abort signal) |

The driver (7.7) accepts no abort signal on `listIndexes` or `estimatedDocumentCount`. Those two run to their end after a token revoke or an MCP cancel; revoking or closing the Connection, or turning Agent Access off, still stops them because the agent client is closed. Their result is discarded either way. An edit that changes which server or user a Connection points at (the fields the app already treats as identity) clears its Shared with Agents flag and cancels its in-flight work; the user shares it again through the dialog.

Closing is orderly: the server stops listening, waits for each running `tools/call` to send its answer (up to 3 seconds, 0.5 at quit), then ends each socket with a graceful FIN. A call that Agent Access going off cut short therefore reaches the client as its `ACCESS_OFF` answer before the socket closes, not as a dropped connection. A client that never lets its socket close cannot hold this up: pending sockets (not yet past the handshake) are destroyed at once, and the grace period (2 seconds, 0.5 at quit) starts after the drain, so turning Agent Access off takes at most 5.5 seconds in all (3 + 2, plus 0.5 for the listener's own close once every socket was destroyed) and a quit at most 1.5. After the grace period the server destroys every socket still open, however its session ended, and the stop completes. At quit a call that arrives from the first instant of the quit, drain included, is refused `CANCELLED` unread, and it still writes its Agent Read Log row (§11.1). A quit that comes while Agent Access going off is still stopping cuts what is left of the drain and the grace to the quit budgets (0.5 seconds each, counted from the quit). A switch turned back on waits behind a stop still running, because starts and stops are queued one at a time. A stop that could not finish in time is logged with the error's class (`errName`) only, never its message.

A request the bridge had relayed and the app had not answered when the socket closed (Agent Access turned off, token revoked, app quit) is answered by the bridge with `UNREACHABLE` (§17.15), so the Agent gets an answer where it used to get silence.

After every `await` that returns data, the gates are checked again, **before** serialising. A result that arrives after revocation is discarded, and the call returns `CANCELLED`. No data leaves the app after the user said stop.

## 11. Agent Read Log

### 11.1 Table

> Amended by [X29](./X29-agent-access-mcp-2026.md) §5: `outcome` also takes `INPUT_REQUIRED`, for a call's asking round.
>
> Amended on 2026-12-17: `applied_limits` says why a result was cut (migration `027`).

A new table `agent_read_log` with these columns:

- `id`, `ts`
- `token_id` and `token_name`, the name copied at write time
- `client_name`, `client_version` (from `initialize.clientInfo`)
- `connection_id` and `connection_name`, the name copied at write time
- `database`, `collection`, `tool`
- `request_json`: the filter, projection, sort and pipeline as sent
- `doc_count`, `bytes`, `duration_ms`
- `outcome`: `ok`, or the error code
- `truncated`
- `applied_limits`: `TEXT`, which limits cut the result: `limit` (the row cap), `bytes` (the size cap) or `limit,bytes`, in that order, enforced by a CHECK. NULL means the call was not cut, or the row was written before migration `027`; a legacy cut row has `truncated = 1` and no reason, and the UI says only "cut". `list-calls` and `call-event` return it as `appliedLimits`, an array or null. The Activity result reads it as X30 §19.6 words ("cut at the limit (50)", "cut at 64 KiB"). The Read Log keeps no column of its own in §12: its columns are these.

One row per tool call, including refused ones: a refusal is the most interesting row.

That includes a call the app refused unread because it is quitting (§10): it gets a `CANCELLED` row with no count, and the row is written while the database is still open, since closing it is the last teardown step.

> Amended by [X31](./X31-catalog.md) §2: migration 028 adds `result_summary`, what a `submit_notes` call did per item (each field path with saved, waiting for the user or unchanged, and the Note Proposal's id), sealed by `ColumnCipher` like `request_json`. It is null on every other tool's row and on a refused call. A call's detail reads it back, parsed in main; a summary read opens no sealed column and leaves it null.

### 11.2 Rules

- `request_json` holds literals from the user's data, so it goes through `ColumnCipher` like the filters X21 encrypts in `recent_queries` and `audit_log`. Database and collection names follow the Audit Log's treatment.
- **No foreign key cascade.** Rows survive the deletion of their Connection or token, because the history is the point, and the copied names keep them readable.
- **Retention: 90 days**, the same as the Audit Log, pruned by `MaintenanceService`.
- It is not the Audit Log: [ADR 0002](../docs/adr/0002-audit-log-scope.md) scopes that to writes with undo, and its `op` CHECK constraint is fixed.
- **Fail closed.** The row is written before any data is returned to the Agent, and a call whose row cannot be written returns `INTERNAL` with no data: "L'Atelier could not record this call in its Agent Read Log, so it returned no data. Not caused by your query." A read the user cannot see afterwards does not happen. (Until 2026-12-10 this was `DB_ERROR`, which sent Agents looking for a fault in their query; §17.2.) A tool that writes app state ([X28](./X28-agent-proposals.md), [X31](./X31-catalog.md) §5.4) writes it in the same transaction as its row; when that transaction rolls back, because the write or the row failed, the call is still recorded, on a row of its own with outcome `INTERNAL`, no count and no result summary. Only when that insert fails too is nothing recorded.
- **Error detail** (§17.3): a row that ends in an error also stores the server's numeric code and code name, in plaintext, and the exact error text the Agent received, sealed by `ColumnCipher` like `request_json`.
- `request_json` is capped at 16 KiB, with a truncation marker, so oversized requests (which are refused and still logged) cannot grow the table.

### 11.3 Iteration 1 UI

A count: "N Agent reads this session" in the status-bar indicator and in Settings, plus the last-used time on each token. The viewer is out of scope.

## 12. UI

### 12.1 Settings → Agent Access

- The switch, with the confirmation in §3.1.
- When on: "Agents can connect", the socket path, the read count, and the token list with **Add Agent**, **Regenerate**, **Revoke**.
- **Shared Connections**: every Connection that is Shared with Agents, whether it is open, and a **Stop sharing** button on each. While Agent Access is off the list says that no Agent can reach them. With none shared, it says where to share one from.
- **Next step**: when Agent Access is on and a Connection is shared but there is no Agent Token yet, a line says to add an Agent to get its configuration.
- **Set up Claude Code**: numbered steps for the CLI path: turn Agent Access on, add an Agent and choose **Copy Claude Code command** in the token window, run it in a terminal, check with `claude mcp list` (and `/mcp` inside Claude Code), then share a Connection and ask. It shows the command's shape, built by main with the placeholder `YOUR_TOKEN` in place of the token (`AgentAccessState.claudeCodeCommand`, never a token), says what `--scope user` does, and how to remove it (`claude mcp remove latelier`).
- **Hint**: the `agents.share` feature hint (X06 §4) points new users at the status-bar control.
- Short copy on what Agents can do (read shared, open Connections) and cannot do (write, see credentials, open Connections). It recommends a read-only database user.

### 12.2 Status bar

The status bar carries an **Agents** control whenever a Connection is focused or Agent Access is on. Its visible text is "Agents · N" (the session read count) while Agent Access is on and "Agents off" while it is off. It opens a menu that:

- names the focused Connection and says whether it is Shared with Agents, with the last privilege-check result when it is;
- offers **Share "‹name›" with Agents…** or **Stop sharing "‹name›" with Agents**, naming the Connection so it never reads as sharing the collection on screen. Share is disabled with "Open this Connection first" while the Connection is not open;
- offers **Agent Access settings…**, which opens §12.1.

This is the entry point from a collection or data view: the user never has to leave the workspace to share what they are looking at.

### 12.3 Connections

- **Share with Agents** and **Stop sharing with Agents** actions on a Connection: the connection menu (Switcher and Connections table), the navigator root's context menu, the Server Tab and the status bar (§12.2). Share goes through §3.2's dialog. In the navigator, Share is disabled with "Open this Connection first" while the Connection is not open.
- A shared Connection carries a small marker on its navigator root and Tab Group header while Agent Access is on. Its tooltip gives the last privilege-check result.

## 13. IPC (5-file contract)

Renderer-facing channels. None takes or returns a token. All go through `shared/ipc.ts`, `electron/preload.ts`, a zod schema with `router.register`, and a `registerAgentAccessChannels` call in `electron/main.ts`:

- `agentAccess:get-state` → `{ enabled, socketPath, sessionReadCount, sessionCount, tokens: [{ id, name, createdAt, lastUsedAt }], bridgeInstalled, bridgePath, platformCaveat, privilege }`
- `agentAccess:remove-bridge`: removes the per-user bridge copy; refused while Agent Access is on
- `agentAccess:install-bridge`: copies the bundled bridge to the per-user path again and answers with the state, whose `bridgeError` says why the copy is missing (X30 §7)
- `agentAccess:request-enable` (main dialog), `agentAccess:disable`
- `agentAccess:set-shared` `{ connectionId, shared }`: on `true`, main runs §3.3 and its dialog
- `agentAccess:add-token` `{ name }`, `agentAccess:regenerate-token` `{ id }`: the token is shown and copied in main-owned UI only
- `agentAccess:revoke-token` `{ id }`
- `agentAccess:state-event` (push): the same state object

No channel carries a secret from the renderer, so the `SECRET_INPUT` allowlist is unchanged. The `ipc-channel-auditor` agent confirms this.

> Amended by [X31](./X31-catalog.md) §9: `agentAccess:set-note-trust` `{ tokenId, allow }` turns "Save Notes without asking" on, after main's own dialog, or off without one, and is the only channel that sets it. `agentAccess:get-state` gives each token `saveNotesUnreviewed` and `unreviewedNoteCount`.

## 14. Alternatives considered

- **Embed or wrap the official MongoDB MCP server.**
  - **As a child process:** it wants a connection string, which would take credentials out of main (against ADR 0014). It would also open its own clients, and SSH, TLS and auth options would have to be rebuilt.
  - **As a library in main:** possible, since its v3 packages accept an existing `MongoClient`. But it brings a large dependency tree (mongosh service provider, Atlas client, telemetry) into the signed bundle, behind an embedding API reshaped in v3. It would also give their tools the app's raw writable client instead of a read path the app controls. The token, lifecycle and connection-mapping work, which is most of the effort, would still be ours.
  - **Its patterns are copied:** untrusted-data envelope, explicit truncation, server-side-JS refusal, result limits.
- **Streamable HTTP on `127.0.0.1` with a bearer token.**
  - It needs a port, which another local process can squat while the app is closed to collect tokens.
  - It needs Origin/Host checks against DNS rebinding.
  - Claude Desktop's remote connectors are reportedly reached from Anthropic's side and could not reach a loopback address, so a stdio bridge would likely be needed anyway (not verified, and not needed to reject HTTP).
  - The socket plus bridge removes all three problems.
- **`ELECTRON_RUN_AS_NODE` script as the bridge.** Blocked by the `runAsNode` fuse, which stays off.
- **The app's own Electron binary with `--agent-stdio`.** Spiked and measured (§4.2): about 185 ms to first byte, about 214 MB RSS across three processes per Agent client session, and a brief Foreground state at launch, so a Dock flash is likely each time a client starts the bridge. It would also force the main entry to become a dispatcher so the bridge runs before the SQLite and logger imports and before the single-instance lock. Rejected.
- **A helper `.app` with `LSUIElement`.** Would remove the macOS Dock flash but is macOS-only, still boots Electron, and electron-builder has no clean support for it. Not tried.
- **A Node single-executable bridge.** Keeps the repository to one language but embeds a Node runtime, roughly 60 to 100 MB per bridge. Rejected for size.
- **The user's pooled client for Agent queries.** Simpler, but at `maxPoolSize: 1` every Agent query would block the user's UI for up to 10 s.
- **A stage denylist.** Every stage a server version adds would be allowed by default.
- **Following the Focused Tab instead of a share flag.** Switching tabs would change what an Agent can reach in the middle of its task.
- **Logging Agent reads in the Audit Log.** Its scope is writes with undo (ADR 0002), and its `op` CHECK cannot be widened in place.

## 15. Open questions

None block implementation. Each was decided before it started:

1. **Resolved: bridge start-up.** The Electron binary measured too slow and too heavy and flashes in the Dock, so the bridge is a separate Rust executable (§4.2, §14). The Unix spike is done; the Windows named-pipe client, cross-compilation for every shipped target, and signing are still to build.
2. **Resolved: Windows pipe ACL.** Node's `net` cannot set an owner-only DACL, so Windows ships with the token as the only protection against other local users, a random pipe-name suffix kept in a user-only file, and a plain statement of this in the UI (§4.3). A native ACL helper is a later follow-up, and adding one needs its own decision because the repository has one native dependency today.
3. **Resolved: SSH-tunnelled Connections.** They cannot be shared with Agents. A follow-up spec makes the agent client reuse the tunnel when tunnels land (§6.2).
4. **Resolved: stage allowlist review.** Checked against the MongoDB manual:
   - The oldest server the app supports is 4.4: driver 7.6 and later (the app uses `^7.7`) dropped 4.2. Every allowlisted stage except `$setWindowFields` (5.0), `$densify` and `$fill` (5.1) exists on 4.4. On an older server those three fail with the server's own unknown-stage error, which §9.4 maps to an app-written message. No stage needs removing.
   - Every allowlisted stage is read-only. The stages that write or expose server state (`$out`, `$merge`, `$collStats`, `$indexStats`, `$planCacheStats`, `$currentOp`, `$listSessions`) stay refused.
   - `$graphLookup.from` must be in the same database as the other collections the operation uses (documented). `$unionWith.coll` takes a collection or view name with no database part, so the string form resolves in the current database by construction, and the object form stays refused (§7.4). Add a test that an object-form `coll` and `from` are refused.
5. **Resolved: stable bridge path.** The app copies the bridge to a fixed per-user location and the snippet points there: `latelier-agent-bridge` in `~/Library/Application Support/L'Atelier/bin/` on macOS and `~/.local/share/L'Atelier/bin/` on Linux, `%LOCALAPPDATA%\L'Atelier\bin\latelier-agent-bridge.exe` on Windows. Main copies it on enabling Agent Access and on each launch when the bundled file's size or SHA-256 differs from the copy, writes through a temporary file and renames it in place, and keeps the executable bit. On macOS the copy keeps the bundled signature (copying does not invalidate it) and a release-workflow step verifies this. The path never changes across updates, moves of the app, or AppImage mounts. Disabling Agent Access leaves the copy in place; uninstalling the app does not remove it, and Settings offers a "Remove bridge" action.

## Acceptance criteria

- With Agent Access off, nothing listens, and the bridge prints its stderr message and waits for the app (§17.15); it exits 3 only when the client closes its input before the app was ever reached.
- The bridge is a std-only Rust executable that is built for every shipped target, present in every package, signed on macOS and unsigned on Windows (where the app itself is unsigned) (on macOS, Developer ID signed with the hardened runtime inside the app bundle so it is covered by the app's notarization, checked by a release-workflow step such as `codesign --verify --strict` on the built bridge before upload, in the style of `scripts/verify-fuses.mjs`), never logs the token, and rejects a token with characters outside `A-Z a-z 0-9 - _`. The handshake carries `protocol: 1` and an unsupported protocol is refused.
- Agent Access can only be turned on through main's dialog. Writing its `app_state` key from the renderer is refused.
- Shared with Agents can only be set through `agentAccess:set-shared` and its dialog. A `shareWithAgents` key sent to `conn:create` or `conn:update` is stripped and leaves the stored flag unchanged. Duplicate, Export, Import and Family Export never carry it.
- The share dialog shows the privilege result in each of the four §3.3 cases. No authenticated user and a failed check never read as a pass.
- An Agent reaches a Connection only when all three gates hold. A shared Dormant or closed Connection is listed as `unavailable` and is never connected by an Agent call.
- Agent calls use the agent client, never the user's pool. They write nothing to `recent_queries` and do not count in `runningWork()`.
- Every stage outside §7.2 is refused at any depth. `$where`, `$function` and `$accumulator` are refused in filter, projection, sort and pipeline. §7.4 namespaces are refused as targets and as `$lookup`/`$graphLookup`/`$unionWith` sources, and are absent from listings.
- Find options outside §7.1 are rejected.
- Results respect the limits and the byte budget, and truncation is always explicit. Documents appear only inside the nonce envelope in the text content; results carry no `structuredContent`, and the metadata line outside the envelope holds no document value or name.
- Driver error messages never reach the Agent.
- Each event in §10 cancels the affected in-flight operations. A result arriving after revocation is discarded.
- Tokens are stored as hashes only, shown once, and never cross IPC to the renderer. Revoke and Regenerate stop live sessions at their next call.
- Every tool call, refused ones included, writes one Agent Read Log row before any data is returned, and a call whose row cannot be written returns no data. `request_json` is encrypted and capped at 16 KiB, and rows survive Connection and token deletion. They are pruned after 90 days.
- The renderer is still denied `clipboard-read`.
- On macOS and Linux the socket's directory is `0700` and the socket `0600`, with the short-path fallback when needed.
- Every operation carries `comment: "latelier-agent"`, `maxTimeMS: 10000` and, where the command takes it, `allowDiskUse: false`. The per-Connection concurrency cap returns `BUSY` beyond the queue.
- The new pure modules (stage and namespace validation, JS-operator scan, schema inference, byte-budgeted encoding, gate logic) are in `stryker.config.json`'s `mutate` list at 90% or higher.

## Test cases

**Unit**

- `agent-pipeline-guard.spec.ts`:
  - each allowlisted stage passes and each listed refused stage fails;
  - an unknown `$future` stage fails;
  - the same rules apply nested inside `$facet`, `$lookup.pipeline` and `$unionWith.pipeline`, three levels deep.
- `agent-pipeline-guard.property.spec.ts` (fast-check): for any generated pipeline that contains a refused stage or a JS operator at any depth, the guard refuses it; for any pipeline built only from allowlisted stages with operator-free bodies, it accepts it.
- `agent-namespace-guard.spec.ts`:
  - `admin`, `local`, `config` and `system.*` refused as targets and in every cross-collection form;
  - object-form `from` refused;
  - names cut at 256 characters.
- `agent-find-options.spec.ts`: every disallowed option is rejected.
- `agent-schema-infer.spec.ts`: paths, types and frequencies for nested documents and arrays, with no value from any document in the output.
- `agent-result-budget.spec.ts`:
  - stops at the byte budget with `appliedLimits: ["bytes"]`;
  - an oversize single document becomes a stub;
  - the limit path sets `["limit"]`.
- `agent-envelope.spec.ts`: a fresh nonce per response, and a document containing a closing tag with a guessed nonce does not close the envelope.
- `agent-error-map.spec.ts`: driver errors whose message carries a value, namespace or host map to codes with app-written messages only.
- `agent-token.spec.ts`: hash and constant-time compare; the handshake parser never logs its input.

**Integration** (real SQLite, `mongodb-memory-server`)

- `agent-gate.spec.ts`:
  - each gate off refuses;
  - a Dormant shared Connection is never connected;
  - a Connection closed mid-query cancels it and discards the result;
  - turning off sharing, Agent Access or the token mid-query does the same.
- `agent-tools.spec.ts`:
  - each tool end to end through an in-process MCP client over a socket pair;
  - nothing lands in `recent_queries`;
  - the concurrency cap returns `BUSY`;
  - `comment`, `maxTimeMS` and, where the command takes it, `allowDiskUse: false` appear on every command the driver sends, observed through the driver's command monitoring (the server's `currentOp` is not used: the operations are too short to catch reliably).
- `agent-privilege-check.spec.ts`: read-only user, readWrite user and auth-off server, each giving its §3.3 result.
- `agent-read-log.spec.ts`:
  - one row per call, including refusals;
  - a failing insert makes the call return `INTERNAL` with no documents;
  - `request_json` is encrypted at rest and capped at 16 KiB;
  - rows survive Connection deletion;
  - retention prunes at 90 days.
- `connection-export-format.spec.ts`, extended: an exported shared Connection carries no share field, and the imported one is unshared.
- `agent-access-handlers.spec.ts`: each channel's validation, and a `shareWithAgents` key sent to `conn:create` and `conn:update` being stripped, leaving the stored flag unchanged.

**Component** (mocked `window.atelier`)

- `settings-agent-access.spec.tsx`: off and on states, token list, and that no token ever appears in rendered output.
- `share-with-agents.spec.tsx`: the marker shows only while Agent Access is on, and its tooltip shows the last privilege result.
- The status indicator test (hidden when off, shows the count, click opens Settings) was dropped with the status bar of §12.2, which X30 replaces.
- `agents-share-hint.spec.tsx`: the hint shows on a collection tab of an open Connection while Agent Access is off and nothing is shared, sits above the status-bar control, opens Settings from Set up, and stays hidden otherwise.
- `agent-snippets.spec.ts`: the Claude Code command's exact text, and that a real `/bin/sh` reads the quoted bridge path back as one word for paths with spaces, apostrophes and shell metacharacters.
- `agent-share-entry-points.spec.tsx`: the Claude Code setup steps, and the status-bar control shows "Agents off" for a focused Connection, shares or stops sharing it by name, disables Share while it is not open, and opens Settings; the navigator root menu offers Share (disabled while not open) and Stop sharing; Settings lists the shared Connections with their open state and a Stop sharing button, and shows the next step only while something is shared and no Agent exists.
- `agent-privilege-check.spec.ts` (sharing while off): one "Turn on and share" dialog does both on confirm and neither on cancel; a closed Connection is asked to be opened first; a Connection changed while the dialog was open is neither shared nor leaves Agent Access on.

**E2E**

- Turn on Agent Access, share a Connection, add an Agent, then start the built bridge executable with the token (and `LATELIER_AGENT_SOCKET` for the throwaway `userData`) as a child process from the test:
  - `list_connections` lists the shared Connection;
  - `find` returns documents;
  - stopping the share makes the next call fail with `NOT_SHARED`.
- Bridge with Agent Access off and the client's input closed exits 3 with its stderr message (with the input open it waits and answers `UNREACHABLE`); with no token it exits 2; with a token the app refuses it exits 4.
- A bridge speaking an unsupported `protocol` is refused.

**Manual**

- Configure Claude Code, Claude Desktop and Cursor with the copied snippet against a signed build. Ask each for a count and a find on a shared Connection. Confirm no Dock icon appears on macOS, that the bridge is signed and notarized in the packaged build, and that the configured path still works after an auto-update.

## Definition of done

All eight gates in `CLAUDE.md` § Definition of done apply. This is code, a migration, build config and IPC. The bridge crate adds `cargo test` and `cargo clippy` runs to the build script; they do not replace any gate.

## 16. Amendment — sessions, Connection requests, the log as a source, relation tools

> **Implemented.** Agreed on 2026-11-27 with the Agents mode design ([X30](./X30-agents-mode.md)). It supersedes §4.5's handshake line, §5.2's token window, §11.3, and the Scope bullets "A viewer for the Agent Read Log" (out) and "a status-bar Agents control … share actions on the navigator root" (in). Everything else in §1–§15 stands. The rule that an Agent never writes is unchanged: nothing here lets an Agent change a database, and app-state changes an Agent can ask for are [X28](./X28-agent-proposals.md)'s.

### 16.1 Why

The user could not tell which Agent did what. A session existed only in main's memory (`AgentSessionIdentity.sessionId`), so two Claude Code windows on the same token were indistinguishable, and once a session ended its calls could not be grouped again. A refused call on a shared Connection that was not open reached the user only if the Agent thought to say so in its chat. And the log X27 recorded so carefully could not be read. This section adds what main needs for [X30](./X30-agents-mode.md) to show all three.

### 16.2 Agent sessions

> Amended on 2026-12-10 by §17.6: each session row also stores its call, refusal and failure counts and its last call time.

A new append-only migration (the next free number; this section is built before [X28](./X28-agent-proposals.md), whose table refers to sessions) adds:

- A table `agent_sessions`:
  - `id` (the UUID `AgentServer.accept` already mints), `token_id`, `token_name` (copied at write time, as in the log);
  - `client_name`, `client_version`: null until a request carries client info, then written once, cut as today by `cutClientInfo`. In the legacy era that is `initialize`; in the 2026-07-28 era it is the first request whose envelope carries `clientInfo` ([X29 §3](./X29-agent-access-mcp-2026.md)). Read Log rows keep recording each call's own client info, as X29 §3 says;
  - `folder` (§16.3), a `BLOB` sealed by `ColumnCipher`, nullable;
  - `started_at`, `ended_at` (null while live);
  - `end_reason TEXT CHECK (end_reason IN ('client-closed','user-ended','token-revoked','access-off','app-quit','unknown'))`, null while live.
- A nullable `session_id TEXT` on `agent_read_log`. Rows written before the migration keep null.

Rules:

- **No foreign keys**, like the log: a session row outlives its token.
- **When the row is written.** At the moment [X29 §2](./X29-agent-access-mcp-2026.md) counts a session: its first request other than `server/discover`, before that request is handled. A discovery-only probe session therefore never gets a row, as it never shows in presence.
- **Fail closed.** If the row cannot be written, main answers that first request with a distinct JSON-RPC error (`-32003`, "L'Atelier could not record this session") and closes the socket. The code sits in the implementation range X29 §6 names. The bridge prints "L'Atelier could not start this session; see its log" and exits 4. The token-refused message would send the user off to regenerate a token that is fine.
- **How the bridge recognizes it.** It cannot rely on the first-line check `-32001` and `-32002` get (`ReplyTap` in `bridge/src/relay.rs` runs both checks). When the client sent `server/discover` first ([X29 §2](./X29-agent-access-mcp-2026.md)), the discovery reply was the first line and the failure comes later on the same socket. So:
  - Main does not send this reply through the SDK transport. It writes one fixed line directly to the socket, with `error` as the first key and the failed request's `id` last: `{"error":{"code":-32003,"message":"L'Atelier could not record this session"},"jsonrpc":"2.0","id":<id>}\n`. Then it ends the socket.
  - The bridge checks the start of every line it relays from the app for the exact prefix `{"error":{"code":-32003,`, not only the first line. It holds at most those 24 bytes of each line and forwards everything unchanged. On a match it records the verdict, and when the socket ends it prints the message and exits 4.
  - The SDK writes every message as `JSON.stringify(message) + "\n"`, and JSON never contains a raw newline, so every line start is the start of a message. A database value that spells out the prefix is always inside a message, JSON-escaped, and never at a line start. No SDK reply uses `-32003`.
  - A bridge still speaking protocol 1 does not know the prefix. It forwards the error to the client and ends as a normal close. The reason is in the app log.
- `ended_at` and `end_reason` are written when the session closes. A row still open at launch (the app crashed or was killed) is closed at launch with `ended_at` = the launch time and `end_reason` = `unknown`.
- Every Agent Read Log row written inside a session carries its `session_id`. Rows are only written by tool calls, so in practice that is every new row; a refused handshake goes to the app log, not to the Agent Read Log.
- **Retention**: a session whose `ended_at` is more than 90 days old is deleted by `MaintenanceService` in the same pass that prunes the log. A live session is never pruned.

### 16.3 The folder an Agent works in

The best way to tell two sessions of one client apart is the folder the client was started in (`~/Projects/shop-api` against `~/Projects/admin`). The client does not send it, but it launches the bridge with that folder as its working directory in the common case.

- **Handshake protocol 2.** The bridge's first line becomes `{"agentToken":"<token>","protocol":2,"folder":"<cwd>"}\n`. `folder` is the bridge process's working directory as the OS reports it, cut by the bridge to 1,024 bytes at a character boundary, and omitted when the OS cannot report it. Main accepts `protocol` 1 and 2: a bridge process started before an app update keeps speaking 1 until its client restarts it, and its session has no folder. `HANDSHAKE_MAX_BYTES` goes from 512 to 4,096 so an escaped 1,024-byte folder fits; the line is still refused past it.
- **Reported, not proven.** The bridge runs as the user, and anything running as the user can start a bridge with any working directory. The folder is display-only: no decision reads it, and the UI labels it "reported by the bridge". Some clients start their MCP servers from their own install folder or from `/`; the folder is then shown as it is, without meaning, and a manual check (§16.11) is to record what each supported client actually does. That check has not been done yet: the working folder that Claude Code (CLI and desktop), Claude Desktop and Cursor give the bridge has not been verified by hand.
- **Stored sealed.** The path names the OS user and the user's projects, so it goes through `ColumnCipher` like `request_json`. Main strips control characters, cuts it to 1,024 characters, and sends the renderer a display form with the user's home directory replaced by `~`. The renderer never receives the raw path.

### 16.4 Live state

> Amended on 2026-12-10 by §17.5: `refusedCount` counts refusals only, and `failedCount` joins it for runtime failures.

`AgentAccessState` gains:

- `sessions: AgentSessionInfo[]`, the live sessions: `id`, `tokenId`, `tokenName`, `clientName`, `clientVersion`, `folder` (display form or null), `startedAt`, `callCount`, `refusedCount`, `lastCallAt`. An `INPUT_REQUIRED` row ([X29 §5](./X29-agent-access-mcp-2026.md)) counts as neither a call nor a refusal, so a paused call counts once, as X29 counts reads.
- `connectionRequests: AgentConnectionRequest[]` (§16.6).

`sessionCount` stays and equals `sessions.length`. Because a call changes counts, `agentAccess:state-event` is coalesced to at most four pushes a second; a session opening or closing, and a new Connection request, push at once.

### 16.5 Reading the log

> Amended on 2026-12-10 by §17.5 and §17.7: `outcome` also takes `failed`, `list-calls` gains `since` and `fields`, `list-sessions` gains a sort, filters and a cursor keyed by the sort, and four channels join: `get-session`, `session-reached`, `list-call-facets` and `clear-sessions`.

This lifts §11.3's "the viewer is out of scope". The renderer reads the log through main; it still never reads SQLite or decrypts anything.

- `agentAccess:list-calls` `{ sessionId?, tokenId?, connectionId?, database?, collection?, tool?, outcome: 'all' | 'ok' | 'refused', before?: { ts, id }, limit }`, `limit` at most 200, newest first, keyset-paged on `(ts, id)`. Each row carries the log's columns, `request` (the decrypted `request_json` text, or null) and `requestTruncated`. `request` is decrypted in main for this call only.
- `agentAccess:list-sessions` `{ tokenId?, includeEnded, before?: { startedAt, id }, limit }`, `limit` at most 200, ordered by `started_at` then `id`, both descending, and keyset-paged on that pair, so a token with any number of sessions can be read to the end: session rows with the folder in display form and per-session call and refusal counts. An open row the running app no longer holds, because its end could not be written, is left out until the next launch closes it as `unknown`; such a page can come back shorter than `limit` before the end, so a reader pages on until an empty page.
- `agentAccess:call-event` (push): one summary per new log row, carrying no `request`, so a page showing Activity can append it live.

Everything these return that came from an Agent or from the data (database, collection, tool arguments, client name, folder) is untrusted text. The renderer shows it as text only, never as markup or a link.

§6.3 still holds as stored data: Agent calls are never written to `recent_queries`. A view may list Agent calls beside the user's own history, read from this channel and labelled as an Agent's ([X30 §9](./X30-agents-mode.md)).

### 16.6 Connection requests

When an Agent asks for a shared Connection that is not open, the call either pauses and asks the user, in the Agent's host, to open it ([X29 §4](./X29-agent-access-mcp-2026.md): an `INPUT_REQUIRED` row), or is refused `NOT_OPEN` (§2) for a client that cannot be asked. Both rows carry the Connection's id and name, filled from the repository. Main turns either into a **Connection request** the user can act on in L'Atelier.

The two fit together: X29's question tells the user to open the Connection in L'Atelier and then accept, and the request puts an **Open** button there. It is not X29 §7's rejected alternative: nothing opens a dialog or a window, and nothing opens a Connection on the Agent's request; the user clicks.

- Main keeps the requests in memory, one per (session, Connection): `{ sessionId, tokenName, clientName, folder, connectionId, connectionName, firstAt, lastAt, count, lastTool, database, collection, lastOutcome }`. `folder` is the session's folder in display form (§16.3), or null. `lastOutcome` is `waiting` while the last call is paused in the Agent's host on X29's question, and `refused` once a call was refused `NOT_OPEN`, so [X30](./X30-agents-mode.md) can say which. A further refusal on the same pair updates `lastAt`, `count`, the tool, the target and `lastOutcome`, and never makes a second request. `count` counts calls: a paused call's retry, refused after its `INPUT_REQUIRED` row, is the same call and moves `lastOutcome` to `refused` without adding to it.
- **Only `NOT_OPEN` and `INPUT_REQUIRED` make a request.** `NOT_SHARED` never does: an unknown id reads as not shared (`AgentGate.checkConnection`), so a request built on it would let text the Agent read point a "share this?" prompt at any Connection id it guessed. A Connection an Agent can name has been shared already, and §2 lists it as `unavailable`.
- A request ends when its Connection opens, when the user dismisses it (`agentAccess:dismiss-request` `{ sessionId, connectionId }`), when its session ends, when the Connection is unshared or deleted, or 30 minutes after its `lastAt`. Requests are not persisted.
- **A dismissal holds for the session.** After the user dismisses a (session, Connection) pair, further `NOT_OPEN` or `INPUT_REQUIRED` rows on it make no new request for the rest of that session, so an Agent steered by its data cannot keep asking the user to open a Connection. The refusals are still logged.
- **An open clears the marks.** When a Connection becomes open, every session's dismissal and host decline for it are forgotten, so the user's earlier no (which answered a question about a closed Connection) does not outlive the Connection having been open: if it is closed again, a later `NOT_OPEN` raises a new request and asks once more. A decline with no open in between stays quiet.
- **The Agent never opens anything.** The renderer's Open button runs the user's ordinary connect action. §1's "letting an Agent open, wake or connect a Connection" stays out of scope: the Agent asks, and a person clicks.
- The `NOT_OPEN` message to the Agent depends on whether the user has already said no:
  - By default it is "This Connection is not open. L'Atelier has asked the user to open it. Call list_connections to see when its state is \"available\", or ask the user to tell you when it is open. The user can open it from latelier://connection/<id>." The last sentence is the Connection's app link ([X32](./X32-app-links.md) §7), built from the app's own id; it is left out for an id that is not one.
  - On the retry of an accepted question whose Connection is still connecting, it is "This Connection is still opening. Call the tool again in a few seconds." The call does not wait.
  - Once the user has dismissed the request for that (session, Connection) pair, or declined or cancelled X29's question (the pair is then remembered for the session, so no later call asks again, and the request stays on screen), it is "The Connection is shared but not open, and the user chose not to open it now. Do not retry unless the user asks you to." Without this, an Agent told to try again would keep making calls the user has already turned down.

  X29 §4.2's question is unchanged.

### 16.7 Relation tools

Two tools join §8's ten. Both are read-only (`readOnlyHint: true`), pass the three gates, are logged like any call, and keep their names inside the §9.3 envelope, cut to 256 characters.

| Tool | Input | Returns |
| --- | --- | --- |
| `list_references` | `connectionId`, `database?`, `collection?` | The Connection's effective Reference Rules ([X05](./X05-document-references.md), [X23](./X23-connection-families.md)): source database, collection and field, target database, collection and field, and whether the rule is enabled. A rule with either end in a §7.4 namespace is left out. No Mongo call. |
| `suggest_references` | `connectionId`, `database`, `collection`, `sampleSize?` (default 25, as X05 §5 samples; max 200) | Candidate rules: `sourceField`, `targetDb`, `targetCollection`, `targetField`, `alreadyConfigured`. Candidates whose target is a §7.4 namespace are dropped. |

`suggest_references` does **not** call `ReferenceRulesService.autodetect`. That method takes its handle from `MongoPool.readDb`, which connects a closed Connection on demand and so would let an Agent wake one (§2). X05 §5's heuristic is already partly pure (`detectCandidateFieldsFromDocs`); the matching of candidate stems against the collection list is split out the same way, and both paths share it. The Agent path samples through `AgentGate`'s agent client with §6.4's limits and `comment`, and returns errors as §9.4 codes.

The server's `instructions` mention both tools: check `list_references` before sampling to find a relation, and propose a missing rule with [X28](./X28-agent-proposals.md)'s tool rather than describing it in chat.

### 16.8 Copying a client's setup

This replaces §5.2's token window (a native message box with five copy buttons that closed on every press). The token still never reaches the renderer.

- `agentAccess:connect-client` `{ name, client }` (`client` is a `SnippetClient`): main shows a one-question native confirm: "Copy the setup for {client}? It contains a new Agent Token named “{name}”. Paste it into {client} straight away." On confirm, main creates the token, builds the snippet with `configSnippet`, writes it with `clipboard.writeText`, and returns `{ tokenId, copiedAt }`. Cancel returns `{ cancelled: true }` and creates nothing.
- `agentAccess:copy-setup` `{ id, client }` for an existing Agent: the confirm asks "Copy the {client} setup for “{name}”?", says "It contains this Agent's token. Anything that can read your clipboard can use it until you revoke or regenerate it.", and says the token will be **regenerated** and how many of the Agent's live sessions will end (§5.2). Its buttons are Cancel and Copy setup. On confirm, main regenerates and copies the same way. A token cannot be copied without being regenerated, because it is never stored.
- **The server name.** `claude mcp add` fails when the name already exists in its scope ("MCP server {name} already exists in {scope} config"), so every Agent cannot be `latelier`. A name is fixed per Agent at its first copy and never changes, so a setup already pasted keeps matching what the app says to check or remove: main stores `{ tokenId: name }` in `app_state` (main-only) and drops the entry when the token is revoked. An Agent with no stored name takes `latelier` when no live Agent holds it, and otherwise `latelier-<slug>`, the slug being its name lowercased, each run of characters outside `a-z0-9` folded to one `-`, trimmed of `-` and cut to 40 characters (the first eight characters of its id when nothing is left), with `-2`, `-3` and so on past every name a live Agent holds. An existing install with nothing stored resolves its oldest Agent to `latelier`. A name is only letters, digits, `-` and `_`. The command and the JSON `mcpServers` key both use it. `AgentAccessState.agentSetups` carries each Agent's stored or would-be name with its setups, and `newAgentSetup` the same for an Agent not yet created. The paste instructions for Claude Code (command) say how to check (`claude mcp list`), remove (`claude mcp remove {name} --scope user`) and diagnose (`--doctor`) it.
- A failed clipboard write fails the call. After `connect-client` the new token is deleted, since nobody holds it. After `copy-setup` the old token is already gone and its sessions ended, so the error says to copy the setup again.
- Main resolves the call only after the clipboard write returns, so the renderer reports "copied" only when it is true.
- **Clearing.** Five minutes after a copy, and at quit, main reads the clipboard and clears it only if it still holds exactly the text main wrote. Anything the user copied since is left alone.
- `agentAccess:add-token` and `agentAccess:regenerate-token`, and the message box behind them, are removed. `agentAccess:revoke-token` stays.

### 16.9 IPC

Added, through the 5-file contract and `registerAgentAccessChannels`: `agentAccess:list-calls`, `agentAccess:list-sessions`, `agentAccess:call-event` (push), `agentAccess:end-session`, `agentAccess:dismiss-request`, `agentAccess:connect-client`, `agentAccess:copy-setup`, and [X30 §13](./X30-agents-mode.md)'s `agentAccess:rename-token`. `agentAccess:get-state` and `agentAccess:state-event` carry §16.4's fields. Removed: `agentAccess:add-token`, `agentAccess:regenerate-token`. [X31 §9](./X31-catalog.md)'s `agentAccess:set-note-trust` joins them. No channel carries a secret from the renderer, and none returns a token, so the `SECRET_INPUT` allowlist is unchanged.

### 16.10 Acceptance criteria

- Every session writes an `agent_sessions` row on its first request other than `server/discover`, before handling it; a discovery-only probe writes none. A session whose row cannot be written is refused with its own message, and the bridge exits 4 with that message even when a `server/discover` reply came first on the socket. Every log row written inside a session carries its session id.
- Closing a session records `ended_at` and the right `end_reason`. A session left open by a crash is closed at the next launch with `unknown`.
- Ended sessions older than 90 days are pruned with the log. Live sessions never are.
- The bridge sends `protocol: 2` with its working folder, cut to 1,024 bytes. Main accepts protocols 1 and 2 and refuses any other. A line over 4,096 bytes is refused.
- The folder is stored sealed, and the renderer receives it only in display form, with `~` for the home directory and no control characters.
- `agentAccess:list-calls` filters by session, token, Connection, namespace, tool and outcome, pages by `(ts, id)` without gaps or repeats, and caps `limit` at 200. `agentAccess:list-sessions` pages the same way on `(started_at, id)`.
- A `NOT_OPEN` refusal or an `INPUT_REQUIRED` asking round makes one Connection request per session and Connection. A `NOT_SHARED` refusal never makes one. A request ends on open, dismiss, session end, unshare, delete, or 30 minutes of quiet, and a dismissed pair makes no new request in that session. Until the user dismisses the request or declines or cancels the question, the Agent is told to try again once the Connection is open. After any of these, it is told not to retry unless the user asks.
- No Agent call ever connects a Connection.
- `list_references` returns the effective rules without the §7.4 namespaces. `suggest_references` samples only through the agent client, never connects a closed Connection, and returns errors as codes instead of an empty list.
- `connect-client` and `copy-setup` create or regenerate a token only after main's confirm, write it only to the clipboard, and resolve only after the write. Cancel changes nothing. The clipboard is cleared after five minutes and at quit only if it still holds what main wrote.
- The renderer is still denied `clipboard-read`, and no channel returns a token.

### 16.11 Test cases

**Unit**

- `agent-token.spec.ts` (the handshake parser's spec): protocol 1 without a folder and protocol 2 with one are accepted; protocol 3 is refused; a 4,097-byte line is refused. A folder with control characters is cleaned: `agent-folder-display.spec.ts`.
- `agent-folder-display.spec.ts`: the home directory becomes `~` on each platform's path form; a path outside home is shown as it is; the cut happens at a character boundary.
- `agent-connection-requests.spec.ts`: one request per (session, Connection), from a `NOT_OPEN` row or an `INPUT_REQUIRED` row; a paused call's two rows make one request; a repeat bumps `count`; `NOT_SHARED` makes none; each ending condition removes it; after a dismissal the same pair makes none for that session; a pair declined in the Agent's host is remembered for the session while its request stays and keeps counting, and two pairs declined by one session are both remembered; the 30-minute expiry uses an injected clock.
- `reference-candidates.spec.ts`: the split-out stem matching gives the same candidates `autodetect` gave on the existing fixtures.
- `bridge` crate (`cargo test`): the handshake line carries protocol 2 and the folder, cut at a character boundary, and omits it when the working directory cannot be read. A `-32003` line prints the could-not-record message and exits 4 in each of these cases:
  - it is the first line;
  - it comes after a `server/discover` reply on the same socket;
  - it comes after a discovery reply longer than the 1,024 bytes the first-line check inspects;
  - its prefix is split across writes.

  A reply whose JSON-escaped value contains `{\"error\":{\"code\":-32003,` is not a refusal, and neither is any `-32003` that does not start a line.

**Integration**

- `agent-sessions.spec.ts`: rows written on the first non-discovery request in both eras, and none for a discovery-only probe; client info from `initialize` or the first envelope carrying it; rows closed; the session-row write failing refuses the session with the fixed `-32003` line, both as the first request and after a `server/discover` on the same socket; a crash-left row closed at launch; log rows carry `session_id`. Pruning sessions at 90 days is in `agent-read-log.spec.ts`.
- `agent-read-log.spec.ts` (extend): `list-calls` filters and keyset paging; `list-sessions` paging past 200 sessions of one token, including sessions sharing a `started_at`; `request` decrypted only in the response, and a truncated request flagged.
- `agent-tools.spec.ts` (extend): `list_references` with Connection and Family rules and a denied namespace; `suggest_references` on a sampled collection; with the Connection closed it returns `NOT_OPEN` and the pool's status never changes to connecting.
- `agent-access-handlers.spec.ts` (extend): validation of the new channels; `connect-client` with a stubbed confirm creates and copies on yes and does nothing on no; the clipboard clear leaves a changed clipboard alone.

**E2E**

- Start the built bridge from a known working directory. The session appears with that folder in display form, and its calls are listed under it.
- Ask for a shared Connection that is closed: the call is refused, the request appears, opening the Connection ends it, and the Agent's retry succeeds.

**Manual**

- For Claude Code (CLI and desktop), Claude Desktop and Cursor, record what working directory each gives the bridge, and whether it is the project folder.

### 16.12 Definition of done

All eight gates in `CLAUDE.md` § Definition of done apply: this is a migration, IPC, main-process code and a bridge change.

## 17. Amendment — error detail, failed calls, sessions at scale, bridge diagnostics, three more tools

> **Implemented.** Agreed on 2026-12-10 with [X30 §19](./X30-agents-mode.md). It amends §4.2, §6.4, §7.4, §8, §9.4, §11.2, §16.2, §16.4 and §16.5, each of which points here. Everything else in §1–§16 stands. Nothing here lets an Agent write, connect a Connection, or see a host, URI, credential or driver message.

### 17.1 Why

An audit of real sessions found three gaps:

- **Errors told the Agent too little.** A server error reached it as `DB_ERROR` and a bare number, a network fault and a bug in L'Atelier looked the same, a schema error said `limit: too_big`, and a find on a collection that does not exist returned an empty list with no hint that the name was wrong. Agents retried blindly or concluded the data was empty.
- **The user saw even less than the Agent.** The Agent Read Log kept the code only, and every outcome but `ok` read as "refused", so a timeout looked like a policy decision.
- **Sessions did not scale.** Claude Code starts a session per window and per probe. One real profile had 61 sessions, 59 of them with no call, and every list re-read and re-counted all of them.

### 17.2 Error codes and messages

§9.4 lists the codes and the text format. The messages are these. Anything an Agent sent that is echoed back is cut and checked as below; no driver message is ever forwarded, and the one thing read from it is whether it names an unknown operator or stage the Agent itself sent (below).

| Code | When | Message |
| --- | --- | --- |
| `NOT_SHARED` | an unknown id, or a Connection that is not shared | "No shared Connection has this id. Call list_connections for the ids you can use." The same text for both, so an Agent cannot learn that an id exists. |
| `NOT_OPEN` | unchanged (§16.6) | unchanged |
| `ACCESS_OFF` | the token was revoked or regenerated, or Agent Access went off, before or during the call | Token revoked while Agent Access is on: "This Agent's token was revoked. Ask the user to copy the setup again from L'Atelier's Agents page, then reconnect this MCP server." Agent Access off: "Agent Access is turned off in L'Atelier. Ask the user to turn it on, then reconnect this MCP server." Any other reason, and a revocation or switch-off found after the call has started (the lease, not the admission check, reports it): "This Agent Token is no longer valid, or Agent Access is off." |
| `NAMESPACE_DENIED` | §7.4 | "The admin, local and config databases and system.* collections are never readable by Agents." |
| `STAGE_NOT_ALLOWED` | §7.2 | "The pipeline stage <op> is not allowed." then the stage's alternative, if it has one, then "Allowed stages: <the §7.2 list>." |
| `JS_NOT_ALLOWED` | §7.3 | "<op> runs JavaScript on the server and is not allowed. Use $expr instead." `<op>` is one of the three fixed names. |
| `INVALID_INPUT` | schema and shape errors | field-level text, below |
| `NOTE_HAS_VALUE` | [X31](./X31-catalog.md) §3: a `submit_notes` call where any submitted text (the database name, the collection name, a field path or a Note) looks like a value copied from the data | "These Notes hold what looks like a value copied from the data: <argument>: <kinds>; .... Notes, and the names and field paths they sit on, describe data and must not contain it. Nothing was saved or proposed." Each argument is named (`database`, `collection`, `notes[i].field`, `notes[i].text`), and a value cut across arguments by its join (`database + collection + notes[i].field`, `notes[i].field + notes[i].text`), with the kinds found (an email address, an ObjectId, a UUID, a long number). The scan reads the text folded and with invisible characters and combining marks removed (X31 §3). No submitted text is quoted, since any of it may be the value. |
| `PROPOSAL_LIMIT` | [X31](./X31-catalog.md) §5.4: a `submit_notes` call that would open a 21st Note Proposal, or add a line past a Note Proposal's 200th | "This Agent already has 20 open Note Proposals. Add to one of them (the same database or collection), or wait until the user decides some." or "This Note Proposal already holds 200 lines, the most one can hold. Submit new text for fields it already has, or wait until the user decides it." |
| `QUERY_DECLINED` | [X28](./X28-agent-proposals.md) §4.4: a `show_query` call for a query the user declined from this Agent since the app started | "The user declined to look at this query, and it stays declined until L'Atelier restarts. Do not show it again." |
| `QUERY_LIMIT` | X28 §4.4: a `show_query` call past 5 open requests in the session, 10 for the Agent, or 20 new ones from the Agent in an hour | "This session already has 5 queries waiting for the user. Wait until the user opens or declines some of them.", and a message of its own for each Agent limit |
| `BUSY` | §6.4, the queue is full | "Too many Agent operations on this Connection: 2 run at once and up to 16 more wait. Try again in a few seconds." |
| `BUSY` | §6.4, the call waited 15 s for a slot | "This call waited 15 s for a free slot on this Connection and was not run. Try again in a few seconds, or send fewer calls at once." |
| `TIMEOUT` | `maxTimeMS` | "Stopped after 10 s (maxTimeMS). Narrow the filter, add a limit, or call explain_find or explain_aggregate to check for a COLLSCAN; list_indexes shows the indexes a query can use." |
| `CANCELLED` | the client cancelled the request | "The client cancelled this call." |
| `CANCELLED` | the Connection closed, dropped or stopped being shared while the call ran | "The Connection was closed or stopped being shared while this call ran." |
| `UNREACHABLE` | §9.4 | "L'Atelier could not reach this Connection's server. Ask the user to check the Connection in L'Atelier." |
| `UNREACHABLE` | server selection timed out (5 s, §6.4) | "L'Atelier could not reach this Connection's server within 5 s. Ask the user to check the Connection in L'Atelier." |
| `INTERNAL` | §9.4 | "L'Atelier hit an internal error; this is not caused by your input. The user can find details in L'Atelier's log." |
| `DB_ERROR` | §9.4 | "The database rejected the operation." with the server code, code name and hint |

A call stopped mid-way is reported by why it stopped, checked in this order: the token or Agent Access first (`ACCESS_OFF`), then the Connection (`CANCELLED`, Connection wording), then the client's cancel (`CANCELLED`, client wording). [X29 §4.1](./X29-agent-access-mcp-2026.md)'s rule is unchanged: a Connection that closes during a call is not asked about.

**A misspelt operator or stage.** A `DB_ERROR` for an unknown operator or stage names it, so the Agent stops guessing: `... (server code 2 BadValue) Unknown operator $gte2. Hint: ...`. The rule is narrow, because a server's reply can echo values, namespaces and hosts:

- It applies only to the reply of these codes, and only when the reply carries the server's own wording: 2 (BadValue) with "unknown operator" or "unknown top level operator"; 168 (InvalidPipelineOperator) with "Unrecognized expression"; 40324 with "Unrecognized pipeline stage name"; 31325 with "Unknown expression"; 15952 with "unknown group operator". Any other reply, or a code outside this list, gives the text it gave before.
- The app looks for a `$name` token (`$` then 1 to 64 letters, digits or underscores) after that wording in the reply, and keeps the first one that is an object key, at any depth, in the `filter`, `projection`, `sort` or `pipeline` the Agent sent in this call. A string value such as `"$price"`, a key in any other input field, and every token the Agent did not send are not candidates.
- The text adds ` Unknown stage <token>.` when the code is 40324 or the token is a key of a top-level pipeline stage, else ` Unknown operator <token>.`, before the hint. Nothing else from the reply is used, and nothing else from it is forwarded. If no token qualifies, the text is the generic one.
- A stage that is not on the §7.2 allowlist is refused before the server is asked (`STAGE_NOT_ALLOWED`, which names it), so a misspelt stage reaches the server only as a stage the allowlist knows and the server version does not.

**Stage alternatives.** `$collStats` → "Use count for a document count, collection_stats for sizes and indexes, or collection_schema for the shape."; `$indexStats` → "list_indexes lists the indexes."; `$out` and `$merge` → "Agents are read-only."; `$search`, `$searchMeta` and `$vectorSearch` → "Atlas Search is not available to Agents." Other refused stages get none.

**Where in a pipeline.** A stage-shape error and an Extended JSON error say where: `pipeline[2]: does not have exactly one operator. A stage is an object with exactly one operator.`, `pipeline[1].$lookup.pipeline[0]: …`, `pipeline[0].$facet.<key>[3]: …`, `pipeline[3]: is not valid Extended JSON. …` A `$facet` key is the Agent's own text: it is cut to 64 characters, and shown as `(unprintable)` when `hasUnsafeChars` finds a control, format or separator character in it. A `from` or `coll` that is not a string is `INVALID_INPUT` and names the stage it is in (`$lookup.from: is not a collection name string. A collection name string is accepted.`).

**One wording for `INVALID_INPUT`.** Every `INVALID_INPUT` an Agent can get reads `<input>: <what is wrong>. <what is accepted>.`: the input first, so the Agent sees which one to fix, then the fault, then what would be accepted. Several faults in one call are joined with a space, up to five. A test walks every site that raises it and checks the shape. The text is built from the issue's fixed fields (code, bounds, expected type, format) and from the tool's own schema, never from the issue's `message`, which can quote the value:

- a number or string over its bound: `limit: is too large. A number at most 200 is accepted.`, `database: is too long. A string of at most 256 characters is accepted.`; under it: `is too short. A string of at least 1 character is accepted.`; an array: `pipeline: has too many items. An array of at most 30 items is accepted.`;
- a missing field: `database: is required. A string is accepted.`; a field of the wrong type: `skip: is a string. A number is accepted.`;
- `connectionId` not a UUID: `connectionId: is not a Connection id. A Connection id from list_connections is accepted.`;
- a filter, projection, sort or pipeline stage that is not an object: `filter: is a string. A JSON object is accepted.` (the type named from the value the Agent sent: string, number, boolean, array or null);
- an unknown field: `input: has the unknown field <names>. The fields accepted are: <the tool's own field names>.`;
- a `maxKiB` outside 1 to 1,024: `maxKiB: is too large. A number at most 1024 is accepted.`;
- any other issue: `<path>: is not valid. The tool's inputSchema in tools/list says what is accepted.`

Path parts and unknown field names are the Agent's own keys: each is cut to 64 characters and shown as `(unprintable)` when it holds an unsafe character. An unknown tool is `name: no tool has this name. The tools are: <names>.` The Proposal tools' own refusals use the same wording (`get_proposal` on an id this Agent did not file: `proposalId: is not a Proposal this Agent filed. The proposalId that propose_reference_rule returned is accepted.`, which reads the same for an id that names another Agent's Proposal); `ALREADY_CONFIGURED` and `PROPOSAL_DECLINED` are not `INVALID_INPUT` and are unchanged.

**The hint table.** A pure module keyed by the server's numeric code. It holds at least:

| Code | Hint |
| --- | --- |
| 2 (BadValue), 9 (FailedToParse) | The server rejected the query's syntax: check operator names and value types. |
| 13 (Unauthorized) | The Connection's database user lacks permission on this namespace. |
| 26 (NamespaceNotFound) | The namespace does not exist; list_collections shows those that do. |
| 166 (CommandNotSupportedOnView) | This is a view, and this operation does not apply to views. |
| 168 (InvalidPipelineOperator) | An operator is unknown to this server version. |
| 292 (QueryExceededMemoryLimitNoDiskUseAllowed) | Agent reads cannot spill to disk (allowDiskUse is off). Sort on an indexed field, or $match and $limit before $sort or $group. |
| 31249, 31254 (projection) | A projection cannot mix inclusion and exclusion (except _id), and two of its paths may not overlap. |
| 40324 (unknown stage) | This stage is unknown to this server version: $setWindowFields needs 5.0, $densify and $fill 5.1. |

An entry is added only with a test that reproduces its code against the test server, or that names a code the server's published error list defines.

**Logging.** `DB_ERROR`, `UNREACHABLE` and `INTERNAL` are logged at warn with the tool, the error class and the numeric code. `INTERNAL` also logs the stack frames without the stack's first line, which repeats the message. No log line carries a driver message.

### 17.3 Error detail in the Agent Read Log

A new append-only migration, `023`, adds to `agent_read_log`:

- `server_code INTEGER`: the numeric code of a `DB_ERROR`, else null;
- `code_name TEXT`: the validated code name, else null;
- `error_message BLOB`: the exact text of the error result the Agent received, sealed by `ColumnCipher` (it can hold field names the Agent typed), capped at 4 KiB; null on `ok` and `INPUT_REQUIRED`. It is a sealed-only column, like `request_json`.

They are written in the same insert as the rest of the row. `list-calls` returns them as `serverCode`, `codeName` and `errorMessage`, the message opened for that answer only. `call-event` carries `serverCode` and `codeName`, never the message. Rows written before the migration have nulls, and the UI says "no detail recorded".

### 17.4 What results say

- **A collection that does not exist.** When `find`, `aggregate`, `count`, `collection_schema` or `distinct` returns nothing, the tool runs one `listCollections` filtered to the collection's name on the same lease, under §6.4's limits. If the collection is absent, the app-written note after the envelope adds "No collection named this exists in this database; list_collections shows those that do." An empty `list_collections` adds "This database has no collections, or does not exist; list_databases shows those that do." `list_indexes` and `collection_stats` on a missing collection answer `ok`, the first with no indexes and the second with an empty object, each with the same note, instead of `DB_ERROR` with code 26. A note never names the namespace.
- **The next page.** (These sentences are the note of §9.3: they follow the metadata line.) A `find` cut at its limit adds "Call again with skip: <skip + returned> for the next page." When that would pass 10,000 it says instead "skip stops at 10000: sort on _id and filter on _id greater than the last _id returned for later pages." An `aggregate` cut at its limit adds "For the next page, add $skip, or a $match on _id greater than the last _id." A cut by size alone (the 64 KiB default is the common cause) leaves documents unread as a cut by count does, so it adds the same sentence, after "Stopped at the 64 KiB size limit."; a document replaced by a stub is not a stop and adds none. When both cut the answer the sentence is said once. "Pass maxKiB (at most 1024) to read more in one call." follows it, and only while `maxKiB` is below 1,024.
- **Field descriptions.** Every input field of every tool carries a description in its JSON Schema, for example `filter`: "Extended JSON object, e.g. {\"_id\":{\"$oid\":\"…\"}}; pass an object, not a string", and `skip`: "At most 10000; for deeper pages filter on _id greater than the last _id."
- **`list_connections`.** A Connection whose databases could not be listed has `databases: null` and `databasesError`: `BUSY`, `TIMEOUT`, `UNREACHABLE`, `INTERNAL` or `DB_ERROR`.
- **Instructions.** The server instructions add: allowDiskUse is off, so a `$sort` or `$group` over more than 100 MB fails, and the 10-second limit applies to each operation once it runs. They name the three tools of §17.9.

### 17.5 Refused and failed

Every outcome other than `ok` and `INPUT_REQUIRED` is one of two kinds, everywhere it is counted, filtered or labelled:

- **Refused**, a policy decision: `NOT_SHARED`, `NOT_OPEN`, `ACCESS_OFF`, `NAMESPACE_DENIED`, `STAGE_NOT_ALLOWED`, `JS_NOT_ALLOWED`, `INVALID_INPUT`, `PROPOSAL_DECLINED`, `ALREADY_CONFIGURED`, `PROPOSAL_LIMIT`, [X31](./X31-catalog.md)'s `NOTE_HAS_VALUE`, and [X28](./X28-agent-proposals.md) §4.4's `QUERY_DECLINED` and `QUERY_LIMIT`.
- **Failed**, a runtime fault: `TIMEOUT`, `DB_ERROR`, `UNREACHABLE`, `INTERNAL`, `BUSY`, `CANCELLED`, and any outcome a later version adds that is not listed as refused.

`shared/types.ts` names both lists as string-literal unions, and main and the renderer each hold a `Record` over them, so a code added to one side and not classified fails the type check. `list-calls`' `outcome` takes `all`, `ok`, `refused` or `failed`. `refusedCount` counts refusals only, and `failedCount` joins it on `AgentSessionInfo` and `AgentSessionRow`.

### 17.6 Session counters

A new append-only migration, `024`, adds to `agent_sessions` `call_count`, `refused_count` and `failed_count` (`INTEGER NOT NULL DEFAULT 0`) and `last_call_at TEXT`, backfills them from the log, and indexes the sort keys of §17.7.

- `AgentReadLogRepo.insert` updates the session's counters in the same transaction as the row: one call unless the outcome is `INPUT_REQUIRED`, one refusal or failure by §17.5, and `last_call_at` as the row's `ts`. A row whose counter update fails is not written, and the call fails closed (§11.2).
- The counters are lifetime totals of the session. Pruning the log at 90 days does not lower them; a session is itself pruned 90 days after it ended (§16.2).
- The list queries read the stored counters instead of counting the log per row.

### 17.7 Reading sessions at scale

Changes to §16.5's channels, and new ones, all through the 5-file contract and `registerAgentAccessChannels`:

- `agentAccess:list-calls` gains `outcome: 'failed'`, `since?` (an ISO time; only rows at or after it), and `fields?: 'full' | 'summary'`. `summary` opens no sealed column: `request` and `errorMessage` come back null. Reads that need only times and outcomes (presence, reached Connections, a live head refresh) use it.
- `agentAccess:list-sessions` gains `sort?: 'started' | 'lastCall' | 'calls'` (default `started`), `hideEmpty?` (leaves out ended sessions with no call; a live session always shows), `hasProblems?` (only sessions with a refusal or a failure) and `folder?` (1 to 256 characters, matched case-insensitively against the display form of the folder). Its cursor becomes `before?: { key, id }`, where `key` is the last row's `startedAt`, its `lastCallAt ?? startedAt`, or its `callCount`, by sort. All orders are descending, with `id` descending as the tie-break. The folder is sealed, so main opens each candidate row and matches it before filling the page, in the same loop that already leaves out unheld open rows: a page can come back short, and a reader pages on until an empty page.
- `agentAccess:get-session` `{ id }` → `{ session, olderId, newerId }` or null: one row with its counts and display folder, and the ids of the same Agent's previous and next sessions by start time, skipping ended sessions with no call. Null for an unknown id and for an open row the running app does not hold.
- `agentAccess:session-reached` `{ sessionId }` → one entry per Connection the session named: `connectionId`, `connectionName` (from its newest row), `calls`, `refused`, `failed`, `lastAt` and `lastProblem` (the outcome of its newest refused or failed row, or null). One grouped query, newest first; rows without a Connection are left out.
- `agentAccess:list-call-facets` `{}` → `{ connections: [{ id, name }], tools: string[], agents: [{ id, name, revoked }] }`: every Connection, tool and Agent in the log, each Connection and Agent with the name of its newest row, so the filters can offer Connections that have since been deleted and Agents whose token was revoked (`revoked` is true when no token has that id). At most 500 Connections, 64 tools and 500 Agents.
- `agentAccess:clear-sessions` `{ scope: 'empty' | 'ended' | 'olderThan', days?, tokenId? }`: `days` (1 to 90) is required with `olderThan`. Main counts what would go and asks in a native dialog: "Delete <n> ended sessions and their <m> Agent Read Log rows? This cannot be undone." The words follow the counts: "1 ended session" for one, "its" for "their" when one session goes, "1 Agent Read Log row" for one row, and with no row to delete (the empty scope) the clause is left out, as in "Delete 3 ended sessions? This cannot be undone." On confirm it deletes, in one transaction, the matching ended sessions and their log rows, and returns `{ sessions, calls }`; cancel returns `{ cancelled: true }`. A live session is never deleted, and neither is a session that backs a pending or later Proposal ([X28](./X28-agent-proposals.md)). Rows written outside a session are never touched. The renderer cannot clear anything without main's dialog: the log is the user's record of what Agents read.
- `AgentAccessState.tokens` entries gain `sessionCount` and `emptySessionCount` (ended with no call), cached in main and refreshed when a session opens, closes or is cleared.

No channel carries a secret, and none returns a token.

### 17.8 Agent Bridge diagnostics

The bridge spoke no MCP when this section was first written (§17.11 and §17.15 record the later change: it answers a few MCP requests itself while the app is away). Its stderr lines change, and it gains two flags:

- **Exit 3 names its cause.** Every line starts with "L'Atelier is not running or Agent Access is off", then the cause in parentheses: `(no endpoint file at <path>)`, `(the endpoint file at <path> is empty)`, `(nothing answers at <socket or pipe>)`, `(nothing answers at LATELIER_AGENT_SOCKET=<path>; unset it to use L'Atelier's default)`, or `(cannot find L'Atelier's data folder: HOME is not set)` (`APPDATA is not set` on Windows). An app that turned Agent Access off removes its listener, so from the bridge "off" and "not running" look alike, and the line says both.
- **Refusals say how to fix them.** Exit 4 for a token: "L'Atelier refused this Agent token. Copy the setup again from L'Atelier → Agents (Copy setup again…) and paste it into your Agent client." For a protocol: "L'Atelier does not support this bridge's protocol version (this bridge speaks protocol 2). Update L'Atelier, or restart your Agent client so it starts the bridge L'Atelier installed." The could-not-record line is unchanged, and so is its 24-byte `-32003` prefix check.
- **A close from the app's side** while the client's input is still open: if the app still answers a moment later, it closed the session on purpose, and the bridge prints "L'Atelier ended this session (the token was revoked, or the user ended the session)." and exits 0. If it does not answer, the app has quit or turned Agent Access off, and the bridge waits for it (§17.15). *(Amended 2026-12-17: it used to print the line, with "it quit" and "Agent Access was turned off" among the causes, and exit 0 for every close, and a request in flight got no reply because the bridge never parsed the stream. Now each such request gets one `UNREACHABLE` answer.)*
- **`--version`** prints `latelier-agent-bridge <crate version> (handshake protocol 2)` and exits 0.
- **`--doctor`** reports whether `LATELIER_AGENT_TOKEN` is set and well formed (never its value), where the endpoint came from (the override or the endpoint file, with its path), whether something answers there (running the Windows owner check where it applies), and whether the app accepts the token. It sends the handshake and one `server/discover` request to the app, and nothing else anywhere; it never prints the token. The probe is used instead of `initialize` because a discovery probe is never counted as a client (X29 §2), so a check leaves no session in the Agents page and does not touch the token's last-used time (only a tool call does). It reads one reply line, for at most 5 seconds, and reports `token: accepted by L'Atelier (Agent Access is on)` and exits 0, or `token: refused by L'Atelier (revoked, regenerated or unknown). Copy the setup again from L'Atelier → Agents.` and exits 4, or the protocol and could-not-record lines and exits 4. With nothing answering it says `connect: nothing answers` and that the app is not running or Agent Access is off (from the bridge the two look alike) and exits 3; otherwise it exits with the code a normal start would have used (2 or 5). *(Amended 2026-12-17: it used to connect and close without sending the handshake, so it printed `connect: ok` for a revoked Agent.)*
- Any other argument prints "Unknown argument. Use --version or --doctor, or no argument to run." and exits 2.

### 17.9 Three more tools

Each is read-only (`readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false`), passes the three gates, takes a concurrency slot, carries `comment`, `maxTimeMS` and `allowDiskUse: false` where the command takes them, writes one Agent Read Log row, and keeps every name inside the §9.3 envelope, cut to 256 characters.

| Tool | Input | Returns |
| --- | --- | --- |
| `distinct` | target + `field`, `filter?`, `limit?` (default 100, at most 1,000) | The distinct values of `field` among the documents `filter` matches, as Relaxed EJSON, at most `limit` and at most 64 KiB, with the same explicit truncation as `find`. |
| `server_info` | `connectionId` | `version`, `gitVersion` and `storageEngines` from `buildInfo`, plus `topology` (`standalone`, `replicaSet`, `sharded`, or `unknown` when the client's topology description is none of those) read from the agent client's own topology description. A direct connection to a replica-set member reports `replicaSet`. No host, port, set member, URI or user. |
| `collection_stats` | target | `count`, `size`, `avgObjSize`, `storageSize`, `nindexes`, `totalIndexSize` and `indexSizes` (index name → bytes). Summed over shards on a sharded collection. Nothing else from the server's reply. |

- `distinct` runs the server's `distinct` command, which flattens arrays as the server documents, and the app caps the answer it got. `field` is 1 to 256 characters, holds no NUL, and no path segment starts with `$`. The filter takes `find`'s guards (§6.4, §7.3, §7.4). It reads with the Connection's read preference and read concern, as `find` does. A reply over the server's 16 MB limit is the server's error, mapped as §9.4 says.
- `collection_stats` runs an app-built pipeline, `[{ $collStats: { storageStats: {} } }]`, through the agent client. The stage stays refused in any pipeline an Agent writes (§7.2): only this fixed form runs, and only the fields above leave main. On a view the server answers code 166, which gets its hint.
- `server_info` does not read the feature compatibility version: `getParameter` needs a privilege a read-only user lacks, and a read-only user is what §3.3 recommends.

§6.4 gains a row: `distinct` returns at most 1,000 values. [X30 §7](./X30-agents-mode.md) lists the three under What an Agent can do.

### 17.10 Diagnostics in the app log

- A session closed because a message exceeded 1 MiB keeps `end_reason` `client-closed` (021's `CHECK` lists the reasons, and changing it would mean rebuilding the table), and main logs "Agent session closed: a message exceeded 1 MiB" at warn, with the session id.
- A refused handshake is logged with its own reason: `malformed`, `too-long`, `unknown-token`, `unsupported-protocol` at warn, and `timeout` and `closed-before-handshake` at debug, since a `--doctor` run and a client's probe end that way. The reply on the socket is unchanged, so a bridge never learns which check failed.

### 17.11 Decisions recorded

- **The error text is stored whole and sealed**, not rebuilt from structured fields: the user sees exactly what the Agent saw, and rebuilding field-level text would need the Agent's keys stored anyway.
- **The folder filter runs in main after opening each row**, not on a keyed hash: no backfill pass, and the cost is one open per session within retention.
- **An oversized message and a refused handshake are distinguished in the app log only** (§17.10).
- **`collection_stats` reads an app-built `$collStats`**, not the `collStats` command, deprecated since MongoDB 6.2. Both need the `collStats` action, which the built-in `read` role grants.
- **`server_info` reads `buildInfo` only**: `hello` names hosts, and the feature compatibility version needs `getParameter`.
- **`distinct` uses the server's command and caps afterwards**, because a `$group` does not flatten arrays as `distinct` does.
- **`list_indexes` on a missing collection is `ok` with a note**, like every other tool, not `DB_ERROR`.
- **A bridge that cannot reach the app answers MCP itself, with no tools and the reason in its instructions** (§17.15). *(Reversed 2026-12-17: the decision was that the bridge speaks no MCP and a client shows a server that exited with its stderr line. In practice the host marks the server failed and the user must reconnect by hand, with no hint why.)*
- **`CANCELLED` is kept for both kinds of mid-call stop**, with a message for each; a revoked token is `ACCESS_OFF`.
- **Session counters are lifetime totals**, kept in the insert's transaction by the repository rather than by a trigger, so the refused and failed lists live in TypeScript.
- **Clearing sessions deletes their log rows too**, behind main's dialog, and keeps sessions that back open Proposals.

### 17.12 Acceptance criteria

- A server error reaches the Agent as `DB_ERROR: The database rejected the operation. (server code <n> <codeName>)`, plus `Hint: …` for a code in the table; a code name outside `^[A-Za-z0-9]{1,64}$` is left out. No driver message, value, namespace or host appears in any error text or log line.
- A selection, network or TLS failure, and a driver error opening the agent client, authentication included, is `UNREACHABLE`. A non-driver error, including one while opening the client, is `INTERNAL`, logged with stack frames and without the message. A Read Log write failure is `INTERNAL` with no data.
- A misspelt operator or stage the Agent sent is named in the `DB_ERROR` text; a token it did not send as an object key, a string value, and any other part of the server's reply never are.
- Every message in §17.2's table is the one sent. Schema errors are field-level and never read an issue's `message`. Unknown keys list the allowed fields. An unknown tool lists the tools. Pipeline errors say which stage, by index.
- An unknown and an unshared Connection id get the same `NOT_SHARED` text.
- A client cancel, a Connection closing, and a revoked token mid-call give the two `CANCELLED` texts and `ACCESS_OFF` respectively.
- An empty answer on a missing collection carries the note; `list_indexes` on a missing collection is `ok` and empty with it.
- A `find` cut at its limit says the next `skip`, or the `_id` way past 10,000.
- Every input field of every tool has a description in `tools/list`.
- `list_connections` gives `databasesError` with every `databases: null`.
- Error rows store the server code, code name and sealed text; `list-calls` opens the text only with `fields: 'full'`; `call-event` never carries it.
- `refused` and `failed` partition every outcome but `ok` and `INPUT_REQUIRED`, in SQL, in main and in the renderer, and a new code that is not classified fails the type check.
- Session counters match the log after the backfill and after every insert, ignore `INPUT_REQUIRED`, and change in the same transaction as the row.
- `list-sessions` sorts by start, last call or calls, filters by folder, hidden empties and problems, and pages each order without gaps or repeats past 200 sessions. `get-session`, `session-reached`, `list-call-facets` and `clear-sessions` behave as §17.7 says; clearing needs main's dialog and never removes a live session or one backing an open Proposal.
- The bridge's exit-3 line names its cause, the refusal lines carry their fix, a close from the app prints its line, `--version` prints the crate version and protocol, and `--doctor` sends the token to the app only and says whether it was accepted.
- `distinct`, `server_info` and `collection_stats` return only the fields §17.9 lists, pass the gates, and write one row each.

### 17.13 Test cases

**Unit**

- `agent-error-map.spec.ts` (rewritten): each code's message; `UNREACHABLE` for every selection and network error class and for an error raised while opening the client; `INTERNAL` for a plain `Error`, `TypeError` and `RangeError`; `DB_ERROR` text with and without a valid code name, a code name that fails the pattern, a known and an unknown code; a driver message carrying a canary never appears.
- `agent-server-hints.spec.ts`: every table entry, and no hint for an unknown code.
- `agent-misspelt-operator.spec.ts` and `agent-error-map-operator.property.spec.ts`: each code and its wording, a misspelt operator and stage named, a token absent from the input, a string value and a field value giving the generic text, the 64-character and depth bounds; and for arbitrary replies and inputs the named token is always an object key of the input.
- `agent-concurrency.spec.ts` (extend, fake timers): the wait bound, a timed-out waiter leaving the queue, the timer cleared on grant and on abort.
- `agent-limits-copy.spec.ts`: the Setup limits card and the server instructions repeat the enforced numbers.
- `agent-zod-describe.spec.ts`: each issue kind's text, a string where an object is expected, unknown keys with the allowed list, a hostile key cut and shown as `(unprintable)`, at most five issues, and that a canary in a value never appears.
- `agent-outcome-class.spec.ts`: every code classified, an unknown outcome is failed, and the SQL fragments list the same codes.
- `agent-pipeline-guard.spec.ts` (extend): stage index paths at depth, the stage alternatives, the allowlist line, the operator named in `JS_NOT_ALLOWED`.
- `agent-result-budget.spec.ts` (extend): the next-page sentence below and past 10,000.
- `agent-tool-runner.spec.ts` (extend): a write failure is `INTERNAL`; the row stores the error text and code fields.
- `agent-call-query.spec.ts` (extend): `failed`, `since`, and each sort's cursor clause.

**Integration** (real SQLite, `mongodb-memory-server`)

- `agent-tools.spec.ts` (extend): code 2 with its code name and hint; code 292 from a `$sort` over more than 100 MB; a timeout's text; a missing collection's note on each tool; `list_indexes` on a missing collection; unknown and unshared ids alike; `databasesError` with a busy Connection; descriptions in `tools/list`.
- `agent-gate.spec.ts` (extend): the three mid-call stops; an agent client that cannot connect is `UNREACHABLE`; a parallel batch of ten reads is all answered; the client opens before a slot is taken; an open against a server that never answers fails `UNREACHABLE` after 5 s and holds no slot; a revocation during the open or the wait leaves no client behind.
- `migration-023-agent-read-log-errors.spec.ts` and `migration-024-agent-session-counters.spec.ts`: columns, backfill against a seeded log, indexes.
- `agent-read-log.spec.ts` (extend): error fields stored, the text sealed at rest, `summary` opens nothing; counters after inserts of every kind; `list-sessions` sorted and filtered over 500 seeded sessions with tied keys, paged to the end in each order; `get-session` neighbours; `session-reached`; facets; `clear-sessions` in each scope, skipping live and Proposal-backing sessions, cancel changing nothing.
- `agent-new-tools.spec.ts`: `distinct` on scalars and arrays, its cap and its filter guards; `server_info` fields and no host anywhere in its text; `collection_stats` fields, a view's code 166, and a `$collStats` in an Agent's own pipeline still refused.
- `agent-bridge.spec.ts` (extend): each exit-3 cause line; `--version`; `--doctor` against a running app leaves no session and reports the token accepted, and with a revoked token exits 4.

**Bridge** (`cargo test`): `--version` and `--doctor` output, each resolve failure's line, the refusal lines, the close line, and the `-32003` prefix tests unchanged. Windows code keeps compiling.

**E2E**

- `x27-agent-access.e2e.ts`: the exit-3 line with Agent Access off now names its cause; a find on a missing collection carries the note; `collection_stats` on a shared Connection.

### 17.14 Definition of done

All eight gates in `CLAUDE.md` § Definition of done apply: two migrations, IPC, main-process code, a bridge change and renderer code.

### 17.15 Amendment — the bridge outlives the app

Decided 2026-12-17. This reverses two decisions of §17: the bridge speaking no MCP (§17.11), and `--doctor` never sending the token (§17.8).

- **Start with the app away.** The bridge does not exit 3. It prints the §17.8 line once, tries the endpoint again with a wait that starts at 250 ms and doubles to 5 s, and looks the endpoint up afresh on each try (the pipe name changes with each app start on Windows). Meanwhile it answers the client itself, one line per request:
  - `initialize`: the client's own protocol version if the app's server supports it, else the newest one it does (`2025-11-25`; the bridge keeps the app's list, and a test compares it with the MCP SDK's), `capabilities: { tools: { listChanged: true }, resources: {} }` (the resource is [X32](./X32-app-links.md) §7.1's card, and `resources/list` answers an empty list), `serverInfo: { name: "latelier", version: <the bridge's> }`, and `instructions`. The instructions say that L'Atelier is not running or Agent Access is off, that the tools appear once L'Atelier is open and Agent Access is on, and to start with `list_connections` then. They carry the app's own untrusted-data rule (§8) word for word, because a client that starts while the app is away must not run under a weaker rule than one that starts with it open; a test compares that sentence with the app's `instructions`.
  - `tools/list`: no tools, as a result with `resultType: "complete"`, `ttlMs: 0` and `cacheScope: "private"`. `ping`: `{"resultType":"complete"}`.
  - `tools/call`: an error result (`isError: true`) whose text is `UNREACHABLE: L'Atelier is not running or Agent Access is off. Ask the user to open L'Atelier and check Agent Access.`
  - `server/discover`: JSON-RPC `-32601`, so a client that probes for the 2026-07-28 era falls back to `initialize` (X29 §6).
  - Any other request: JSON-RPC error `-32000` with the same text. Notifications are dropped.
- **The app appears, or comes back.** The bridge sends the handshake, then the client's `initialize` again, with an id of its own, holds the client's lines until the app has answered it, swallows that answer, sends the client's `notifications/initialized`, and then relays as before. If the client's session rests on an `initialize` the bridge itself answered (it started while the app was away, or the app dropped before answering it), the bridge also writes `notifications/tools/list_changed` to the client so it lists the tools again: that answer advertised `tools.listChanged`. A client that initialized against the app is not sent one, because the app's own `initialize` does not advertise it.
  - **A replay that is not answered.** The lines held for the replay are capped at 256, and the replay gets 10 seconds. Past either, the bridge answers each held request `UNREACHABLE`, lets go of that socket, and looks for the app again with the usual wait, so a wedged app cannot hold a client's requests forever. A client of the 2026-07-28 era sends its envelope with every request and needs no replay. The reconnect is a new socket, so a new session with a new id and the same Agent in the Agents page; the old one ended as `app-quit` or `unknown`.
- **The app drops.** The bridge reads each line it relays, only as far as the top-level `id`, `method` and whether it is a reply, with a small scanner (no dependencies, no recursion). Each request sent to the app and not answered when the socket closes gets one answer from the bridge (`UNREACHABLE`, or the away answer for `initialize`), and the bridge goes back to waiting. A request the client cancels with `notifications/cancelled` is taken off that list first, since the client no longer waits for it; the cancellation itself is relayed.
- **A close the app meant.** After the app closes a session the bridge waits a quarter second and tries the endpoint once. An app that answers closed the session on purpose (the user ended it, or the Agent's token was revoked), so the bridge prints the §17.8 close line and exits 0 as it always did: ending a session in the app still ends the Agent's access, and is not undone by a reconnect. An app that does not answer has quit or turned Agent Access off, and the bridge waits for it. A token revoked while the app was away is refused at the handshake of the reconnect, and the bridge exits 4 and does not retry.
- **Exit codes.** 0 when the client closes its input, 2 for the token, 4 for a refusal, 5 for the Windows owner check, 1 for a broken stream. 3 only when the client closes its input and the app was never reached, and for `--doctor`.
- **Lines.** The bridge relays whole lines, newline-terminated, as MCP over stdio defines them. A last line with no newline is relayed when the input ends.
- **Acceptance.** Start the host with L'Atelier closed, open L'Atelier, and the next call works without touching the host; quit and reopen L'Atelier mid-session, same; a call in flight when the app quits is answered `UNREACHABLE`. Checking this with a real host (Claude Code) is a human step.
- **Tests.** `bridge/src/scan.rs` and `bridge/src/session.rs` unit tests (tricky strings, each state, the replay, the drop with two requests in flight); `bridge/tests/cli.rs` (a fake app that appears after the start, quits and reopens mid-session, revokes the token, never answers the replay, and each `--doctor` outcome); `tests/integration/agent-bridge.spec.ts` (the real app enabled after the bridge started, and disabled and enabled mid-session; the away `initialize` against the app's own `instructions` and the SDK's protocol versions).
