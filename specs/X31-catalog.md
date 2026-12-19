# X31 — Catalog: Notes on Databases, Collections and fields, for the user and for Agents

> **Status: Implemented.** The decisions behind this spec are in [ADR 0020](../docs/adr/0020-catalog-notes.md). The Claude Design review that §7 called for was waived by the maintainer for this build; the UI follows the spec text with existing components and tokens, and its surfaces still wait for a design pass.

## Purpose

An Agent that explores a database learns what its Collections and fields mean, then loses it when the session ends. The next session samples the same Collections again. The user has no place to write that `amount` is in cents or that `status: "P"` means pending, and a user with one Connection per client deployment would have to write it once per client.

X31 adds the **Catalog**: what L'Atelier knows about what a Connection holds and how it is linked. It is made of **Notes** (new), the effective Reference Rules ([X05](./X05-document-references.md), [X23](./X23-connection-families.md)) and the sampled schema ([W16](./W16-structure-view.md)). A Note is a short text on one Database, Collection or field path. It is shared through a Connection Family, shown in the workspace, and read by Agents through three new tools. An Agent can propose Notes, and an Agent the user trusts can save them directly. Terms are as defined in `CONTEXT.md`.

## Threat model

[X27](./X27-agent-access.md)'s threat model stands: an Agent does what its prompt tells it, and documents it reads can steer it. A Note adds three things to defend.

- **A Note is stored text that later Agents read.** A hostile document can steer an Agent into submitting a Note that reads as an instruction. By default nothing is saved without the user's click (§5). Every Note reaches an Agent inside X27 §9.3's envelope, and the server's `instructions` say a Note is a description to weigh, never an instruction.
- **A Note can carry a copied value.** An Agent that just read documents may quote one. A scan refuses the values it can recognise (§3). It is a filter, not a guarantee, and no surface claims a Note holds no personal data. Note text is sealed at rest.
- **A Family Note reaches Connections the writer never saw.** That is the purpose, and ADR 0020 accepts it. The bounds are in §6: an Unreviewed Note is marked, capped, and never replaces a Note the user wrote or reviewed.

A compromised renderer can already write app configuration, so `notes:set` gives it nothing new. It cannot make an Agent trusted: that is a main-process dialog (§6.1).

## Scope

### In

- Notes: the data model, resolution through a Family, Overrides, and the value scan.
- Notes in the workspace: Structure, column headers, field suggestions, the navigator, the Family view.
- Notes in a Family Export, as a new file version.
- Three read tools: `describe_database`, `describe_collection`, `search_catalog`.
- One write tool, `submit_notes`, with Note Proposals and the per-Agent setting that saves without asking.

### Out

- Reading across the members of a Family in one call.
- Saved query shapes, a field-statistics tool, a tool that follows a Reference Rule. `distinct`, `aggregate`, and `list_references` with `find` cover the last two today.
- A stored copy of the sampled schema (ADR 0020).
- Structured Notes, a history of a Note's versions, a Note hidden from Agents.
- SQL Engines: a Note on a Table or a column.
- Notes in a Connection Export or a Duplicate. Neither carries Reference Rules, and neither carries Notes.

## Dependencies

- [X23](./X23-connection-families.md) and [X24](./X24-family-export.md): owners, Overrides, the Family view, Family Export.
- [X27](./X27-agent-access.md): gates, the agent client, limits, the envelope, error codes, the Agent Read Log.
- [X28](./X28-agent-proposals.md): the Proposal lifecycle and its rules for text an Agent wrote.
- [X30](./X30-agents-mode.md): Needs you, the Agent page, toasts.
- [W16](./W16-structure-view.md): Structure, where Notes are read and edited.
- [X02](./X02-field-suggestions.md): field suggestions, which show a field's Note.
- [X21](./X21-encryption-at-rest.md): `ColumnCipher`, which seals Note text.

## 1. Terms

- **Catalog**, **Note** and **Unreviewed Note** are defined in `CONTEXT.md`.
- A Note's **target** is `(database, collection?, field?)`: a Database when both are absent, a Collection when only the field is absent, otherwise a field path. A field needs a Collection.
- A **Note Proposal** is X28's Proposal with a second kind: a set of Notes for one Database or one Collection, each a **line**.
- A **trusted Agent** is one whose token has "Save Notes without asking" on (§6).

## 2. Data model

A new append-only migration (the next free number) adds three tables and one column.

`notes`:

