# X28 — Agent Proposals: an Agent suggests a Reference Rule, the user decides

> **Status: Implemented**, except §4.4 (`show_query`), which is built and tested but still Draft until the maintainer accepts it.

## Purpose

An Agent exploring a database often works out how its collections relate (`orders.customerId` holds a `customers._id`) and then can only say so in its chat, where the finding is lost. L'Atelier already has the place for that knowledge, the Reference Rule ([X05](./X05-document-references.md)), and a way to suggest one inline, the discovery strip ([X26](./X26-reference-discovery.md)). X28 lets an Agent file a **Proposal** for a Reference Rule. A Proposal changes nothing: it waits until the user adds the rule, sets it aside or declines it. This is the first time an Agent can ask for a change to **app** state. It still never changes a database.

## Threat model

[X27](./X27-agent-access.md)'s threat model stands: an Agent does what its prompt tells it, and documents it reads can steer it. Here that means a Proposal may be wrong or hostile.

**What a hostile Reference Rule could do, and why it is acceptable once a user accepted it:**

- Following a reference runs a `find` by the target field on the user's own client, with the user's own permissions, and shows the result to the user. The Agent never sees it. A rule pointing at a sensitive collection shows the user data they can already read, on their own click.
- A rule on an unindexed target field makes each followed reference a collection scan. That is the existing cost of any badly chosen rule, which the user can already create by hand. The check in §5 shows whether the relation holds before the user decides.
- A rule saved for a Family applies to Connections the Agent was never given. So "Save for" defaults to this Connection only (§6).

**Defended against:**

- **Applying without the user.** No tool creates a rule. Only a user's click on Add Reference Rule does, through main (§6).
- **Flooding.** At most 20 open Proposals per Agent Token (§4.1). A repeat of an open pair adds the Agent as a backer of the existing Proposal, never a second Proposal. A declined pair is refused for good. The X30 toasts fold beyond three.
- **Persuasion.** The Agent's reason is at most 500 characters, shown as plain text in a style marked as the Agent's own words, never as markup or a link (§5).
- **Reaching what was not shared.** A Proposal is filed only on a shared, open Connection (X27 §2), and never names a §7.4 namespace.

## Scope

### In

- One Proposal kind: a Reference Rule.
- Two Agent tools, `propose_reference_rule` and `get_proposal`.
- A table and a migration.
- Accept, set aside, decline. A read-only check of three sample documents.
- The inline strip on the source collection, reusing X26's strip. The rest of the UI, Needs you and toasts, is [X30](./X30-agents-mode.md)'s.

### Out

- Other kinds: a saved query, an index suggestion, a Family grouping. Each is its own decision.
- An Agent asking the user to run a script or an update. That is a later spec with its own threat model, because what it asks for would write to a database.
- Editing a Proposal before accepting it. The user accepts it as proposed and edits the rule afterwards in the Reference Rules editor.
- Anything an Agent can apply without a click.

## Dependencies

- [X27](./X27-agent-access.md): the gates (§2), the token and session identity (§16.2), the namespace denylist (§7.4), the envelope and error codes (§9), and the Agent Read Log (§11).
- [X05](./X05-document-references.md): `ReferenceRulesService.create` and the effective rule list.
- [X23](./X23-connection-families.md): rule owners, one Connection or a Family.
- [X26](./X26-reference-discovery.md): the pair key, the strip, and the Never list `refs.discovery.never`.
- [X30](./X30-agents-mode.md): where Proposals are listed and announced.
- [X21](./X21-encryption-at-rest.md): `ColumnCipher` for the Agent's reason.

## 1. Terms

- **Proposal**: a pending suggestion from an Agent to change app configuration. Iteration 1 has one kind, a Reference Rule.
- A Proposal is **open** while its status is `pending` or `later`.

## 2. Data model

