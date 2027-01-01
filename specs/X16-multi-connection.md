# X16 — Multi-connection Data View

> **Status: Implemented.** §1–§13 shipped, §13 being the Connection header (always drawn from 2026-12-17, first the conditional group chip, and gone again on 2026-12-18: [W01 §16](./W01-workspace-shell.md)), the breadcrumb as the Switcher's trigger, the Switcher and Connections table rows; where it names a part of §4.4 or §4.6, §13 is what ships.

## Purpose

Let a person work against several MongoDB servers at once. Today the Data View browses exactly
one **Active Connection**; switching to another closes the first one's tabs. Comparing Prod with
Staging means losing your place, twice.

This spec retires the Active Connection. Connection identity moves onto the tab, so one shared
tab strip can hold tabs from different Connections and the navigator can hold a root per
Connection.

Decided in [ADR 0006](../docs/adr/0006-multi-connection-data-view.md), which supersedes ADR 0001's
scope choice. Vocabulary — **Open Connection**, **Dormant Connection**, **Focused Tab** — is
defined in [CONTEXT.md](../CONTEXT.md). The UI shape was chosen from four prototype variants on
branch `prototype/multi-connection`; variant BS won.

## Scope

**In**

- Remove the single-active policy from `MongoPool` so several Connections stay connected.
- A Cancel action on a Connection that is still connecting.
- One navigator root per Connection in use (open, with a tab, or pinned: §4.2), as an accordion: one root expanded at a time.
- The Connection's colour as a spine down its navigator section and its strip header.
- One shared tab strip, tabs grouped by Connection behind a named header; drag is constrained
  inside a group.
- Dormant Connections: restored tabs and a greyed root with no data.
- Disconnect confirms, closes that Connection's tabs, and removes its root, unless the Connection is pinned: a pinned one keeps it below the rule.
- Read-only marker on the tab and on the root.
- A failed connect surfaces on the root, with Retry, and closes nothing.
- Retire `ui.workspace.activeConnectionId`.

**Out**

- A `workspace_tabs` migration. `is_active` and `position` stay global and stay correct — see
  §5.
- A restore-tabs-on-launch setting. De-scoped; tracked separately (P2, S).
- Per-Connection tab *groups* as a data model. Grouping is presentation only.
- Any change to read-only enforcement. It stays in the main process, per ADR 0005.
- SSH tunnelling. Still not implemented; no per-connection port allocation exists to revisit.

## Dependencies

- [ADR 0006](../docs/adr/0006-multi-connection-data-view.md) — the decision.
- [ADR 0005](../docs/adr/0005-read-only-connection-enforcement.md) — read-only stays main-process.
- [F05](./F05-mongo-client-pool.md) — the pool this changes.
- [W01](./W01-workspace-shell.md), [W02](./W02-db-collection-navigator.md) — the surfaces.

## 1. Where the single Connection is enforced today

**Corrected during implementation: three places, not two.** This section originally named
the first two below. The third was found only by trying to delete the other two and discovering
that tabs from a second Connection still would not survive.

**The pool.** `MongoPool.connect()` runs a preemption loop that disconnects every other
`connected`/`connecting` entry before starting this one. The pool is otherwise already keyed by
id — a `Map<string, Entry>`, with `getClient(id)`, `getDb(id, db)`, `disconnect(id)`. Every
main-process service already takes a `connectionId`.

**The renderer, which is the real one.** On every switch, `Workspace.tsx` awaits
`closeAll(keepConnectionId)` — whose semantics are "close all tabs *except* this Connection's"
 — behind a generation token and an in-flight refcount. Deleting the pool loop alone
changes nothing a user sees, because the renderer closes the other Connection's tabs anyway.

**The tab openers, which nothing named.** `closeTabsForOtherConnections` in
`src/state/workspaceTabs.ts` closed every other Connection's tabs after *each* `openCollection` /
`openAggregation` / `openScript`, with a comment citing "the 'one live connection at a time' product
decision". Deleting the pool loop and the switch teardown is not enough: with this in place, opening
a tab on B still closes A's, so "tabs from two Connections coexist in the strip" stays unreachable.