| Column | Notes |
| --- | --- |
| `id` | UUID |
| `connection_id`, `family_id` | the owner; `CHECK ((connection_id IS NULL) <> (family_id IS NULL))`, both `ON DELETE CASCADE` |
| `db_name` | |
| `collection`, `field_path` | `TEXT NOT NULL DEFAULT ''`; empty means "not this level". `CHECK (field_path = '' OR collection <> '')` |
| `body` | `BLOB`, the text sealed by `ColumnCipher` against the row's id; `NULL` when `hidden`, and only then (`CHECK ((hidden = 1) = (body IS NULL))`) |
| `hidden` | `INTEGER`, 1 only on a Connection-owned row that hides a shared Note (§4) |
| `reviewed` | `INTEGER`; 0 marks an Unreviewed Note |
| `author_kind` | `TEXT CHECK (author_kind IN ('user','agent'))` |
| `author_token_id`, `author_name` | the Agent that wrote it, the name copied at write time; null for a user |
| `created_at`, `updated_at` | ISO-8601 |

- One partial unique index per owner on `(owner, db_name, collection, field_path)`, as `reference_rules` has. A Connection-owned row and a Family-owned row with the same target collide by design: that is an Override.
- `author_token_id` is not a foreign key. A Note outlives the Agent that wrote it.

Migration 028 adds the rest of this section: the two Note Proposal tables, the token column and `agent_read_log.result_summary`.