A new append-only migration (the next free number, after [X27 §16.2](./X27-agent-access.md)'s, since `session_id` refers to its sessions) adds two tables. `agent_proposals` holds the suggestion; `agent_proposal_backers` holds each Agent that proposed it, because two Agents can propose the same pair.

`agent_proposals`:

| Column | Notes |
| --- | --- |
| `id` | UUID |
| `kind` | `TEXT CHECK (kind IN ('reference_rule'))` |
| `status` | `TEXT CHECK (status IN ('pending','later','accepted','declined','expired','obsolete'))` |
| `connection_id`, `connection_name` | the name copied at write time |
| `source_db`, `source_collection`, `source_field` | |
| `target_db`, `target_collection`, `target_field` | |
| `pair_key` | X26 §4's key, from X26's own `pairKey` (`src/utils/referenceDiscovery.ts`): `connectionId\|` then the six names as a JSON array, `["srcDb","srcColl","srcField","tgtDb","tgtColl","tgtField"]`; a key over 1,024 characters is `connectionId\|#` and a hash of that array. Not dotted text: a Collection `a.b` with field `c` and a Collection `a` with field `b.c` are different pairs |
| `created_at`, `decided_at`, `expires_at` | ISO-8601 |
| `rule_id` | the created rule, once accepted |
| `saved_for` | `TEXT CHECK (saved_for IN ('connection','family'))`, once accepted |

`agent_proposal_backers`, primary key `(proposal_id, token_id)`:

| Column | Notes |
| --- | --- |
| `proposal_id` | the Proposal |
| `token_id`, `token_name` | the proposing Agent, the name copied at write time |
| `session_id`, `client_name` | the session (X27 §16.2) and its client |
| `reason` | `BLOB` sealed by `ColumnCipher`: Agent-written text can carry values copied from documents |
| `created_at` | when this Agent proposed it |

- No foreign keys, like the Agent Read Log: a Proposal outlives its tokens, sessions and Connection. Backer rows go with their Proposal when it is pruned.
- A partial unique index on `(pair_key)` where the status is open: one open Proposal per pair.
- Database and collection names follow the Agent Read Log's treatment (X27 §11.2).
- **Retention**: decided Proposals (`accepted`, `declined`, `expired`, `obsolete`) are pruned 90 days after `decided_at`, by `MaintenanceService` in the log's pass.

## 3. Lifecycle

```
pending ──Add Reference Rule──▶ accepted
   │  ▲
 Not now  (reopened by the user)
   ▼  │
 later
pending / later ──Decline──▶ declined
pending / later ──30 days after created──▶ expired
pending / later ──the source field gains an effective rule──▶ obsolete
```

- `expires_at` is `created_at` + 30 days. Expiry is applied when Proposals are listed or shown (the check included) and by `MaintenanceService`.
- **Obsolete.** When a Proposal is listed or shown and the Connection's effective rules already hold one for its source field, from any source, it becomes `obsolete` and leaves every list. That is X26 §4's suppression rule.
- A Proposal whose Connection was deleted becomes `expired` the next time Proposals are listed.
- The Agent's session ending does not touch a Proposal. A suggestion for app configuration stays valid when its author is gone.
- Unsharing the Connection, or turning Agent Access off, does not touch open Proposals either: accepting one needs neither.

## 4. Tools

X27 §8 says every tool is `readOnlyHint: true`. `propose_reference_rule` is an exception: it writes a row to app state, never to a database. `submit_notes` ([X31](./X31-catalog.md) §5.4) and `show_query` (§4.4) are the others, and they too write app state only.

### 4.1 `propose_reference_rule`

- **Input** (strict schema): `connectionId`, `sourceDb`, `sourceCollection`, `sourceField`, `targetDb`, `targetCollection`, `targetField?` (default `_id`), `reason` (1 to 500 characters).
- **Annotations**: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`.
- **Checks, in order**, each refusing with a §9.4 code:
  1. The three gates and the token (X27 §2): `ACCESS_OFF`, `NOT_SHARED`, `NOT_OPEN`. Like every tool that names a Connection, a call on a shared, closed Connection may first pause and ask the user to open it ([X29 §4](./X29-agent-access-mcp-2026.md)).
  2. Both namespaces against X27 §7.4: `NAMESPACE_DENIED`.
  3. Both field paths: 1 to 255 characters, what a saved Reference Rule holds, in dotted segments that are non-empty, do not start with `$`, and are not all digits (an array index names no field, X26 §1): `INVALID_INPUT`. A database, collection or field name, or the reason, holding a control, format (bidi or zero-width) or line or paragraph separator character: `INVALID_INPUT`, since each is shown to the user. The reason is plain text that may span lines, so a line feed or a tab in it is allowed; every other such character is refused there too. Source and target the same field of the same collection: `INVALID_INPUT`. Database and collection names are 1 to 255 characters too.
  4. The pair key is on the Never list: the new code `PROPOSAL_DECLINED`, "The user declined this relation. Do not propose it again."
  5. The source field already has an effective rule: the new code `ALREADY_CONFIGURED`, naming no rule.
  6. This token already backs an open Proposal for the same pair: nothing is written, and the call returns that Proposal's id. This comes before the cap, so a retry whose first response was lost always recovers its id.
  7. The token already backs 20 open Proposals: the new code `PROPOSAL_LIMIT`. The cap applies only to creating a Proposal or joining one.
  8. An open Proposal for the same pair exists: the token is added as a backer, with its own reason, session and client, and the call returns that Proposal's id.
- **Effect**: a `pending` Proposal with this token as its first backer, this token added to an open one (step 8), or nothing for a repeat (step 6).
- **Returns**: the app-written text "Proposed. The user will review it in L'Atelier; nothing changes until they accept it.", the Proposal id, and the line "Open in L'Atelier: latelier://proposal/<id>", the Proposal's app link ([X32](./X32-app-links.md) §7), which holds the same id and nothing the Agent sent. The response is the same whether the Proposal is new or the token joined an existing one, so an Agent cannot learn that another Agent proposed the pair. Names stay inside the X27 §9.3 envelope.
- The tool reads no documents. It does not check whether the relation holds: the user's check does that, on the user's side (§5).

### 4.2 `get_proposal`

- **Input**: `proposalId`. Read-only.
- **Returns** the status and, once accepted, whether the rule was saved for the Connection or its Family. Nothing else: not the rule's id, and not what other Agents proposed.
- Any backer may read it. For a token that does not back the Proposal it reads as unknown (`INVALID_INPUT`), so an Agent cannot find out what exists. A token that joined an existing Proposal backs it, so the id it was given always works for it.

> Amended by [X31](./X31-catalog.md) §5.4: `get_proposal` also answers for a Note Proposal filed by `submit_notes`, with `kind: "notes"`, its status and each line's field path and status, only to the token that filed it. Its `proposalId` description and its refusal name both tools.

### 4.3 `list_proposals`

- **Input**: `connectionId?`, `status?` (`pending`, `later`, `accepted`, `declined`, `expired` or `obsolete`) and `limit?` (default 50, at most 200). Read-only, with the same annotation as every read tool.
- **Returns** the Reference Rule Proposals this token backs, newest first on filing time: per row `proposalId`, `connectionId`, the pair (`sourceDb`, `sourceCollection`, `sourceField`, `targetDb`, `targetCollection`, `targetField`), `status`, `decidedAt` (null while open) and `savedFor` (null unless accepted). Nothing else: no reason, no other backer, no rule id. An Agent that lost a `proposalId` in a new conversation reads it here, and sees which pairs the user accepted or declined, so it does not propose them again.
- **Only this token's rows.** The query joins on the backers table, so a Proposal another Agent filed never appears, even on a pair this token proposed and did not back. A token that joined an existing Proposal backs it and sees it. Note Proposals (X31 §5.4) are not listed.
- Like `get_proposal` it names no Connection to the gates and reads no database, so it works with the Connection closed, and a Proposal on a Connection since unshared or deleted is still listed. Before listing, main applies expiry and the obsolete rule (§3), so a status is never stale.
- Names are the Agent's own and the database's, so the rows sit inside X27 §9.3's envelope, each name cut to 256 characters as §9.3 cuts every name. The answer keeps 64 KiB and the `limit`; a cut is stated in the note ("Showing the newest {n} Proposals; more exist. Narrow with status or connectionId.") with `truncated` and `appliedLimits`.

### 4.4 `show_query`

> **Draft**, added 2026-12-18. The maintainer accepts it; until then it is built to this text. It was written without a Claude Design pass, by the maintainer's waiver for that run: every default below is open to review. The user-facing half is [X30 §20](./X30-agents-mode.md).

Not a Proposal: nothing is configured when the user says yes. It follows the Proposal pattern all the same (the user decides in the app, limits per session and per Agent, a declined one is not filed again), so it is described here, beside the Proposal tools.

- **Input** (strict schema): `connectionId`, `database`, `collection`, `kind` (`find` or `aggregate`), then for `find` `filter?`, `projection?`, `sort?`, `limit?` (1 to 200) and `skip?` (0 to 10,000), for `aggregate` `pipeline` (at most 30 stages), and `reason?` (1 to 500 characters). `limit` and `skip` have no default: the tab shows only what the Agent sent, as Open as query does (X30 §5.2). One flat object rather than one schema per kind, so `tools/list` keeps a top-level `type: "object"` and an unknown field is named.
- **Annotations**: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`. It writes a request to app memory, never a database, and showing the same query again returns the same request.
- **Checks, in order**, each refusing with an X27 §9.4 code:
  1. Agent Access and the share flag (X27 §2): `ACCESS_OFF`, `NOT_SHARED`. **A closed Connection is not refused**: nothing runs, and the tab opens when the user says yes. So the call never pauses to ask the user to open it ([X29 §4](./X29-agent-access-mcp-2026.md)) and never makes a Connection request.
  2. The fields fit the kind: a `pipeline` with `find`, a `filter`, `projection`, `sort`, `limit` or `skip` with `aggregate`, or `aggregate` without a `pipeline`: `INVALID_INPUT`, naming the field.
  3. The namespace and the query's shape, with the guards `find` and `aggregate` use: `NAMESPACE_DENIED`, `JS_NOT_ALLOWED`, `STAGE_NOT_ALLOWED`, `INVALID_INPUT` (sizes, depth, a stage that is not one operator), then the same Extended JSON conversion `find` and `aggregate` run on the filter, projection, sort and every stage, and the same plain-document check on each: a malformed sentinel (`{"$oid": "zz"}`, `{"n": {"$numberLong": "abc"}}`) or a bare sentinel as the filter is `INVALID_INPUT`, so nothing is filed that Open as query could not read. A request carries only what Open as query accepts.
  4. A database or collection name, or the reason, holding a control, format (bidi or zero-width) or line or paragraph separator character: `INVALID_INPUT`, since each is shown to the user. The reason may hold line feeds and tabs, as a Proposal's does.
  5. The user declined the same query from this Agent: the new code `QUERY_DECLINED`, "The user declined to look at this query, and it stays declined until L'Atelier restarts. Do not show it again."
  6. The same query is already open in this session: nothing is filed, and the call returns that request's id. This comes before the caps, so a retry whose first answer was lost always recovers its id.
  7. The user opened the same query from this Agent in the last 10 minutes: nothing is filed, the call returns the opened request's id, and its note says "The user opened this query a few minutes ago. Nothing new was filed, and nothing ran."
  8. A limit is reached: the new code `QUERY_LIMIT`. At most 5 requests open per session ("This session already has 5 queries waiting for the user. Wait until the user opens or declines some of them."), 10 open per Agent across its sessions, and 20 new requests per Agent in any hour, each with its own message. The limits are fixed, not settings.
- **The same query** is the same Connection, database, collection and kind, and the same query once normalized. For a find: the key order of the filter's fields, of the clauses of `$and`, `$or` and `$nor`, of operator objects and of the projection doesn't matter, `limit` and a filter's `$comment` don't count, Extended JSON spellings of one value are one (`5` and `{"$numberInt": "5"}`), `true` in a projection is `1`, and an empty filter, projection or sort and a `skip` of 0 read as absent. A sort's key order does matter, and so does that of a literal subdocument in a filter, which MongoDB matches exactly. For an aggregate: `$match` stages are normalized as filters are, and every other stage counts as sent. The reason is not part of it: a repeat with another reason keeps the first. This is not a proof of equivalence: a query rewritten another way (`$and` around one clause, `$in` of one value) counts as new, within the limits below.
- **Memory**: declines, opened queries and the hourly count are kept by Agent (its token) and, for the first two, by the normalized query, in main's memory until the app restarts (opened queries for 10 minutes). A session ending forgets none of them.
- **Effect**: an open Query request in main's memory, for this session. It is never stored, so a restart forgets it; it needs no migration. It goes when the user opens or declines it, when its session ends, and when its Connection is unshared, edited to point elsewhere or deleted. A Decline also removes the same query filed by the Agent's other sessions.
- **Returns** the app-written note "Filed: the user sees a request to look at this {find|aggregation} on the collection below in L'Atelier. Nothing ran.", the line "Open the session in L'Atelier: latelier://session/<sessionId>", the app link to the calling session's page, which lists the request ([X32](./X32-app-links.md) §7), then, inside X27 §9.3's envelope, `{ requestId, kind, database, collection }`, each name cut to 256 characters as §9.3 cuts every name. The metadata line counts one item. The Agent is not told whether the user opened it.
- The server's `instructions` say: to have the user look at a query rather than paste it in chat, call `show_query`; it runs nothing, the user decides whether to open it, and a declined query stays declined until L'Atelier restarts.
- The tool reads no documents and runs nothing: it never reaches the gate's client or its slots. Its Agent Read Log row has `doc_count` 0 and the arguments, reason included, in the sealed `request_json`.

Both Proposal tools and `list_proposals` write an Agent Read Log row like any tool call, with the arguments, the reason included, in the sealed `request_json`. The server's `instructions` describe the tools, say that a Proposal is a suggestion the user may decline, and tell the Agent to call `list_proposals` before it proposes, to see what it already proposed and what the user decided, and not to propose a declined pair again.

## 5. Showing a Proposal

Every surface that shows a Proposal shows the same parts:

- The pair, as X26 writes it: **`orders.customerId` → `customers._id`**, with database names when the two databases differ.
- Who proposed it: each backer's name and client ("laptop-claude · claude-code") and when, first backer first.
- Each backer's reason, labelled "In {Agent}'s words", in a quoted style, as plain text. It is never rendered as Markdown or HTML, and nothing in it is a link.
- **The check.** Shown after the user opens the Proposal, never on the Agent's call. Main samples up to three source documents that have the field (`{ [sourceField]: { $exists: true } }`, `limit: 3`) and looks each value up in the target (`limit: 1`, `maxTimeMS` 2,000). It reads on the user's own client, and only while the Connection is open; otherwise it reads "Open {connection} to check this relation". It reports "{r} of {n} sampled documents in {collection} resolve" ("3 of 3 sampled documents in orders resolve", "1 of 3 …"; "1 of 1 sampled document in orders resolves" for a single one) or "No sampled document in {collection} has `{field}`". It counts documents and names the collection after "in", because a collection's name is not always an English plural to count with. It reads nothing for a Proposal that is no longer open. Like listing, it first applies expiry and the obsolete rule (§3), so a Proposal shown past its 30 days or after its source field gained a rule becomes `expired` or `obsolete` then; apart from that it never changes the Proposal.
  - `agentProposals:check` answers one of three shapes. `{ kind: 'closed', status }` when the Proposal is no longer open, `status` being `accepted`, `declined`, `expired` or `obsolete`: nothing is read, and the check reads "This Proposal expired", "A Reference Rule already covers this field", "This Proposal was added" or "This Proposal was declined". `{ kind: 'not-open', connectionName }` when the Connection is not open: main reads its status first and asks for no client, so a closed Connection is never connected; the same answer comes back when the Connection closes while the check is reading, since each read is asked for only while it is still open. Otherwise `{ kind: 'sampled', sampled, resolved, sourceCollection, sourceField, targetCollection, targetField }`, `sampled` being the source documents read (0 to 3) and `resolved` how many found a target. A source value that is an array resolves when any element does; a null one never resolves.

## 6. Deciding

- **Open source collection** and **Open target collection**, links on the opened card (Needs you), open each side of the pair's collection tab without running anything. While the Connection is not open they stay in place with the title "Open the Connection first" and do nothing (X30 §5.2).
- **Add Reference Rule** (`agentProposals:accept` `{ id, savedFor }`). Main loads the stored Proposal, checks again that it is open, that the Connection exists, and that the source field still has no effective rule, then calls `ReferenceRulesService.create` with the stored pair and default projection and template. The renderer chooses only `savedFor`; it cannot change the pair.
  - **"Save for" defaults to this Connection only.** This differs on purpose from X26 §5, which defaults to the Family: the Agent was given this one Connection, and a Family rule would reach Connections it never saw. When the Connection is in a Family, the Family is one choice away.
  - When the check found no resolving sample, the button reads **Add anyway**. It is never disabled by the check.
  - The Proposal becomes `accepted` with `rule_id` and `saved_for`, and a toast names the rule.
- **Not now** (`agentProposals:later` `{ id }`): `pending` becomes `later`. It leaves the strip and toasts and stays in Needs you under Not now until it expires. A `later` Proposal can be reopened to `pending` (`agentProposals:reopen` `{ id }`).
- **Decline** (`agentProposals:decline` `{ id }`): `declined`. Main appends the pair key to X26's `refs.discovery.never` (its caps and oldest-out rule apply), so neither discovery nor any Agent offers the pair again.

What the Agent learns through `get_proposal` is the status: `pending`, `later`, `accepted`, `declined`, `expired` or `obsolete`.

## 7. On the collection: the strip

On a collection tab's Documents view, an open `pending` Proposal whose source namespace is that tab's, on the tab's Connection, shows in X26's strip under the Filter Bar:

- "**laptop-claude** proposes a Reference Rule: **`orders.customerId` → `customers._id`**" ("**laptop-claude** and 1 other Agent propose …" when several back it), the reasons as in §5, the check, and **Add Reference Rule** (or Add anyway), **Not now**, **Decline**. A Family member also gets **Save for the Family**.
- X26 allows one strip per tab. A discovery suggestion from the user's own copy takes it first; the Proposal waits in Needs you and comes back when the strip is free. Several Proposals for one tab show one at a time, oldest first.
- Escape acts as Not now and calls `stopPropagation()`, as in X26.

Needs you and the toasts are [X30 §6 and §8](./X30-agents-mode.md).

## 8. IPC

Through the 5-file contract, with a `registerAgentProposalsChannels` call in `electron/main.ts`:

- `agentProposals:list` `{ status?: 'open' | 'decided', connectionId?, sessionId?, before?: { createdAt, id }, limit }`, `limit` at most 200, newest first, keyset-paged on `(created_at, id)` → Proposals with their backers and reasons decrypted for display. `sessionId` matches any backer's session.
- `agentProposals:check` `{ id }` → the §5 check result
- `agentProposals:accept` `{ id, savedFor: 'connection' | 'family' }`
- `agentProposals:later`, `agentProposals:reopen`, `agentProposals:decline` `{ id }`
- `agentProposals:changed-event` (push, `{ id, status }`): a Proposal was added, joined by another Agent, or changed status. The renderer lists again. Push channels end in `-event`, like `agentAccess:state-event`. Its `IPC_CHANNELS` key is `agentProposalsChangedEvent` and the renderer subscribes with `window.atelier.agentProposals.onChanged`, as `agentAccessStateEvent` pairs with `onState`.

No channel takes a secret. `agentProposals:accept` adds no power the renderer lacked, since `refs:create` already accepts any pair.

## 9. Acceptance criteria

- `propose_reference_rule` creates one `pending` row and never a Reference Rule. No path creates a rule from a Proposal except `agentProposals:accept`.
- Each refusal in §4.1 returns its code. A Proposal on a shared Connection that is not open is refused `NOT_OPEN` and makes a Connection request (X27 §16.6).
- A repeat of an open pair by the same token returns the same id and writes nothing. The same pair from another token adds that token as a backer and returns the same id, which `get_proposal` then answers for it. A token backing 20 open Proposals is refused `PROPOSAL_LIMIT` for a new or joined Proposal, and still gets the id back when it repeats a pair it already backs.
- A pair on the Never list is refused `PROPOSAL_DECLINED`, and Decline adds the key to `refs.discovery.never`.
- Accept uses the stored pair, defaults to this Connection, and refuses a Proposal that is no longer open or whose source field gained a rule.
- `get_proposal` reports the status to the Proposal's backers only.
- Proposals expire after 30 days, become obsolete when a rule covers the source field, and are pruned 90 days after a decision.
- The reason is stored sealed, capped at 500 characters, and rendered as plain text with no markup or link.
- The check reads at most three source and three target documents, on the user's client, only while the Connection is open, and never changes the Proposal.
- Every call to either tool writes an Agent Read Log row.
- The strip shows a pending Proposal on its source collection, yields to an X26 discovery suggestion, and Escape stops propagation.

## 10. Test cases

**Unit**

- `agent-proposal-input.spec.ts`: field path rules (empty segment, `$` prefix, numeric segment, 255 characters), unsafe characters in a name and the reason (a line feed and a tab allowed in the reason only), same-field refusal, reason length.
- `agent-proposal-lifecycle.spec.ts`: each transition in §3, expiry with an injected clock, obsolete on an effective rule, deleted Connection.
- `reference-discovery.spec.ts` (X26's pair-key cases): the Proposal's key equals X26's for the same pair.

**Integration**

- `agent-proposals.spec.ts`, through an in-process MCP client:
  - each §4.1 check and its code, in order;
  - dedupe for one token, and a second token joining as a backer with its own reason;
  - the 20 cap counting backed Proposals, and a repeat at the cap returning its id;
  - `get_proposal` for both backers, and unknown for a third token;
  - the same response whether a Proposal is new or joined;
  - accept for the Connection and for the Family through `ReferenceRulesService`;
  - decline writes the Never key, and a re-proposal is refused;
  - the reason is encrypted at rest;
  - pruning;
  - a log row per call.
- `agent-proposal-check.spec.ts` (`mongodb-memory-server`): 3 of 3, 1 of 3, no field, and a closed Connection that is never connected.

**Component**

- `agent-proposal-strip.spec.tsx`, with a stateful wrapper: the strip shows a pending Proposal on its source tab; Add calls `agentProposals.accept` with `savedFor: 'connection'` by default; Add anyway after an empty check; Not now and Never; yields to a discovery suggestion; Escape with `stopPropagation`, proved by a parent spy; a reason holding `<b>` and a URL renders as literal text.

**E2E**

- An Agent proposes `orders.customerId → customers._id` through the built bridge. The strip appears on `orders`; Add Reference Rule creates the rule; the next `get_proposal` returns `accepted`; and following a reference in `orders` opens the customer.

## 11. Definition of done

All eight gates in `CLAUDE.md` § Definition of done apply: a migration, IPC, main-process code and UI. The new pure modules (input validation, the lifecycle) join `stryker.config.json`'s `mutate` list at 90% or higher.