The preemption loop is not free to delete. Its comment records why it exists: connecting to B
force-closes a hung connect to A, which drains the driver's topology wait queue and makes the
stuck `client.connect()` reject at once. §4.3 replaces that escape hatch deliberately.

## 2. The model

A Connection is in exactly one of four states.

| State | Live client | Navigator root | Tabs |
|---|---|---|---|
| Saved | no | none, unless pinned: then dimmed, below the open roots | none |
| Open | yes | expandable, browsable | live |
| Dormant | no | collapsed, dimmed, **no data**, below the open roots | present, click to wake |
| Connecting / Failed | pending / no | root present, shows progress or the error | unchanged |

Transitions:

- Switcher click, tab click on a Dormant tab, or expanding a Dormant root → **connects**.
- Connect succeeds → Open. Connect fails → the root shows the error with Retry; nothing closes.
- Connect hangs → Cancel calls `disconnect(id)`.
- Disconnect (the button) → confirm → tabs close, and the root goes with them unless the Connection is pinned → Saved.
- Drops on its own (network loss, server restart) → **Dormant**. Tabs survive. With no tab open there is no place to hold, so it is Saved, and its root goes unless it is pinned.
- Launch → the Focused Tab's Connection connects; every other Connection with tabs → Dormant.

**Disconnect (the button) and disconnected (the state) do deliberately different things.** An
explicit action gets an explicit consequence; a failure preserves the user's place. There is no
confirmation to show for a network blip, and closing six tabs because Wi-Fi dropped is the
opposite of what this change is for.

## 3. User stories

1. As a developer, I want Prod and Staging connected at the same time, so that I can compare a
   document in one against the other without losing my place.
2. As a developer, I want each Connection to have its own navigator root, so that I can see what
   servers I am working against without opening a menu.
3. As a developer, I want one tab strip rather than one per Connection, so that ⌘-tabbing through
   my work does not depend on which server I am pointed at.
4. As a developer, I want each tab to say which Connection it belongs to, so that I never run a
   query against the wrong server.
5. As a developer, I want that label to be a name and not only a colour, so that two Connections
   in the same palette family stay distinguishable.
6. As a developer, I want tabs of the same Connection to sit together in the strip, so that the
   strip stays readable at a dozen tabs.
7. As a developer, I want a tab to stay in its own Connection's group when I drag it, so that a
   drop lands where I dropped it.
8. As a developer, I want only one navigator root expanded at a time, so that five Connections do
   not fight over the navigator's height.
9. As a developer, I want the Connection's colour carried down its navigator section, so that the
   tree and the strip read as one key.
10. As a developer, I want a Connection with no live client to look plainly different, so that I
    can tell at a glance which servers I am actually attached to.
11. As a developer, I want a Connection that has dropped to keep its tabs, so that a Wi-Fi blip
    does not destroy an afternoon's work.
12. As a developer, I want to click a tab of a dropped Connection and have it reconnect, so that
    recovery is one click and not a re-navigation.
13. As a developer, I want my tabs back after a relaunch even when they span three servers, so
    that quitting is not a decision.
14. As a developer, I want launch to stay fast however many Connections had tabs, so that
    reopening the app is never a wait on an unreachable host.
15. As a developer, I want a Connection that is still connecting to offer Cancel, so that a
    typo'd host does not lock me out for thirty seconds.
16. As a developer, I want a failed connect to explain itself on the Connection it failed for, so
    that I know which of my five servers is down.
17. As a developer, I want a failed connect to close nothing, so that a transient outage costs me
    nothing.
18. As a developer, I want to retry a failed connect from where the error is, so that I do not
    have to find the switcher again.
19. As a developer, I want clicking a Connection in the Switcher to just connect it, so that the
    app does not guess a Database and Collection on my behalf.
20. As a developer, I want the Switcher to show which Connections are connected, so that it
    doubles as the answer to "what have I got open".
21. As a cautious operator, I want Disconnect to tell me how many tabs it will close before it
    closes them, so that I do not lose work to a mis-click.
22. As a cautious operator, I want deleting a Connection to warn me once and not twice, so that I
    read the warning instead of clicking through it.
23. As a cautious operator, I want the read-only marker on the tab I am looking at, so that one
    marker in the title bar cannot lie to me about which server this is.