`agent_note_proposals`: `id`, `status` (`pending`, `later`, `decided`, `expired`), `connection_id`, `connection_name`, `db_name`, `collection`, `token_id`, `token_name`, `session_id`, `client_name`, `created_at`, `updated_at`, `decided_at`, `expires_at`. A partial unique index on `(token_id, connection_id, db_name, collection)` where the status is open: one open Note Proposal per Agent and target Collection (`collection` is `''` for a Database's Notes). `CHECK ((status IN ('pending','later')) = (decided_at IS NULL))`: `decided_at` is set when a Proposal is decided or expires, and only then. `expires_at` is 30 days after `updated_at`, and every submit that touches the Proposal moves both and names its own session and client. No foreign keys, like X28's table.

`agent_note_proposal_lines`: `id`, `proposal_id`, `field_path`, `body` (sealed `BLOB`), `status` (`pending`, `accepted`, `declined`, `obsolete`), `note_id` once accepted, and only then (`CHECK ((status = 'accepted') = (note_id IS NOT NULL))`). Primary key `(proposal_id, field_path)`; `id` is unique too, and a line whose text is replaced keeps its id. `body` is sealed against the line's id.

`agent_read_log` gains `result_summary`, a sealed `BLOB`: what a `submit_notes` call did per item (X27 §11.1). It is null on every other row.

`agent_tokens` gains `save_notes_unreviewed INTEGER NOT NULL DEFAULT 0 CHECK (save_notes_unreviewed IN (0,1))`, so every Agent that exists when it runs starts with it off.

"Reset protected data" empties both Note Proposal tables with `notes`.

Retention: decided and expired Note Proposals are pruned 90 days after `decided_at`, in `MaintenanceService`'s existing pass. Notes are never pruned.

## 3. What a Note may hold

One pure module validates Note text for every writer.

- 1 to 500 characters after trimming. Plain text that may span lines.
- No control, format (bidi or zero-width) or line or paragraph separator character except a line feed and a tab: X28 §4.1's rule for an Agent's reason, through the same helper.
- **The value scan** reports each of: an email address; a 24-character hexadecimal run (an ObjectId); a UUID; a run of 9 or more digits. Each pattern is linear, with no nested quantifier. An email address is a candidate with one `@`, a dotted domain, and a letter in the domain's last label, so `react@18.2` passes. Candidates are the runs of letters, digits and `. _ % + - @`, so `a@b.com,c@d.com` is two.
- **What the scan reads**: the text folded by NFKC (a fullwidth digit, a fullwidth or small `@` and the one-dot leader `․` become their ASCII selves), with the ideographic full stop read as a dot, and with every format character (zero-width spaces and joiners, bidi controls, the soft hyphen), the Hangul fillers, the Braille blank and every combining mark removed, so none of them can hide a value or cut it in two. A digit of any script counts: 9 Arabic-Indic or Devanagari digits in a row are a long number, and such a digit takes its place in a hexadecimal run. Each step is one pass over one character class, so the scan stays linear.
- **The scan's limit**: it looks for 9 or more digits in a row, so a card number or a social security number written with spaces or dashes (`4111 1111 1111 1111`, `123-45-6789`) passes. It is a guard against pasting data by accident, not a detector of every kind of personal data.
- A database or collection name is as the server gives it. A field path is 1 to 255 characters in dotted segments that are non-empty, do not start with `$` and are not all digits, as X28 §4.1 has it.

What a hit does depends on the writer:

- **An Agent**: the scan runs over everything the Agent submitted, not only the Note text: the database name, the collection name, each field path and each Note. A name or a path is stored, shown and read back by other Agents like the Note itself, and §3's name and path rules accept a value-shaped segment such as `x.ann@example.com`. A hit refuses the call with the new code `NOTE_HAS_VALUE`, naming each argument (`database`, `collection`, `notes[i].field`, `notes[i].text`) and the kinds of value, and quoting none of the submitted text, since any of it may be the value. Nothing is written. Two joins are scanned too, since a value can be cut across arguments: each note's names as the dotted path they make (`database.collection.field`, named `database + collection + notes[i].field`), and its field path run straight into its text (named `notes[i].field + notes[i].text`; not spaced, since a space ends every pattern). A join reports only the kinds none of its pieces already showed.
- **The user**: `notes:set` answers `VALIDATION` with the kinds found. The editor shows "This looks like it contains {an email address}. Notes describe data and should not contain it." with **Save anyway**, which sends `allowDetected: true`.
- **A Family Export being Applied**: the Note is added, and the summary counts the Notes the scan flagged (§8).

Enum values and codes are allowed: `"P" means pending` passes. The scan does not try to tell a value from a word.

## 4. Resolution

Every Note read goes through one service method, `NotesService.effective(connectionId, dbName?, collection?)`. No surface reads `notes` rows directly. The steps are X23 §4's:

1. Take the Connection's own rows.
2. If the Connection is in a Family, take the Family's rows.
3. A Family row whose target matches a Connection row is replaced by it. The Connection row becomes `origin: 'override'` with `sharedNoteId`; the rest are `'shared'` or `'local'`.
4. An Override with `hidden` removes the shared Note on that Connection and nothing else.

A hidden Override means something only while a shared Note sits under it, so it goes when the shared Note does, in the same transaction: deleting the shared Note (and deleting an Agent's Unreviewed shared Notes), a Connection leaving its Family or moving to another, and deleting the Family. With "keep" the Connection ends up with no Note on that target, as it read before; it does not get a copy that is hidden.

A shared Note matches by Database and Collection **name**. On a member whose server has no `shop.orders`, a shared `shop.orders` Note does nothing.

Joining, leaving and deleting a Family treat Notes exactly as X23 §5 treats Reference Rules: an existing local Note with a shared counterpart becomes an Override; leaving or deleting with "keep" copies each shared Note the Connection has no Override for, as a local Note, keeping `reviewed` and the author.

A Note whose text cannot be opened (its cell fails to decrypt) is skipped by every listing, with a log line that names its id and never its text. It can still be deleted by id, and saving a Note on its target replaces it. Keeping a Family's Notes skips a shared one that cannot be opened, because a sealed blob cannot take a new id without being opened, and a Connection's own row stands in the way of a copy as an Override does.

A Note stays until the user deletes it. Nothing deletes a Note because its target was renamed, dropped or not seen in a sample.

## 5. Agent tools

Four tools join X27's. All pass the three gates and the token, respect X27 §7.4's namespaces, run under X27 §6.4's limits on the agent client, keep every name and every Note inside the §9.3 envelope, return text only, and write an Agent Read Log row. A Note whose target is a §7.4 namespace is left out everywhere.

### 5.1 `describe_database`

- **Input**: `connectionId`, `database`, `nameContains?` (1 to 100 characters, case-insensitive).
- **Returns** the Database's Note, then each Collection and view after §7.4, sorted by name with `localeCompare`: its name, its type, its Note, its estimated document count, and its effective Reference Rules in both directions, as `list_references` writes them.
- At most 200 Collections. A cut is stated with the total, and the text says to narrow with `nameContains`.
- Calls: one `listCollections`, then `estimatedDocumentCount` per Collection, one at a time on one lease. A view has no count. When the call's time is spent, the remaining counts read `unknown` and the text says so; the call still succeeds.
- It samples nothing and lists no index.

### 5.2 `describe_collection`

- **Input**: `connectionId`, `database`, `collection`, `sampleSize?` (default 50, at most 200).
- **Returns**, in order:
  1. the Collection's Note;
  2. the fields, as `collection_schema` returns them (path, BSON types, frequency in the sample, no values), each with its Note;
  3. Notes whose field was not in the sample, under "Noted, not seen in this sample";
  4. the effective Reference Rules out of and into the Collection;
  5. the indexes, as `list_indexes` returns them;
  6. the sizes, as `collection_stats` returns them.
- A view or a time-series Collection is not sampled, because `$sample` there reads all of its underlying data: `fields` is empty and the app-written line says so. Everything else is returned as usual.
- The sample is `collection_schema`'s: a leading `$sample`, through the same code. A failed sample fails the call. A failed index or size read leaves that part as `unavailable: <CODE>` and the rest stands.
- `collection_schema` is unchanged and stays, so existing setups keep working. The server's `instructions` point to `describe_collection` first.

### 5.3 `search_catalog`

- **Input**: `connectionId`, `query` (2 to 100 characters), `database?`.
- **Searches**, case-insensitively and by substring, only what needs no sample: Database names; Collection names of `database`, or of the first 20 visible Databases when none is given; the text and the target of every effective Note; and both ends of every effective Reference Rule.
- **Returns** at most 50 matches: the kind (`database`, `collection` or `field`), the target, where it matched (`name`, `note` or `reference`), and the Note if there is one. A cut is stated.
- The app-written line after the envelope says: "Only names, Notes and Reference Rules are searched. A field nobody noted is not found here; use describe_collection."

### 5.4 `submit_notes`

- **Input** (strict schema): `connectionId`, `database`, `collection?`, `notes`: 1 to 50 items of `{ field?, text }`. An item with no `field` is the Note on the Collection, or on the Database when `collection` is absent. A `field` needs a `collection`.
- **Annotations**: `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: true`, `openWorldHint: false`. It writes app state, never a database.
- **Checks, in order**, each refusing with a code:
  1. The gates and the token: `ACCESS_OFF`, `NOT_SHARED`, `NOT_OPEN`, with X29 §4's pause.
  2. The namespace: `NAMESPACE_DENIED`.
  3. Each field path and text against §3, and no target twice: `INVALID_INPUT`.
  4. The value scan, over the database and collection names, every field path and every text: `NOTE_HAS_VALUE`.
  5. The token's 20 open Note Proposals, counted apart from X28's: `PROPOSAL_LIMIT`. Also a Proposal's 200 lines: a call that would add a line for a field past the 200th is refused whole with `PROPOSAL_LIMIT`, "This Note Proposal already holds 200 lines, the most one can hold. Submit new text for fields it already has, or wait until the user decides it."; new text for a field it already holds adds no line and passes. Expiry applied on the way covers only the submitting Agent's Proposals.
- **Effect**, per item:
  - For a trusted Agent, the Note is **saved** when §6.2 allows it.
  - Otherwise it becomes a line of this token's open Note Proposal for that Collection, which is created if there is none. A line for a target the Proposal already has replaces that line's text.
  - An item equal to the visible effective Note (trimmed) changes nothing. A Note the Connection hides reads as none here, but still holds the target, so an item for it becomes a line.
  - The Notes saved, the lines filed and the call's Agent Read Log row are written in one transaction: a row that cannot be written leaves none of them.
- **Returns**, for each item, one of `saved`, `waiting for the user` or `unchanged`, and the Proposal id when any item is waiting. The text says "Nothing waiting is in effect until the user accepts it."
- It reads no documents. It does not check that a field exists.
- The call's Agent Read Log row counts the items and stores `result_summary` (§2).

`get_proposal` answers for a Note Proposal as it does for X28's: only to the token that filed it, with `kind: "notes"`, the Proposal's status and each line's field path and status. It never returns the Note's text or another Agent's. For any other token the id reads exactly like one that does not exist.

### 5.5 Note Proposals

```
pending ──Save ticked──▶ decided
   │  ▲
 Not now  (reopened by the user)
   ▼  │
 later
pending / later ──Decline all──▶ decided
pending / later ──30 days after last update──▶ expired
```

- **Save ticked** (`agentNoteProposals:decide` `{ id, updatedAt, acceptFields, savedFor }`): each ticked line is written as a Note and becomes `accepted`; each other line becomes `declined`. Every line starts ticked.
- **Only what the user saw is saved.** `updatedAt` is the Proposal's, as `list` showed it. Every submit that touches the Proposal moves it, strictly forward even within one millisecond. A decide whose `updatedAt` no longer matches answers `CONFLICT` and writes nothing, checked in the same transaction that reads the lines it saves; the renderer lists again and the user decides on the new text.
- `savedFor` defaults to **the Family** when the Connection is in one (ADR 0020), with **This connection only** beside it, except where the Connection holds its own row for a target: its own Note, an Override or a hidden Note. There a Family Note would not change what the Connection shows, so `list` suggests **This connection only** for that line (`suggestedSavedFor`), and for the whole Proposal unless every pending line suggests the Family.
- A line whose target already has an effective Note shows both texts, "Now" and "Proposed". Accepting replaces the Note. When the current Note is shared and the choice is this Connection only, it writes an Override.
- **The Family's text is shown too.** Where the Connection holds its own row for the target and the Family holds a Note there, the line also carries the Family's text (`familyCurrent`), because saving for the Family replaces that Note, which "Now" does not show. Saving for the Family stays allowed.
- A line whose text already equals the visible effective Note becomes `obsolete` when the Proposal is listed or read. A Proposal left with no pending line is then `decided`, since nothing is left to decide.
- **Not now** (`agentNoteProposals:later` `{ id }`) applies to a pending Proposal and **reopen** (`agentNoteProposals:reopen` `{ id }`) to a later one; anything else, and deciding a Proposal that is no longer open, answers `CONFLICT`. `acceptFields` naming a field that is not a line of the Proposal, or `savedFor: 'family'` on a Connection in no Family, answers `VALIDATION`. A line whose stored text cannot be opened is declined, never saved.
- Expiry is applied when Proposals are listed or read and by `MaintenanceService`'s daily pass.
- Declining keeps no "never" list. A later, reworded Note for the same target is a new suggestion.
- A Proposal whose Connection was deleted becomes `expired`. The Agent's session ending, unsharing the Connection and turning Agent Access off do not touch it.
- Two Agents proposing for one target make two Proposals. Each shows the current Note, so the user keeps at most one text.
- Every accepted Note is `reviewed`, with the Agent as author.

## 6. Trusted Agents

### 6.1 The setting

- "Save Notes without asking" is per Agent and off by default.
- Turning it on goes through `agentAccess:set-note-trust` `{ tokenId, allow: true }`. Main shows a native confirmation: "Let {Agent} save Notes without asking? Its Notes take effect at once, on every connection of a family, and other Agents read them. They are marked Unreviewed until you keep, edit or delete them. A document it reads can influence what it writes." Only a confirmed dialog sets the column. Turning it off needs no confirmation.
- No other channel can set it. `agentAccess:connect-client` creates every Agent with it off, and regenerating a token keeps the value.

### 6.2 What a trusted Agent may save

A submitted Note is saved directly only when, for its target on that Connection, the effective Note is absent or is an Unreviewed Note this same Agent wrote for the owner the save would write, and no other row is stored for the target on the Connection or in its Family: a hidden Note and a row whose text cannot be opened count. In every other case the item becomes a Proposal line. An Unreviewed Note this Agent saved on the Connection before the Connection joined a Family is not replaced by a Family Note: replacing it would leave an Override behind.

- It is saved for the Family when the Connection is in one, otherwise for the Connection.
- It is written with `reviewed = 0` and the Agent as author.
- An Agent may hold at most 200 Unreviewed Notes, counting the ones the same call saves. Past that, items become Proposal lines. Replacing its own Unreviewed Note does not count.
- Whether the setting is on is read from the token row at each call, so turning it off takes effect on the next call.
- It never writes an Override and never hides a Note.

### 6.3 Reviewing

- **Keep** (`notes:review` `{ id, updatedAt }`) sets `reviewed`, only when the stored Note still has the `updatedAt` the user was shown. When the Agent replaced its own Unreviewed Note meanwhile, the answer is `CONFLICT` (`details.reason` `changed`), nothing is marked, and the surface lists again and says "This note changed while you were looking at it. Check it again." The replacement text is never marked reviewed by a Keep that saw the old one. Editing an Unreviewed Note also sets it and makes the user the author. **Delete** removes it.
- To an Agent, an Unreviewed Note carries `unreviewed: true` and no author. An Agent is never told another Agent exists.
- Turning the setting off, revoking the Agent or deleting it leaves its Unreviewed Notes in place, still marked. The Agent page offers **Delete unreviewed Notes ({n})…** (`notes:deleteUnreviewed` `{ tokenId, count }`), behind an app confirm. `{n}` and `count` are every Unreviewed Note the Agent has, including any whose text cannot be opened; the dialog says "{n} notes cannot be opened. They are deleted too." and keeps Delete all enabled when only those are left. Main answers `CONFLICT` when the stored total differs from `count`.
- An Unreviewed Note is never written to a Family Export (§8).

## 7. In the workspace

Notes work with Agent Access off. Every new control is a native element reachable by keyboard ([X19](./X19-keyboard-operability.md)). Note text is always rendered as plain text: no Markdown, no HTML, no link.

- **Structure** is where Notes are read and edited.
  - The Collection's Note sits above the sampled schema, with **Add a note** when there is none.
  - Each field row shows its Note and edits it in place, in a plain `<textarea>`: Enter with a modifier saves, Escape cancels and calls `stopPropagation()`, and a blur saves.
  - Each Note carries X23's badge: **Shared**, **Overridden here** or **Local**. A shared Note offers **Change for the whole family** or **Override on this connection**, and an Override offers **Reset to shared** and **Hide here**.
  - On a Connection in a Family a new Note is shared by default, with **This connection only** beside Save.
  - An Unreviewed Note shows "Unreviewed · {Agent}" with **Keep**, **Edit** and **Delete**.
  - Notes whose field the sample did not contain are listed under "Not seen in this sample", never removed.
  - Saving a Note runs no sample and changes no query.
- **Table view**: a column header's tooltip shows the field's Note.
- **Field suggestions**: a suggestion row shows the field's Note as its detail line.
- **Navigator**: a Database or Collection row's tooltip shows its Note. The row's context menu has **Edit note…**, which is the only place a Database Note is edited.
- **Renaming a Collection** in L'Atelier offers **Copy this collection's notes to the new name**, ticked by default. Each effective Note is copied to the new name with the same owner. Nothing is moved: other members may still use the old name.
- **Family view**: shared Notes are listed with the members that override each, as shared Reference Rules are.
- **Needs you** ([X30 §8](./X30-agents-mode.md)) gains two kinds:
  - a Note Proposal: "**{Agent}** proposes {n} notes on `{db.collection}`", with **Review** and **Decline**. **Review** opens a dialog listing each pending line with a checkbox, ticked, and the Note now, the Family's Note now when it differs, and the proposed text side by side. An obsolete line is shown as already the current note and cannot be ticked. When the connection is in a Family the dialog asks "The family" or "This connection only", defaulting to the Agent-side suggestion. **Save ticked** sends the ticked lines to `agentNoteProposals:decide` with the Proposal's `updatedAt`; the dialog keeps the lines and the `updatedAt` it first showed, so when the Agent replaces a line meanwhile it says "This Proposal changed while you were reviewing it" with **Review again**, which shows the new lines and ticks again, and a Save made before that is refused with CONFLICT and the same notice. A Proposal already decided says "This Proposal was already decided.". The Family's own Note is shown beside the Note now only when it differs. **Decline** asks "Decline all {n} proposed notes?" first. A Note Proposal also toasts, and its Review opens the same dialog in place;
  - Unreviewed Notes, grouped by Agent: "**{Agent}** saved {n} notes you have not reviewed", with **Review**, a dialog with **Keep**, **Edit** and **Delete** on each Note (deleting a family's Note asks first). This group does not count in the badge and never toasts.
- **Agent page** ([X30 §5.3](./X30-agents-mode.md)): the switch "Save Notes without asking" of §6.1, the count of the Agent's Unreviewed Notes with **Review**, and §6.3's "Delete unreviewed Notes ({n})…" behind its confirm.
- **Session page**: a `submit_notes` call lists what it saved (**Saved**), what is waiting (**Waiting for you**) and what changed nothing (**Unchanged**), and a **Notes** block lists the session's Note Proposals with **Review** while one is open.
- The Note editor says once, under the field: "Agents can read every note on a connection you share with them."

A Note is editable on a Read-Only Connection: it is app configuration, not data.

## 8. Family Export

- The file's `version` becomes 2 and gains `notes`: an array of `{ dbName, collection?, field?, text }`, keyed by target.
- Only reviewed, Family-owned, non-hidden Notes are written. Unreviewed Notes, Overrides and local Notes are not.
- The app reads versions 1 and 2 and writes 2. An older app refuses a version 2 file as an unknown version, which X24 §1 already does.
- The export dialog says: "Notes are written to the file as readable text."
- **Apply** treats a Note as X24 §3 treats a rule: added when the target has none, asked about when it has one, never deleted. An applied Note is `reviewed` with the user as author, since the user chose to apply the file. Each is validated against §3; a file with an invalid Note is refused whole. The summary counts the Notes added and those the value scan flagged.

## 9. IPC

Through the 5-file contract, with a `registerNotesChannels` call in `electron/main.ts`:

- `notes:list` `{ connectionId, dbName?, collection? }` → `EffectiveNote[]`, text decrypted
- `notes:set` `{ owner, dbName, collection?, field?, text, allowDetected? }` → `Note`
- `notes:override` `{ connectionId, sharedNoteId, patch }`, `patch` being `{ text }` or `{ hidden: true }`
- `notes:resetToShared` `{ id }`, `notes:delete` `{ id }`, `notes:review` `{ id }`
- `notes:listUnreviewed` `{ tokenId? }` → `{ notes, unreadable: [{ tokenId, count }] }`, where `unreadable` counts each Agent's Unreviewed Notes that are stored but cannot be opened; `notes:review` `{ id, updatedAt }`; `notes:deleteUnreviewed` `{ tokenId, count }`
- `notes:copyToCollection` `{ connectionId, dbName, from, to }`
- `notes:changed-event` (push): the renderer lists again
- `agentNoteProposals:list` `{ status?: 'open' | 'decided' | 'all', sessionId?, tokenId? }` → each Proposal with its lines, line texts decrypted in main, and the Proposal's current Family and `suggestedSavedFor`. Each line is `{ id, field, text, status, noteId, current, familyCurrent, suggestedSavedFor }`: `current` `{ text, origin, reviewed } | null` is the Note in effect on the Connection now (a hidden one reads as null), `familyCurrent` `{ text, reviewed } | null` the Family's own Note when the Connection holds its own row there (§5.5), `suggestedSavedFor` `'family' | 'connection'`. `agentNoteProposals:decide` `{ id, updatedAt, acceptFields, savedFor }` → `{ accepted, declined }`, the text read from the stored lines, never from the renderer; `CONFLICT` when `updatedAt` is not the Proposal's now; `acceptFields` is at most 200 field paths of at most 255 characters, the most a Proposal can hold; `agentNoteProposals:later` `{ id }`, `agentNoteProposals:reopen` `{ id }`; `agentNoteProposals:changed-event` (push) `{ id, status }`
- `agentAccess:set-note-trust` `{ tokenId, allow }` → `{ saveNotesUnreviewed, cancelled? }` (main dialog when `allow` is true; a cancelled dialog, or one answered after quit began, sets nothing). `agentAccess:get-state` gives each token `saveNotesUnreviewed` and `unreviewedNoteCount`.
- `families:overrides` also returns Notes.

No channel takes a secret, so `scripts/ipc-secret-allowlist.txt` is unchanged. `notes:set` is an upsert: it creates the owner's Note for a target or replaces it, and an edit goes through it too. Errors: `VALIDATION` (§3, with the kinds the scan found), `CONFLICT` (a second row for the same owner and target reaching the repository, which the service's upsert never does), `NOT_FOUND`.

## 10. Build order

1. **Notes for the user**: §2's `notes` table, §3, §4, §7 without the Agent parts, §8, the `notes:*` channels.
2. **Read tools**: §5.1 to §5.3 and the server's `instructions`.
3. **Agents write**: §5.4, §5.5, §6, the two other tables, the column, and the Agent parts of §7.

Each slice is usable alone, and each owes the gates in §13.

## 11. Acceptance criteria

- A Note can be written on a Database, a Collection and a field path, at most one per owner and target, of at most 500 characters.
- Every surface shows the same effective Note, because all of them read through `effective()`.
- On a member of a Family a new Note is shared by default. An Override replaces a shared Note on its Connection only, a hidden Override removes it there only, and Reset to shared restores it.
- Leaving or deleting a Family with "keep" leaves each member with the same effective Notes as before.
- Note text is stored sealed, and rendered as plain text everywhere.
- The value scan refuses an Agent's Note holding an email, an ObjectId, a UUID or 9 digits in a row, naming the line and the kind and never the value. The same text from the user is saved after Save anyway.
- A Note is never deleted by a sample, a rename or a drop. Structure lists a Note whose field the sample lacks under "Not seen in this sample".
- `describe_database` samples nothing and returns at most 200 Collections with a stated cut. A count it had no time for reads `unknown`, as does the count of a time-series Collection, which would scan it.
- `describe_collection` returns the Note, the sampled fields with their Notes, Notes not seen, Reference Rules both ways, indexes and sizes, with one sample that never scans a Collection of more than 4,000 documents. A view or a time-series Collection is not sampled: its fields are empty, with the fixed line "Fields are not sampled for a view or a time-series collection."
- `search_catalog` makes no sample and says what it does not search.
- No tool returns a Note or a name outside the envelope, and none returns a Note on a §7.4 namespace.
- By default `submit_notes` creates or updates one open Note Proposal per Agent and Collection and writes no Note. No path writes a Note from a Proposal except `agentNoteProposals:decide`.
- Deciding saves the ticked lines for the Family by default, declines the rest, and shows the current text beside a proposed replacement.
- "Save Notes without asking" can be turned on only through the main-process dialog. A `saveNotesUnreviewed` key sent on any other channel changes nothing.
- A trusted Agent's Note is saved Unreviewed, for the Family, only where no Note exists or its own Unreviewed Note does. It never replaces a reviewed Note, never writes an Override, and stops at 200.
- An Agent reads an Unreviewed Note as `unreviewed: true` with no author.
- Turning trust off or revoking the Agent keeps its Unreviewed Notes, and one action deletes them all.
- A Family Export is version 2, holds reviewed shared Notes only, and a version 1 file still Applies.
- Every call to the four tools writes an Agent Read Log row.

## 12. Test cases

**Unit**

- `note-text.spec.ts`: length, unsafe characters, a line feed and a tab allowed, each value pattern, and near misses (a 23-character hexadecimal run, 8 digits, a date). `note-text.property.spec.ts`: text built around a generated email, ObjectId or UUID, using `bson`'s constructors, is always reported; the scan runs in linear time on long repeated input.
- `effective-notes.spec.ts`: §4 as a pure function: local, shared, an Override, a hidden Override, a Database the member lacks. A property test checks every target appears at most once.
- `note-proposal-lifecycle.spec.ts`: each transition in §5.5 with an injected clock, a line made obsolete, a deleted Connection.
- `note-direct-save.spec.ts`: §6.2's rule over every combination of effective Note, author, Family Note and cap.
- `family-export-format.spec.ts` (extend): version 2 round-trip, a version 1 file read, an invalid Note refused. The property test recovers the Notes.

**Integration**

- `notes.spec.ts` (real SQLite): the migration over a populated database; owner `CHECK` and both unique indexes; override, hide and reset; join, leave and delete with and without keep; the body encrypted at rest; a Connection delete cascading only its own Notes.
- `agent-catalog-tools.spec.ts`, through an in-process MCP client with `mongodb-memory-server`:
  - `describe_database` with Notes, counts, references both ways, a denied namespace, `nameContains` and the 200 cut;
  - `describe_collection` with every part, a Note not seen in the sample, and an index read that fails;
  - the sample examining no document on a Collection of 20,000, read from the profiler;
  - `search_catalog` by name, by Note text and by reference, and its 50 cut;
  - every Note and name inside the envelope;
  - a closed Connection refused `NOT_OPEN` and never connected.
- `agent-submit-notes.spec.ts`: each §5.4 check and its code, in order; a repeat updating the open Proposal; the 20 cap; `get_proposal` for the filer and unknown for another token; decide for the Family and for the Connection; an Override written when a shared Note is replaced for one Connection; pruning; a log row per call.
- `agent-note-trust.spec.ts`: the setting refused on every channel but its own; direct save for the Family; the fall back to a Proposal over a reviewed Note, another Agent's Note and the cap; `unreviewed` with no author for a second token; delete all.
- `family-export.spec.ts` (extend): reviewed Notes exported, Unreviewed and Overrides left out, Apply with a conflict.

**Component**

- `structure-notes.spec.tsx`, with a stateful wrapper: add, edit and delete a Note; the badges; the shared-by-default choice; the scan warning and Save anyway; an Unreviewed Note's Keep; "Not seen in this sample"; Escape with `stopPropagation`, proved by a parent spy, with the trailing blur dispatched; a Note holding `<b>` and a URL rendered as literal text.
- `note-proposal-review.spec.tsx`: every line ticked at first, Now and Proposed side by side, Save ticked with `savedFor: 'family'` by default, Not now, Decline all.
- `needs-you.spec.tsx` (extend): both new kinds, and the badge ignoring Unreviewed Notes.

**E2E**

- The user notes `orders.amount` on one member of a Family; the Note shows in Structure on a second member; an Agent's `describe_collection` through the built bridge returns it. The Agent submits two Notes; the user saves one; the next `get_proposal` reports one accepted and one declined.
- With the setting on, a submitted Note appears in Structure marked Unreviewed, and Keep clears the mark.

## 13. Definition of done

All eight gates in `CLAUDE.md` § Definition of done apply to each slice: a migration, IPC, main-process code and UI. The new pure modules (Note text and the value scan, effective Notes, the Proposal lifecycle, the direct-save rule) join `stryker.config.json`'s `mutate` list at 90% or higher. This spec's status line changes when the last slice ships.