24. As a cautious operator, I want the read-only marker on the navigator root too, so that I can
    tell which of my open Connections is the dangerous one before I click anything.
25. As a developer, I want the command palette to open a Connection rather than switch to one, so
    that its wording matches what the app now does.
26. As a developer, I want a Dormant Connection to show no Databases and no Collections, so that
    I am never reading a stale tree and believing it is live.

## 4. Behavior

### 4.1 The pool

Delete the preemption loop in `MongoPool.connect()`. Connecting to B leaves A connected. Nothing
else in the pool changes: it is already keyed by id.

The two `'connection canceled'` guards in `getClient`/`run()` stop being dead defence — §4.3
makes them the live Cancel path.

### 4.2 The navigator

> Amended on 2026-12-28: the navigator lists the Connections in use, not every saved one.

One root per Connection in use, as an accordion: at most one root expanded, and expanding a closed
(Dormant or pinned Saved) root connects it first. A Saved Connection that is not pinned has no root;
it is reached through `+ Open connection` (§13.3).

- **Two sections.** Open roots (connected, connecting, failed) come first; below an inert 1px rule,
  the Dormant roots and then the pinned Saved ones, dimmed with the muted text colour (never
  opacity). While the collection Filter has text the closed roots are hidden. With no root to draw,
  the navigator says so and offers the Switcher. See
  [W01 §16.3](./W01-workspace-shell.md).

- The Connection's colour is a spine on the left edge of its whole section — header row and
  expanded subtree alike. Dormant and failed Connections get a muted rail, not their colour, so
  "has a live client" is readable without reading the status word.
- A root renders **no Databases and no Collections** unless its Connection is Open. Gate on the
  existing `isConnected` flag, never on the per-connection cache, which outlives a drop within a
  session. Only the per-Connection *expanded* boolean is persisted, so a launch-restored Dormant
  root has nothing cached to leak.
- A failed connect renders its message on the root with a Retry button. This is the single error
  surface for all three ways in: the Switcher row, a click on a Dormant tab, and expanding a
  Dormant root.
- A read-only Connection is marked on its root.
- Each Open root offers Disconnect (§4.6).

### 4.3 Connecting and Cancel

A Connection in `connecting` shows a Cancel action on its Switcher row and on its navigator root.
Cancel calls the existing `mongo:disconnect` for that id, which force-closes the in-flight client
and drains the driver's wait queue — the same mechanism the deleted preemption loop relied on.
No new IPC channel.

**A Disconnect or a Cancel holds.** After either, a read or a write on that Connection is refused
rather than opening a new client, until the user connects again or the app restarts: a listing the navigator sent just before the
Disconnect can be handled just after it. A client the app drops itself, as after an edit, is still
reopened by the next read.

### 4.4 The tab strip

> Amended on 2026-12-18 by [W01 §16](./W01-workspace-shell.md): the group header and its colour rule are gone; a dot on each tab names the Connection.

One strip. Tabs are grouped by Connection, each group behind a header carrying the Connection's
name, its colour and its read-only marker if set, and a colour rule under the group
([W01 §14.4](./W01-workspace-shell.md)). The header is drawn for every group, one Connection
included. "Database" elsewhere in this app's UI language for a group means Connection, not
`CollectionTab.dbName` — a Connection carries the only colour a group or a selected tab's
rule can draw on; `dbName` carries none, and grouping by it would put a Connection's tabs
across several unlabelled, same-coloured groups instead of one.

- Each tab shows its pin marker, its kind icon where it has one, label and close control (W01 §14.4).
- **Drag is constrained inside a group.** A tab reorders among its own Connection's tabs and
  cannot be dropped into another's. A tab's Connection is a property of the tab; dragging is not
  how you would change it.
- Grouping is presentation over the single global `position` order. See §5.
- Tabs of a Dormant Connection render muted and remain clickable; clicking one connects.

### 4.5 The Focused Tab

`is_active` already marks exactly one tab, globally, and the repo already flips it atomically.
That row is the Focused Tab, and its `connectionId` is the answer to "where am I".

- `src/state/activeConnection.ts` becomes the Focused Tab's Connection rather than a separately
  published Active Connection. `PaletteContext` follows.
- The pane of a tab whose Connection is not Open shows a "not connected" state with a Connect
  action, not a stale result grid.

### 4.6 Disconnect, delete, and the Switcher

- **Disconnect** confirms first, naming the Connection and counting its tabs
  ("this closes 3 open tabs") and where to open it again, then closes that Connection's
  tabs; its root goes with them, unless the Connection is pinned.
- **Delete** keeps its single existing confirmation, with the tab count added to the body. Two
  dialogs for one action is the thing people click through without reading.
- **A Switcher row click connects only.** It adds an expanded navigator root and opens no tab —
  opening one would mean guessing a Database and Collection. The row's "active" marker becomes a
  "connected" marker.
- Command palette wording: "Switch connection → X" becomes "Open connection → X".
- **Row content in the Switcher and the Connections table.** A connected Connection with a known
  server version shows a small `v{version}` badge in the Connections table, and in the Switcher
  in the host's tooltip (§13.3). The version is runtime-only and cleared on
  disconnect, so it never shows beside a disconnected row, and topology is not shown for the same
  reason. Connections can be pinned: in the Connections table pinned rows sort first (the rest keep
  their order), in the Switcher they have their own section (§13.3); both carry a pin glyph, as the
  navigator root does, and the pins persist in the `ui.connections.pinned` pref, an array of Connection ids
  that drops ids of deleted Connections when read. The pin toggle lives on the Connections
  table's open row (a toggle button named `Pin {name}` whose pressed state is `aria-pressed`; only the hover text flips to Unpin); the Switcher only shows the
  glyph.

### 4.7 Launch restore

- Restore the tab set as persisted.
- Connect the Focused Tab's Connection only.
- Every other Connection with at least one tab restores **Dormant**.
- Settings → Editor and startup carries a **Connect on launch** switch, stored under
  `ui.workspace.connectOnLaunch`. Unset means on. When it is `false`, the Focused Tab's Connection
  restores Dormant like the others: its tab shows the Connection pane with its Connect button, and
  nothing runs until the user connects, including the run W01 §14.10 gives that tab, which then
  happens once on that connect (#901).
- Retire `ui.workspace.activeConnectionId` and its restore path. The Focused Tab carries that
  identity. The one case the pref covered and tabs do not — a Connection left connected with no
  tabs — is a Connection that was not being used.

## 5. Types and schema

**No migration.** `workspace_tabs` already stores `connection_id` per row (migration 001), and
`is_active` and `position` are global. Both stay correct under this change:

- `is_active` marks the Focused Tab. There is one, globally, which is what the existing
  `clearActiveStmt` (`UPDATE workspace_tabs SET is_active = 0`) already enforces.
- `position` is the single stored order, and grouping is a render-time concern over it.

  **Corrected during implementation.** An earlier draft of this line claimed the in-group
  drag constraint keeps the rendered order and the stored order *identical*. It does not, and it
  cannot: once two Connections' positions interleave, a stored `c1, c2, c1` renders as
  `c1, c1 | c2`. Gathering every tab of a Connection into one group is required by §4.4, test
  case 9 and user story 6 — the alternative, grouping only consecutive runs, would render two
  chips for one Connection, which those forbid.

  No migration is owed anyway, and the reason is stronger than the claim it replaces: the rendered
  strip is a **deterministic function of the stored rows**, so it survives a relaunch unchanged
  without anything being persisted about groups. What the in-group drag constraint actually
  guarantees is narrower and still load-bearing — that a drag can only ever permute positions
  *within* one Connection's tabs, so a reorder the user performs inside a group is stored exactly
  as it is seen.

Renderer types gain a Connection runtime state — Open / Dormant / Connecting / Failed — derived
from the existing `mongo:status` stream plus "has tabs". No new persisted field.

`app_state` loses the `ui.workspace.activeConnectionId` key. Stale rows are harmless; nothing
reads it after this change.

## 6. IPC contract

**No new channels, no changed payloads.** Everything needed exists: `mongo:connect`,
`mongo:disconnect`, `mongo:status`, `mongo:status-event`, and the `tabs:*` family. Cancel is
`mongo:disconnect`. The change is entirely in what the renderer does with them and in the pool's
policy.

The IPC gate still applies — `npm run audit:ipc` plus the `ipc-channel-auditor` agent — because a
green script is not evidence the contract is whole.

## 7. Implementation decisions

- **`MongoPool`** — delete the preemption loop; keep everything else. Smallest possible change at
  this layer.
- **`src/state/workspaceTabs.ts`** — `closeAll` inverts from "close all except this Connection's"
  to "close this Connection's tabs". The `keepConnectionId` parameter and its empty-local fallback
 go with it.
- **`src/pages/Workspace.tsx`** — the switch machinery is mostly deleted rather than rewritten:
  `switchToConnection`, `switchConnection`, the generation token, the in-flight refcount, and the
  Active Connection derivation. What replaces it is a Connect action and a Disconnect action, both
  of which are ordinary and neither of which coordinates a teardown.
- **`src/pages/Workspace/DbCollectionNavigator.tsx`** — one root becomes N, as an accordion. The
  per-connection cache and per-connection expand pref already exist and stay; the render and the
  empty state are what change.
- **`src/pages/Workspace/TabStrip.tsx`** — grouping, headers, colour rule, in-group drag.
- **`src/state/activeConnection.ts`** and **`src/commands/PaletteContext.tsx`** — publish the
  Focused Tab's Connection.
- Read-only props keep coming from a Connection record; the record is now the Focused Tab's, and
  the root's badge reads its own. Enforcement is untouched — ADR 0005 keeps it main-process and
  keyed by `connectionId`, so the badge is a label and never the guard.

The prototype (branch `prototype/multi-connection`) is a primary source for the shape, not code to
promote. It was written under prototype constraints — no tests, no error handling — and the winner
is rewritten properly here.

## 8. Testing decisions

A good test here asserts what a person can see: a root is greyed and lists no collections, a tab
survived a drop, a confirm named three tabs. It does not assert that `closeAll` was called with a
particular argument. The existing suite pins the single-Connection invariant partly through call
assertions, which is why it breaks so widely — the rewrite should not reintroduce that.

Three seams, all of which already exist. No new seam.

**Component — `tests/helpers/atelierMock.ts` and the Workspace specs.** The highest seam, and
where most of this lives: N roots, Dormant rendering nothing, the grouped strip, in-group-only
drag, the disconnect confirm, read-only on tab and root, a failed connect on the root.
`activeConnectionPrefs()` in that helper exists for `ui.workspace.activeConnectionId` and
dies with the pref; multi-Connection fixtures replace it. Prior art: the 14 specs that pin the
current invariant, listed in §12.

**Integration — `tests/integration/mongo-pool.spec.ts`.** Two behaviours need real driver
semantics and are invisible at the component seam: two Connections staying connected at once, and
Cancel draining the wait queue so a hung `connect()` rejects. Prior art: the existing pool spec
and `tests/helpers/mongo.ts`.

**E2E — `tests/e2e/active-connection-restore.e2e.ts`.** Launch restore needs a real relaunch
against a real `workspace_tabs` table. That spec is named for the retired concept and is
rewritten, not extended. Prior art: `conn-connect-disconnect.e2e.ts`, `connect-retry.e2e.ts`.

## 9. Acceptance criteria

- Connecting to a second Connection leaves the first connected.
- The navigator shows one root per Connection in use (open, with tabs, or pinned), with at most one
  expanded; any other saved Connection has none.
- Each root carries its Connection's colour as a spine down its whole section.
- A Dormant root is visibly muted and lists no Databases and no Collections.
- Expanding a Dormant root connects it, then expands.
- A Connection in `connecting` offers Cancel; Cancel makes the in-flight connect reject.
- A failed connect renders its message and a Retry on that Connection's root, and closes no
  tabs.
- The tab strip groups tabs by Connection behind a named header carrying colour and, if set, the
  read-only marker.
- A tab can be reordered inside its group and cannot be dropped into another group.
- A tab of a Dormant Connection renders muted; clicking it connects that Connection.
- The pane of a tab whose Connection is not Open shows a not-connected state with Connect, not
  a stale grid.
- The read-only marker appears on the tab and on the root, and on neither is it the guard.
- Disconnect confirms, naming the Connection and its tab count, then closes only that
  Connection's tabs; its root goes unless the Connection is pinned.
- A Connection that drops on its own becomes Dormant and keeps its tabs.
- Deleting a Connection with open tabs shows exactly one confirmation, with the tab count.
- A Switcher row click connects and opens no tab.
- The Switcher marks connected Connections rather than an active one.
- The command palette offers "Open connection → X".
- At launch, the Focused Tab's Connection connects and every other Connection with tabs
  restores Dormant. With "Connect on launch" off, all of them restore Dormant.
- `ui.workspace.activeConnectionId` is written by nothing and read by nothing.
- No new migration file. No new IPC channel.

## 10. Test cases

**Integration — pool**

1. `connect(a)` then `connect(b)`; both report `connected`.
2. `connect(a)`, then `disconnect(a)` while it is still connecting; the pending `connect` rejects
   rather than running to `serverSelectionTimeoutMs`.
3. `disconnect(a)` leaves `b` connected and its `getDb` still usable.
   A read on `a` after the user's Disconnect is refused and leaves `a` closed; after the next
   connect it works.

**Component — navigator**

4. Four Connections, one Open, one with a tab, one pinned, one neither: the first is browsable, the
   next two render muted with no collection rows, the last has no root.
5. Expanding a Dormant root issues a connect for that id.
6. A Connection whose status goes to `error` renders the message and a Retry on its own root; the
   other roots are unaffected.
7. A Connection that drops without a user action keeps its tabs and greys its root.
8. A read-only Connection's root shows the marker; a writable one's does not.

**Component — strip**

9. Tabs from two Connections render in two labelled groups, in `position` order within each.
10. Dragging a tab onto a sibling in its own group reorders it.
11. Dragging a tab onto a tab of another Connection leaves the order unchanged.
12. Clicking a tab of a Dormant Connection issues a connect for that id.
13. The pane for a tab of a non-Open Connection shows the not-connected state, not results.

**Component — destructive paths**

14. Disconnect on a Connection with three tabs shows a confirm naming it and counting three.
15. Confirming closes exactly those three tabs and leaves the other Connection's tabs open.
16. Cancelling the confirm closes nothing.
17. Delete on a Connection with tabs shows one confirm, not two, and it carries the tab count.

**Component — switcher and palette**

18. A Switcher row click connects and adds a root without opening a tab.
19. The Switcher marks every connected Connection, not one active one.
20. The palette lists "Open connection → X" and routes to the same connect action.

**E2E**

21. Quit with tabs across three Connections; relaunch: all tabs return, the Focused Tab's
    Connection is connected, the other two are Dormant.
22. Click a Dormant tab after that relaunch; its Connection connects and the pane fills.
23. Quit with one Connection connected and no tabs; relaunch shows the empty state.

## 11. Out of scope

- A `workspace_tabs` migration — §5 explains why none is owed.
- The restore-tabs-on-launch setting (P2, S), deliberately de-scoped.
- Any change to read-only enforcement.
- Promoting prototype code. The winning variant is rewritten, not merged.
- The dead `poc/connection-switcher-popover` pointer in ADR 0001. Unrelated tidy-up.

## 12. Notes — the tests that pin the old invariant

Fourteen files assert a single Active Connection and are reworked with this change:

`tests/component/codex-review-findings.spec.tsx`, `confirm-convergence.spec.tsx`,
`connection-palette-switch.spec.tsx`, `connection-switcher.spec.tsx`,
`drawer-saved-recent.spec.tsx`, `new-connection.spec.tsx`,
`workspace-active-connection.spec.tsx`, `workspace-open-for-connection.spec.tsx`,
`workspace-palette-connection-commands.spec.tsx`, `workspace-tabs-optimistic.spec.tsx`,
`tests/e2e/active-connection-restore.e2e.ts`, `tests/e2e/helpers/uiSeed.ts`,
`tests/helpers/atelierMock.ts`, `tests/unit/workspace-switch-source.spec.ts`.

`workspace-switch-source.spec.ts` pins a *call count* on `switchToConnection`. That
function is deleted here, so the spec is deleted with it rather than adapted — the invariant it
protected (one call site for switching) stops existing when switching stops being a coordinated
teardown.

## 13. Amendment — the header, the Switcher's trigger, and its rows

> **Implemented**, the Connection header and the title-bar breadcrumb gone again since 2026-12-18 ([W01 §16](./W01-workspace-shell.md)). It supersedes the parts of §4.4 and §4.6 it names. The decision is recorded in the 2026-11-13 amendments to [ADR 0006](../docs/adr/0006-multi-connection-data-view.md) and [ADR 0001](../docs/adr/0001-data-view-home-connection-switcher.md).

### 13.1 The Connection header is always drawn

> Reversed on 2026-12-18 by [W01 §16](./W01-workspace-shell.md): the strip draws no header; a dot on every tab and the navigator replace it.

> Amended on 2026-12-17: the header was conditional on two Connections; it is now always drawn.

- The header of §4.4 is drawn for every group, with one Connection or several. It costs a few tens of pixels and answers "which server" in the strip itself, which the title bar's breadcrumb does not do for every tab at once.
- Collapsing a group is the header's action and is available with one Connection too. A collapsed group opens again when one of its tabs becomes the Focused Tab (a click on the tab list, ⌘1–⌘9, the palette), so a tab you move to is never hidden behind a header; a group you collapse yourself stays collapsed.
- A tab's Connection shows by the group rule in its colour and by the header; a tab carries its own read-only marker ([W01 §14.4](./W01-workspace-shell.md)).
- Grouping, the group order, and drag constrained inside a group are unchanged.

### 13.2 The Switcher opens from the navigator's `+ Open connection`

> Amended on 2026-12-18 by [W01 §16.5](./W01-workspace-shell.md): the breadcrumb is gone from the title bar, and the Switcher's trigger moves to the navigator.

- The Switcher's trigger is `+ Open connection`, a full-width row above the navigator tree in Databases mode (accessible name `Open connection`), with a magnifier at its right. It is the same popover as before, anchored there. It never names a Connection.
- The Focused Tab's Connection is stated by the status bar ([W01 §14.6](./W01-workspace-shell.md)) and by the dot on each tab. With no tab in front the status bar names none; the canvas says which Connection is open. Two buttons open the same list where nothing is open: `Select a connection` on the empty canvas, and `Open a connection` in a navigator with no root ([W01 §16.3](./W01-workspace-shell.md)).
- Choosing a row connects it and reveals its root in the navigator.

### 13.3 Switcher rows

Supersedes the inline icon actions of §4.6's row content (the rest of that bullet, the version badge and pins, stands).

- The four unlabelled icons side by side (manage, disconnect, edit, delete) are replaced by **one `⋯`** on hover or focus, opening: `Open server overview`, `Edit…`, `Disconnect`, `Copy connection string`, then after a divider `Delete…`. Delete sat one slip of the pointer from Edit inside a control meant for quick switching; it keeps its type-the-name confirmation ([ADR 0013](../docs/adr/0013-destructive-friction.md)).
- **Sections** (amended on 2026-12-28). With an empty search the list has up to three sections, each a header with its count that stays in view while its rows scroll: **Pinned**; **Recent**, the five most recently used Connections that are not pinned; and **All, A to Z**, every saved Connection, those of the first two included, so it is always the complete list. A section with no row is not drawn. A Connection never used is not in Recent. Pinned and All are sorted by name with `localeCompare`, then by host, so `Master1` and `master1` keep their places; Recent by last use, newest first, and opening an unpinned Connection, reconnecting and retrying included, moves it to the top at once.
- **Searching** drops the sections: one flat list of the matches, sorted as All is, each Connection once.
- **Columns** (amended on 2026-12-28; replaces the one-line `● {name} — {host}` row). A dot in the Connection's colour, filled while it is open, connecting or failed and a hollow ring once it is closed, as on its navigator root; the name (with the shared marker before it and the Family after it); the host, whose tooltip adds `· MongoDB {version}` while connected (in the column itself it would be cut off after any real host name); the status word; the read-only badge; the pin; and a slot for the `⋯`. Each column starts at the same place on every row, and highlighting a row moves none of them.
- **Status word.** `Connected`, `Connecting`, `Failed`, `Connect ↵` on the highlighted row of one that is not open (a failed one included, since that is what ↵ does), and nothing on any other closed row: the ring says it, and the row's description says "Not connected" to assistive technology.
- **Rows, not Connections, are what the keyboard walks.** A Connection listed twice is two options with two ids. The listbox holds a `group` per section, named by its header; the header is not an option. Arrowing up to a row never leaves it under the pinned header.
- The popover is 460px wide; the list is at most 520px high, and never so high that the footer leaves the window.
- The keyboard path is unchanged: `↑↓`, `↵` connect, `⌘↵` manage, `⌫` disconnect, `⌘E` the table. Shift+F10 or the ContextMenu key opens the row's `⋯`.
- Footer: `+ New connection` and `Manage all ⌘E`.

### 13.4 The Connections table

- Create actions move to the header row, beside the search: `+ New` and an `Import ▾` menu (`From a file…`, `From Compass…`, `Paste URIs…`). They were below the table, under the fold of attention.
- The bulk bar (`Export`, `Delete`) is drawn only while at least one row is checked, instead of sitting disabled above the table.
- Each row's actions collapse into the same `⋯` as the Switcher's.

### 13.5 A Connection that stops answering

§2's "drops on its own → Dormant" is the contract: a server that stops answering turns its Connection Dormant (Saved when it has no tab, §2), in the title bar, the navigator and the status bar, within one heartbeat plus the pool's grace window, without waiting for the user's next query.

### 13.6 Acceptance criteria

The criteria on the strip's Connection header and its groups held until 2026-12-18, when [W01 §16](./W01-workspace-shell.md) removed the header.

- The strip draws the Connection header with tabs of one Connection open, and a header per group with two.
- Closing the second Connection's last tab leaves a collapsed group collapsed behind its header; its header opens it.
- A tab of a Read-Only Connection carries the marker, under its group's colour rule.
- `+ Open connection` above the navigator opens the Switcher; no Switcher trigger is in the title bar.
- With an empty search the Switcher lists Pinned, Recent (at most five, none pinned) and All, A to Z with every Connection; an empty section is not drawn, and a search shows each match once.
- Opening an unpinned Connection, from wherever, puts it first in Recent the next time the list opens.
- A Connection listed in two sections is two options with different ids; `aria-activedescendant` names exactly one, and that row is clear of the sticky header.
- The host, status, read-only and pin columns line up across rows, highlighted or not.
- No row reads `Dormant`.
- A Switcher row shows no inline action icons; its `⋯` lists the five actions, Delete last after a divider.
- Delete from the `⋯` opens the type-the-name confirmation.
- The Connections table has `+ New` and `Import ▾` in its header; the bulk bar appears on the first check and leaves on the last uncheck.
- Stopping a connected server turns its Connection Dormant, or Saved when it has no tab, with no user action.

### 13.7 Test cases

- **Component** (`workspace-tab-groups`, `tab-strip`): the header with one Connection and with two, a group collapsing behind it and opening when one of its tabs becomes the Focused Tab; the colour rule and the read-only marker.
- **Component** (`connection-switcher`): the trigger is `+ Open connection`; a row has one `⋯` with the five items in order; `⌫`, `⌘↵` and `⌘E` still act; Delete opens its confirmation.
- **Unit** (`switcher-sections`): the three sections, the cap of five, pinned kept out of Recent, never-used kept out of Recent, the name then host order, the flat search.
- **Component** (`switcher-sections`): headers and counts, a section left out when empty, unique option ids, the walk through a Connection listed twice, group names, the status words.
- **E2E** (`navigator-connections-in-use`): after a relaunch, the roots drawn and the ones left out; the highlighted row clear of the sticky header, and the list inside a short window.
- **Component** (Connections table): header `+ New` and `Import ▾`; the bulk bar's presence follows the checked set.
- **Integration** (`mongo-pool`): a client whose server stops answering reports `disconnected` with a `lostReason` after the grace window, and recovers silently when the server returns inside it.
- **E2E**: two Connections, tabs in each, each group under its header.
