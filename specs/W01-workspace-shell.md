# W01 — Workspace shell + tab management

> **Status: Implemented.** §1–§13 shipped, with Aggregation as a sub-view of the collection tab (§5), not the separate tab kind §2 lists. §14, the One Spine shell, shipped; where §14 names a part of §7, §10 or §11, §14 is what ships. §15, Agents mode, shipped with X30. §16, the B3 top chrome, shipped (2026-12-18); where it names a part of §14.1–§14.4, §16 is what ships.

## Purpose

The workspace is the tabbed IDE-like page. This spec defines the outer shell (title bar, tab strip, three-column layout placeholder) and, crucially, **the tab system**: what a tab is, how tabs are created/moved/closed, how state is persisted so relaunching the app restores the user's session.

## Scope

- **In**: Tab type and state shape; tab strip UI; create/close/reorder/switch; per-tab state isolation; session persistence via `workspace_tabs` (F02) and IPC; title bar with breadcrumb; "+" new-tab menu; empty state.
- **Out**: Inner content of a collection tab (W02–W07), aggregation tab (A01–A06), document write ops (W08), saved/recent/preview (W09–W10).

## Dependencies

- F02 (`workspace_tabs` table), F04, C02, C07.

## 1. Route

- `/workspace` — current active window on whatever the last-active tab was.
- No `:id` param. The active tab is a piece of persistent UI state, not URL state — the URL is just "I'm in workspace".
- Workspace is only meaningful with at least one saved connection. If none exist, redirect to `/connections`.

## 2. Tab type

```ts
// shared/types.ts
export type WorkspaceTabKind = 'collection' | 'aggregation';

export interface WorkspaceTabBase {
  id: string;                    // UUID
  kind: WorkspaceTabKind;
  connectionId: string;
  dbName: string;
  collection: string;
  position: number;
  openedAt: string;
}

export interface CollectionTabState {
  view: 'Tree' | 'JSON' | 'Table';
  builder: {
    conditions: Cond[];          // see W04
    logic: 'AND' | 'OR';
    projection: string[];
    sort: string;                // raw MQL
    limit: string;               // raw MQL
  };
  queryRaw?: string;             // overrides builder if user hand-edited
  queryDirty: boolean;
  page: number;
  pageSize: number;
  activeBuilderTab: 'Builder' | 'Saved' | 'Recent';
}

export interface AggregationTabState {
  name?: string;                 // saved name, if any
  savedId?: string;
  stages: Stage[];               // see A02
  activeStageId: number | null;
  outputHeight: number;          // px, user-resized
  outputView: 'Tree' | 'JSON' | 'Table';
}

export type CollectionTab = WorkspaceTabBase & { kind: 'collection'; state: CollectionTabState };
export type AggregationTab = WorkspaceTabBase & { kind: 'aggregation'; state: AggregationTabState };
export type WorkspaceTab   = CollectionTab | AggregationTab;
```

## 3. State (renderer)

```ts
const [tabs, setTabs] = useState<WorkspaceTab[]>([]);
const [activeId, setActiveId] = useState<string | null>(null);
const active = tabs.find(t => t.id === activeId) ?? null;
```

Tab state lives in the renderer for responsiveness but is mirrored to main on every mutation via `tabs:update`.

## 4. IPC contract

| Channel              | Input                                                               | Output                | Notes |
| -------------------- | ------------------------------------------------------------------- | --------------------- | ----- |
| `tabs:list`          | —                                                                   | `WorkspaceTab[]`      | ordered by position |
| `tabs:openCollection`| `{connectionId, dbName, collection, reuseExisting?: boolean}`       | `WorkspaceTab`        | |
| `tabs:openAggregation`| `{connectionId, dbName, collection, savedId?, name?}`              | `WorkspaceTab`        | creates a new agg tab |
| `tabs:openDefault`   | `{connectionId}`                                                    | `WorkspaceTab`        | C08 used this |
| `tabs:update`        | `{id, patch: Partial<TabState>}`                                    | `WorkspaceTab`        | patch writes to `state_json` |
| `tabs:close`         | `{id}`                                                              | `{ newActiveId: string\|null }` | |
| `tabs:setActive`     | `{id}`                                                              | `void`                | |
| `tabs:reorder`       | `{orderedIds: string[]}`                                            | `void`                | |

## 5. Open semantics

### `tabs:openCollection`
- `reuseExisting` default: `true`. If a tab already matches `(connectionId, dbName, collection)`, activate it instead of creating a duplicate.
- If false, always create a new tab (used by "Open in new tab" actions).
- New tab `position = max(position) + 1`. Becomes active.
- Initial `state` is the default `CollectionTabState` (view=Tree, empty builder, pageSize=50, page=1).

### `tabs:openAggregation`
- Reuses the collection tab already open on `(connectionId, dbName, collection)`, switching it to the Aggregation sub-view; otherwise creates a new collection tab parked there. A `savedId` or `name` reseeds that tab's aggregation state; without either, its aggregation state is kept.
- Initial `state.stages` is empty, or hydrated from a saved pipeline if `savedId` present (W09). Main does the hydration, since the call carries no stages. The saved query must be a pipeline whose stored stages are readable and which belongs to the same connection, database and collection as the tab, because the tab's Save writes back to it. An unknown `savedId` answers `NOT_FOUND`; any other mismatch answers `VALIDATION`. Neither opens or changes a tab.

### `tabs:openScript`
- Always opens a new tab, except with the `savedId` of a Saved Script that a tab is already linked to, which focuses that tab. Main reads the stored script; what it refuses is [W20 §4](./W20-saved-scripts.md).

### `tabs:list`
- A script tab whose Saved Script is gone keeps its source and loses the link (W20 §5).
- A saved-pipeline tab that is clean (not `dirty`) yet has no stages gets the stored stages back. Only a tab persisted before the hydration above existed can be in that state, since every stage edit marks the tab `dirty`. A saved query that is gone or unreadable leaves the tab as it is.

### `tabs:openDefault`
- Pick first non-system DB; pick its first collection; call `tabs:openCollection` semantics.
- If nothing exists, still create a tab but flag it in renderer as "nothing here yet" with instructions to create a collection outside the app.

## 6. Close semantics

- `tabs:close` removes the tab.
- If closing the active tab: new active is the adjacent left tab, else the right; if none, `activeId = null` (empty state).
- The UX **always** allows closing the last tab (unlike the current mock which prevents it). Empty state renders a placeholder.
- Confirmation dialog only if the tab has unsaved agg-pipeline changes or a dirty builder.

## 7. Tab strip UI

```
┌───────────────────────────────────────────────────────────────────────┐
│ journalEntry │ order ×  │ Σ monthlyByAccount ×                   │
└───────────────────────────────────────────────────────────────────────┘
```

- **Icons**: none for collection tabs, whichever view they show (use SVG from `icons.tsx`).
- **Close (×)** on hover; always visible on active tab.
- **Drag to reorder** — HTML5 drag events, snap into new position on drop. Debounced `tabs:reorder` call.
- **Overflow**: horizontal scroll with subtle gradient fade. Never wrap.
- **No "+" button.** A new collection tab opens from the navigator, ⌘T, the command palette, or the empty state; each opens the tiny modal (see §8).
- **Tab Groups**: one per Connection, with a header filled in the Connection's colour (brighter when it holds the Focused Tab). Clicking the header collapses or expands the group. Each tab carries a bottom border in that colour, dim until it is the Focused Tab.
- **Former "+▾" new-tab menu** (superseded):
  - "New aggregation on current collection" → opens an agg tab with the same coll.
  - "New script" (stub) → toast "coming soon".
  - Separator, then recent connections → clicking one runs `tabs:openDefault(connectionId)`.

### Tab context menu

Right-click on a tab, or Shift+F10 / the ContextMenu key on a focused tab, opens a menu with:

- **Pin tab / Unpin tab** and **Close tab**, as before.
- **Close others** closes every other tab in the strip.
- **Close to the right** closes every tab to the right of this one.
- **Reveal in sidebar** shows the tab's collection in the navigator. Collection tabs only: a script tab has no navigator row, so the item is absent.

Both bulk closes follow the same rules:

- **Order.** "To the right" means the order on screen. Tabs render grouped by connection, so this can differ from the stored `position` order whenever the stored tabs of two connections interleave.
- **Collapsed groups.** A collapsed group's tabs are not on screen, so neither action closes them.
- **Pinned tabs** are never closed by a bulk action, and neither is the tab the menu was opened on.
- **Disabled when empty.** Each item is disabled when it would close nothing.
- **Unsaved pipelines.** If any tab to be closed has an unsaved pipeline, one confirmation names how many. Cancel closes nothing. Confirm closes them all. If the active tab is among them, the tab the menu was opened on is activated first, so focus never lands on a tab that is about to close.

Reveal in sidebar:

1. Activates the tab, waking a dormant connection the same way a click does.
2. Opens the sidebar if it is collapsed.
3. Expands the tab's connection root and its database, clears the navigator's name filter so it cannot hide the row, and re-lists the database's collections (sharing a load already in flight).
4. Moves the navigator's focus (its `aria-activedescendant`) to the collection row once that row is rendered, which scrolls it into view. The request is then spent: reopening the sidebar later focuses the active tab's row, not this one.
5. If that listing settles without the collection (it was dropped, or the listing failed), the request is dropped instead. It never fires later, when the collection reappears and the user has moved on.

Real DOM focus stays where the menu returns it.

### Collection view strip

Above a collection tab, a strip switches between Documents, Aggregation and Structure. It is a tablist (`aria-label="Collection view"`) built on Mantine `Tabs`, in the same root as the three view panels, so each tab's `aria-controls` points at a real `tabpanel` that names the tab back with `aria-labelledby`.

- One tab stop: only the selected tab is reachable with Tab.
- Left and Right move focus and select that view; Home and End move focus to the first and last tab, and Enter or Space selects it.
- Only the selected view's panel is mounted, so an unselected view does no work.

## 8. New-collection-tab modal

- Small centered modal:
  - Select: Connection (current one pre-selected).
  - Select: Database (populated via `meta:listDatabases`).
  - Select: Collection (populated via `meta:listCollections` on db change).
- Confirm → `tabs:openCollection({...})`.
- Cancel closes.

## 9. Session restore

On mount of `/workspace`:
1. `const tabs = await api.tabs.list()`.
2. If tabs exist → activate the one with `is_active = 1` (else the last one).
3. Else if there's at least one saved connection → render empty state with an "Open a collection…" button that opens the new-tab modal.
4. Else redirect to `/connections`.

Settings carries a "Reopen tabs on launch" switch, stored under `ui.workspace.restoreTabs`. An unset value means on, so the behaviour above is the default. When the value is `false`, the main process closes every tab (pinned ones included) once at boot, right after the tab service is built, so the workspace opens empty. The check lives in main rather than in the `/workspace` mount because that page remounts on route changes and would wipe tabs mid-session. Nothing asks at quit with the setting off, so a tab holding unsaved pipeline changes is lost at the next launch along with the rest; the switch's description in Settings says so.

Every renderer state change in a tab triggers `api.tabs.update(id, patchOfState)` with a **debounced** (250ms) writer. This keeps session restoration on par with the last typed-but-unsaved state without thrashing SQLite.

## 10. Breadcrumb in title bar

Format: `{connection.name} / {dbName} / {collection}  [· kind]` where kind is rendered if agg. The breadcrumb left-side has a back button → `/connections`.

## 11. Keyboard

| Shortcut            | Action |
| ------------------- | ------ |
| `⌘T`                | Open new-collection-tab modal |
| `⌘⇧T`               | Open aggregation tab on current coll |
| `⌘W`                | Close current tab |
| `⌘⇧W`               | Close all other tabs |
| `⌘1`…`⌘9`           | Switch to Nth tab |
| `⌘⌥→` / `⌘⌥←`       | Next / previous tab |
| `⌘K`                | CmdK overlay (C08 stub) |

## 12. Acceptance criteria

- Relaunching the app restores previously open tabs, positions, active tab, and the builder state of the active collection tab (view mode, builder conditions, sort, limit).
- With "Reopen tabs on launch" off, a relaunch starts with no tabs, pinned ones included; switching it back on restores the default behaviour.
- Closing the last tab leaves the workspace on an empty state; reopening via "+" restores functionality.
- Reordering tabs persists and survives relaunch.
- Switching tabs never calls `api.meta.*` or `api.query.*` — those run on tab activation in their own spec.
- Opening the same collection twice (with default `reuseExisting`) activates the existing tab.
- Aggregation tab opens without a default pipeline; builder starts empty.

## 13. Test cases

### Integration (main)
- **tabs-crud.spec.ts**: openCollection → list returns one row; openCollection same coll again → still one row (reuseExisting); openCollection reuseExisting:false → two rows with distinct ids.
- **active-follows-close.spec.ts**: open three, activate middle, close it → newly active = left neighbor.
- **reorder.spec.ts**: reorder persists; `tabs:list` returns the new order.
- **update-debounce.spec.ts**: rapid updates collapse (observer receives at most one write per 250ms window).
- **restore-tabs-boot.spec.ts**: with `ui.workspace.restoreTabs` false, boot closes every tab, pinned ones included; true or unset keeps them.

### Component
- **tab-strip-render.spec.tsx**: renders N tabs with correct icons and active styling.
- **tab-drag.spec.tsx**: simulate drag → `api.tabs.reorder` called with the new order.
- **new-tab-menu.spec.tsx**: click "+" → menu items visible; "New aggregation on current collection" invokes `api.tabs.openAggregation`.
- **keyboard-switch.spec.tsx**: `⌘2` activates the second tab.
- **collection-subtabs.spec.tsx**: the collection view strip is a tablist: arrow keys move focus and selection, Home and End move focus, only the selected tab is a tab stop, it points at a tabpanel that points back, and a click changes the view.
- **settings-modal-restore-tabs.spec.tsx**: the "Reopen tabs on launch" switch reads on when unset and off when stored false, saves the new value, toasts and reverts a failed save, and its description says unsaved pipeline changes are lost with the tabs.
- **workspace-tab-groups.spec.tsx** (tab context menu): Close others and Close to the right close the tabs on screen in the strip's grouped order, keep pinned tabs and collapsed groups, hand focus to the menu's tab, ask once over unsaved pipelines, and keep closing the rest when one close fails, reporting it in one toast. Reveal in sidebar opens a collapsed sidebar, clears the navigator filter, waits for or re-lists the database, focuses the row, and drops a reveal whose database failed to list or whose collection is gone.

### E2E
- **restore.e2e.ts**: open two tabs → quit app → relaunch → both tabs present, active tab unchanged.
- **workspace-restore.e2e.ts**: tabs survive a quit and relaunch; with "Reopen tabs on launch" off, a relaunch starts with no tabs.

## 14. Amendment — One Spine shell

> **Implemented.** It supersedes the parts of §7, §10 and §11 it names and leaves the rest standing.

### 14.1 Why, and the bands

> The band table is superseded by [§16.7](#167-the-window-chrome-the-navigator-runs-full-height): the location bar is gone and the tab strip is the window's top row.

A review of the shipped shell found the location stated in six places (Switcher pill, group chip, tab, navigator root, navigator row, sub-tab breadcrumb) while the database, the one thing that tells two `orders` tabs apart, showed once in small muted text. Six stacked bands took about 220px above the first document. The shell is rebuilt around one rule: one place per job, read top to bottom.

| Band | Height | Holds |
| --- | --- | --- |
| Location bar (title bar) | 40 | sidebar toggle, breadcrumb, search field, Console, Settings |
| Tab strip | 32 | tabs, `+ ▾` |
| View header | 36 | Documents / Aggregation / Schema & indexes, collection figures |
| Filter Bar row | 44 | [W05 §9](./W05-query-bar.md) |
| Canvas header | 28 | [W06 §8](./W06-result-views.md) |
| Status bar | 24 | connection |

The navigator's default width is 240px. Above the first row that is 180px instead of about 220, with no hint row.

### 14.2 Location bar

> Its control placement is superseded by [§16.7](#167-the-window-chrome-the-navigator-runs-full-height): the sidebar toggle sits in the navigator's top row, the rest at the tab strip's right. Its breadcrumb is superseded by [§16.5](#165-the-title-bar-and-the-switchers-one-trigger): the title bar draws none.

Supersedes §10.

- Left to right: the 70px traffic-light inset, a sidebar toggle (tooltip `Toggle sidebar ⌘B`; it replaces the edge notch), the breadcrumb, a drag spacer, the search field (§14.3), **Console** ([W11 §8](./W11-mongo-shell.md)), Settings, and a Query Builder toggle at the right edge. The theme toggle is gone from the bar ([X01 §8](./X01-theme-window-state.md)).
- **Query Builder toggle**: the sidebar toggle's twin, mirrored to the bar's right edge because the panel it opens, the Inspector ([W05 §9.7](./W05-query-bar.md)), is on that side. Tooltip and accessible name `Toggle Query Builder ⌘⇧B`, `aria-pressed` while the panel is on screen. With no collection tab on Documents it is disabled and its tooltip says to open one: there is no panel to show, only a stored choice to flip. Not drawn on the welcome canvas's bare bar.
- **Below 1100px** of window width the sidebar and the Inspector do not share the window: opening either closes the other ([W15 §16](./W15-query-composition.md)).
- **Breadcrumb**: `● {connection} › {database} › {collection}`, inside `<nav aria-label="Location">`. Three buttons; the dot carries the Connection's colour and status; the last segment is weight 600. It states the Focused Tab's identity, once.
  - The connection segment opens the Connection Switcher ([X16 §13](./X16-multi-connection.md)).
  - The database segment lists that Connection's databases; choosing one lists its collections in the same dropdown.
  - The collection segment lists the sibling collections with a filter box. Choosing one opens it under §5's reuse rule; ⌘-click or ⌘↵ opens a second tab.
- A script tab reads `● {connection} › {tab label}`; a server tab `● {connection} › Server`.
- **No tab, a Connection open**: `● {connection} › Choose a collection…`, naming the most recently connected Open Connection. The second segment opens the palette on its Collections scope. The bar never reads "Select a connection" while a Connection is open: the navigator already shows it connected, and the two must not disagree.
- **No Connection open, some saved**: one segment, `Select a connection`, opening the Switcher.
- **No saved Connection**: no breadcrumb; the welcome canvas ([C03 §13](./C03-new-connection-page.md)) fills the window.
- The `{db} / {collection}` text beside the view tabs is removed. Its figures move to the view header (§14.5).

### 14.3 Search field

> Its width is superseded by [§16.7](#167-the-window-chrome-the-navigator-runs-full-height): 200px in the tab strip, folding to an icon on a narrow window; 320px stays on the welcome canvas's bar.

A 320×26 button drawn as an input: a magnifier, the placeholder `Search collections and actions`, a `⌘K` key cap at the right. Its accessible name is the placeholder. A click or ⌘K opens the palette, centred over the window ([X07 §14.1](./X07-command-palette.md)). It replaces the two-glyph `⌘ K` button, which advertised the app's fastest path with the least text, and keeps that button's `palette.discover` hint anchor.

### 14.4 Tab strip

Supersedes §7's "Tab Groups" and "No + button" bullets.

- **Connection header.** Every group of tabs opens with a header, even with one Connection: a dot in the Connection's colour, its name, the read-only marker and the Family name where there is one, and a chevron. It is one button: a click, or `Enter` or `Space`, collapses and expands the group. It stays pinned at the left edge of its group while the group's tabs scroll under it. There is no environment tag: the name and the colour say which Connection it is.
- **Group rule.** The group's colour is one 2px rule under the header and all of its tabs, not a stripe on each tab; the active tab carries the same colour as a 2px line on its top edge and sits on the page background. In the dark theme the strip lightens the colour by the `--atelier-conn-lift` token so that a deep colour still reads. The header and the tabs share one baseline.
- A tab is: the kind icon where there is one (the eye for a view; script; server; the unplugged glyph for a Dormant Connection), the label, the Agent tag, the read-only marker, close. **A plain collection has no icon, and switching its view to Aggregation or Schema does not add one: the label never shifts.** Text is 13px at weight 500, 600 on the active tab, and a Dormant tab's text stays at 4.5:1 or more: it says "Dormant" with the glyph, not with opacity.
- **State on the tab.** An amber dot stands in the close button while the tab holds unsaved pipeline changes, or differs from the Saved Script it is linked to ([W20 §3.1](./W20-saved-scripts.md)); the × returns on hover and on focus, and the button keeps its name. An `Agent` tag marks a tab an Agent seeded with Open as query ([X30 §5.2](./X30-agents-mode.md)), find or pipeline, until the user's first Run in it.
- **Label.** The collection name. When two open tabs of the *same Connection* would show the same label, each adds the database as a quiet suffix (`customers shop`) and its accessible name reads `database.collection`; the same name under two Connections is not a clash, the header answers there. A name is capped at 24 characters with the middle cut (`audit_events…oned_by_day`), and a tab at 200px (240px while active); the whole name stays in the tooltip and the accessible name. A tab's tooltip always gives `connection · database.collection`.
- **Script tabs** are titled `Script 1`, `Script 2`, … at open: one more than the highest number among the open scripts still carrying a default title. The title is stored like any other, so it stays put when another script closes, and the user can still rename it.
- **Tab list.** At the right edge, beside `+ ▾`, a button names how many tabs are open (`9 tabs`) and opens every one of them grouped by Connection, the Agents tab last, the Focused Tab marked. It lists the tabs of a collapsed group and any the strip has scrolled out of sight; choosing one makes it the Focused Tab. It is drawn whenever a tab is open, not only on overflow.
- **`+ ▾`** at the right edge of the strip (accessible name `New tab`): `Open collection… ⌘T`, `New script`, `New aggregation on {collection}` (disabled without a collection tab in front). It replaces the `+ Script` text button, which was the strip's only way to make a tab and offered one kind of three.
- The tab menu gains `Reopen closed tab` (§14.8).
- The close control has a tooltip, `Close tab ⌘W`.
- **Keyboard.** The strip is one tab stop (roving `tabindex`): the Focused Tab, or the first tab while none is focused. `←` and `→` move focus to the neighbouring tab and wrap at the ends, `Home` and `End` jump to the first and last, the Agents tab included at the end. Focus moves without activating, so arrowing past a Dormant tab does not connect it; `Enter` or `Space` activates. A modified arrow (⌘⌥←/→) is not the strip's. A tab that becomes the Focused Tab scrolls into view, and when it sits in a collapsed group the group opens. The focused tab has a visible ring.

### 14.5 View header

Keeps the tablist semantics of §7's "Collection view strip" (`aria-label="Collection view"`, one tab stop, arrow keys) and changes what is drawn.

- Labels in sentence case: **Documents**, **Aggregation**, **Schema & indexes**, **Live** ([W21](./W21-live-tail.md)). The third was "Structure", a word nobody searches for; the palette already said "Go to schema" and "Go to indexes". The stored `activeView` value stays `structure`, so no tab state migrates.
- `⌥1` to `⌥4` select the four views, shown in each tab's tooltip. The Live tab carries a green dot while it listens.
- At the right, muted: `{n} documents · {n} indexes`, then the data size when the server reports it. A figure the server did not report is left out, as today.

### 14.6 Status bar

A 24px band along the bottom of the window (`aria-label="Status bar"`), hidden on the welcome canvas. It holds the Focused Tab's Connection: `● {connection} · {host} · v{version}`, with a `Read-only` badge when set. The version shows only while connected. Beside it, while an Agent is connected, one button: "{n} Agent(s) connected", with " · reading" for 5 seconds after a call ([X30 §10.3](./X30-agents-mode.md)).

The last run's count, the plan badge and the pager are not here. They sit on the result bar (§14.5, [W06 §8.1](./W06-result-views.md)), the 28px row right above the rows they describe, between the view switch and the right-hand controls:

`[Table|Tree|JSON]  {n} documents · {ms} ms  [plan badge]   ‹‹ ‹ {a}–{b} of {n} › ››  [25 ▾]   References · ⋯ · + Insert`

- **Count**: the last run as `{n} documents · {ms} ms` (`1 document` when the total is 1; `0 documents · {ms} ms` when empty; an uncounted total reads `6,382+`, the end of the range shown so far, so `150+` on the third page of 50). When the query has an effective limit, the limit chip follows the count, after a `·`. It has one form at every width; the range is not repeated, the pager holds it as `{a}–{b} of {n}`. It is the row's one flexible part: it truncates before any control moves, and the plan badge is what gives way first. Activating the plan badge opens the plan in the Inspector ([W05 §9.7](./W05-query-bar.md)). While a query runs it reads `Running · {elapsed}`; after a cancel, `Cancelled after {elapsed}` for a few seconds. When the results are not current the count carries a warning dot.
- **Pager** ([W07 §7](./W07-pagination.md)): its label reads `{a}–{b} of {n}`, and `0 of 0` when empty, counted or not. No control is ever clipped or pushed out, at any pane width from 320px up. As the row narrows the count truncates first (it keeps room for the whole `{n} documents · {ms} ms` until the first step), then, in this order: References and Insert become icons; First and Last drop; the page size select hides (it is a default that sticks, so it is back at any wider width); the view switch becomes three icons, each still named for assistive tech; and last the page label gives up the room reserved for its widest text and truncates itself. Previous, Next, `⋯` and Insert always stay. The widths are the measured ones of the controls, and the pager label's reserve follows the total's length, so a 7-character total steps sooner than a 3-character one.
- On a script or server tab, and on the Aggregation and Schema & indexes views, there is no result bar, so none of this shows.

### 14.7 A Connection open, no tab

The canvas shows a 560px column: `{connection} is connected`, up to eight of its collections by name (with document counts when the navigator already knows them) as rows that open a tab, and `Search collections ⌘P`. The old state told the user to "select a collection from the sidebar" above a button reading "Open a collection" that opened a modal: two instructions for one step.

#### 14.7.1 A server with no database yet

> **Implemented** (#38).

When the Connection's server has no database other than `admin`, `config` and `local`, the canvas has nothing to list. It reads `There are no databases on this server yet.` and offers three ways to have one, in place of the search button:

- **Try it with sample data**, `Add sample data…`.
- **Create a collection**: the New collection drawer with its database field ([X15](./X15-dialog-consolidation.md)).
- **Import a file**: a file is imported into a collection, so the same drawer comes first and says so, then the import dialog opens on the new collection.

**When it is offered.** Not on a Read-Only Connection. Not when the database list failed, and not when the server answers with no database at all: every server has system databases, so an answer without them is a user who may not list them. "Could not read" is not "empty". The navigator's listing leaves the system databases out, so an empty one is checked with one whole listing (`meta:listDatabases` with `includeSystem`).

**Sample data.**

- A confirmation comes first. It names the Connection and the host, and says what is created: the database `latelier_sample`, with 3 collections and 580 documents. They are `customers` (50), `products` (30) and `orders` (500). `orders.customerId` and `orders.productId` hold ids of the other two, so references ([X05](./X05-document-references.md)) can be tried.
- The documents ship with the app and are built from a fixed seed: the same ones, with the same `_id`s, every time.
- They are written in that order through `doc:insertMany`, so the audit log records the three inserts ([X13](./X13-operation-audit-log.md)). No new channel.
- The databases are listed again just before the write. If `latelier_sample` exists, or the list cannot be read, nothing is written.
- If an insert fails, the writing stops. The dialog shows the error and names what was written, including a collection left in doubt by a dropped connection. Nothing is dropped automatically, and the dialog offers no second try until the database is gone.
- Once written, the database is open in the navigator and its collections are listed on the canvas, with focus on the first.
- Removing it is the ordinary Drop database.
- The palette has `Add sample data…` for the Focused Tab's Connection, or with no tab the one the canvas names, when it is open, not Read-Only and its databases were read; other databases may exist. Where the server lists no database at all, not even its own, the dialog says so and writes nothing. It is greyed, with the reason, while `latelier_sample` exists.

There is no hosted sample Connection: it would need a public server, its running cost, and a credential in a public repository.

Acceptance criteria:

- A server with only system databases shows the offer. A failed list, a list with no database at all, a Read-Only Connection and a server with a user database do not.
- Nothing is written before the confirmation, and the confirmation names the Connection and the host.
- Nothing is written when `latelier_sample` exists.
- A failure part-way names what was written.
- Every control is reachable from the keyboard.

Test cases:

- **Unit** (`sample-data`): the "server is empty" rule; the documents' ids resolve; the writer's order, refusals and failures; what the dialog says.
- **Integration** (`sample-data`): written once and audited; refused when the database exists, and on a Read-Only Connection.
- **Component** (`sample-data`): the offer and its absences; the confirmation; success, failure and retry; Create a collection; Import a file; the palette command.
- **E2E** (`w01-first-run`): first run on an empty server, add sample data, open `orders`.

### 14.8 Reopen closed tab

- The renderer keeps the last ten closed tabs of the session: kind, Connection, namespace and state.
- `Reopen closed tab` (⌘⇧T, and the tab menu) reopens the newest one with its state. An entry whose Connection no longer exists is dropped.
- Closing a script tab that holds any source shows an 8-second toast, `Script tab closed`, with **Undo**, which is the same reopen. A script is the one thing in the app a user writes freehand and cannot get back.
- The list is not persisted: a relaunch starts it empty.
- §11 listed ⌘⇧T as "open an aggregation tab"; that binding was never built and this replaces it.

### 14.9 Preview tab

- A single click on a navigator collection opens it in the **preview tab**, drawn with an italic label. The next single click on another collection replaces it, so browsing a database to find the right collection leaves one tab, not one per click.
- The preview tab is **kept** (drawn upright, never replaced) by: a double-click or Enter on the navigator row, a double-click on the tab, any change to its state (filter, sort, options, view, a pipeline edit), pinning it, or dragging it.
- ⌘-click opens a kept tab. Clicking a collection that already has a tab focuses that tab.
- There is at most one preview tab. Which tab it is lives in renderer memory; after a relaunch every restored tab is kept.

### 14.10 Restore and focus

- After a launch restore, when the Focused Tab is a collection tab on Documents, its Connection is connected and its query can run, it runs once, whatever its filter. Other tabs stay lazy. A tab holding an Agent's query the user has not run (X30 §5.2), or opened by a link or an Agent surface and not run since (X32 §6), stays unrun.
- After that run, focus rests in that tab's filter editor rather than on `<body>`. When the Connection pane stands in for the Filter Bar while the Connection opens, the focus waits for the Filter Bar, and is dropped if the user has moved to another tab or view (#1173).
- With "Connect on launch" off (X16 §4.7), that tab runs when the user connects.
- After a Connection is opened from the palette with no tab in front, focus moves to that Connection's root in the navigator.

### 14.11 Keyboard

Supersedes §11.

| Shortcut | Action |
| --- | --- |
| `⌘T` | Open collection (the §8 modal) |
| `⌘⇧T` | Reopen closed tab |
| `⌘W` | Close the Focused Tab |
| `⌘1`…`⌘9` | Switch to the Nth tab on screen |
| `⌘⌥→` / `⌘⌥←` | Next / previous tab |
| `⌘K` / `⌘P` | Palette / palette on Collections |
| `⌘B` | Toggle the sidebar |
| `⌘⇧A` | Switch the sidebar between Databases and Agents mode, and move focus into it ([X30 §2](./X30-agents-mode.md)) |
| `⌘⇧B` | Toggle the Query Builder (the Inspector's Filter tab) |
| `⌘L` | Focus the filter |
| `⌘↓` | From the filter, move to the first result row |
| `Esc` | From the results, back to the filter |
| `⌥1` / `⌥2` / `⌥3` / `⌥4` | Documents / Aggregation / Schema & indexes / Live |
| `⌘E` | Manage connections |
| `` ⌃` `` | Toggle the Console |
| `⌘S` | In a script tab, save the script ([W20 §3.2](./W20-saved-scripts.md)) |

- `⌘B` used to toggle the Query Builder. The sidebar takes it because that is what the key means in every editor the audience uses; the builder moves to `⌘⇧B`.
- None of these fire while a dialog is open. `⌥1`–`⌥4` are ignored while focus is in a text field, where Option-digit types a character on several keyboard layouts.
- Every shortcut is listed in the cheat sheet and shown in the tooltip of the control it drives.

### 14.12 Server tab

A fourth tab kind, `server`, hosts a Connection's Overview, Monitor, Collections, Users and Roles ([C05 §11](./C05-connection-manager-shell.md)). At most one per Connection.

### 14.13 Acceptance criteria

> The breadcrumb criteria below (the title-bar segments, `Choose a collection…`) are superseded by [§16.5](#165-the-title-bar-and-the-switchers-one-trigger).

- The Focused Tab's Connection, database and collection each appear once in the title bar, as breadcrumb segments, and nowhere in the view header.
- Each breadcrumb segment opens its list: the Switcher, the Connection's databases, the sibling collections.
- With a Connection open and no tab, the bar reads `{connection} › Choose a collection…` and the canvas lists that Connection's collections.
- With no saved Connection, the breadcrumb, tab strip, navigator and status bar are absent.
- The search field opens the palette, by click and by ⌘K.
- The title bar has no theme toggle.
- Two open tabs on collections of the same name in one Connection add the database as a suffix and read `database.collection` to a screen reader; closing one returns the other to the bare name. The same name under two Connections stays bare.
- New script tabs are titled `Script 1`, `Script 2`; closing `Script 1` leaves `Script 2` named as it was.
- The Connection header is present with one Connection's tabs open, and with two; collapsing it hides the group's tabs, and a tab that becomes the Focused Tab opens its collapsed group.
- Left, Right, Home and End move focus along the strip, wrapping, without activating; the strip is one tab stop.
- The tab list names the tab count and lists every tab grouped by Connection, the Agents tab last.
- `+ ▾` offers Open collection, New script and New aggregation; the last is disabled without a collection tab.
- The view tabs read Documents, Aggregation, Schema & indexes, Live; a tab stored with `activeView: 'structure'` opens on Schema & indexes.
- The status bar shows the Connection. The result bar shows the last run with its duration and the pager, and `Running · {elapsed}` during a run.
- ⌘⇧T reopens the most recently closed tab with its filter or source; the toast's Undo does the same for a script tab.
- A single click on a second navigator collection replaces the preview tab; editing the filter keeps it.
- After a relaunch the Focused Tab runs once and focus is in its filter.
- ⌘B toggles the sidebar and ⌘⇧B the Query Builder; neither acts under an open dialog.

### 14.14 Test cases

- **Unit**: the tab label rule (bare name, `database.collection` on a clash, back again); the next script title; the closed-tab list (cap of ten, newest first, entries of a deleted Connection dropped); the breadcrumb model for each state (collection, script, server, no tab, no open Connection, none saved).
- **Component**: breadcrumb segments and their dropdowns; the no-tab canvas; the Connection header for one Connection and two; the unsaved dot, the Agent tag, the database suffix, the middle cut, Dormant, the tab list and the arrow keys (`tab-strip`); `+ ▾`; the view header labels and ⌥1–3 (ignored in a text field); the status bar's Connection, and the result bar's count, pager and running state; reopen from the menu, the key and the toast; the preview tab being replaced, and kept by an edit; ⌘B and ⌘⇧B, each inert under a dialog.
- **E2E**: connect, open two same-named collections from two databases and read both tab labels; browse three collections by single click and end with one tab; close a script tab and reopen it with its source; relaunch and find the Focused Tab run and the filter focused.

## 15. Amendment — Agents mode

> **Implemented (with X30).** Specified in [X30](./X30-agents-mode.md); this section records what it adds to §14.

- **Sidebar.** A two-segment switch, Databases | Agents, sits at the top of the sidebar above the navigator's filter ([X30 §2](./X30-agents-mode.md)). Databases is the navigator of [W02](./W02-db-collection-navigator.md).
- **Tab strip.** A new tab kind, the **Agents tab**: at most one, renderer-only, never stored in `workspace_tabs` ([X30 §4](./X30-agents-mode.md)). Its breadcrumb reads `Agents › {page}`.
- **Keyboard.** `⌘⇧A` toggles the Agents sidebar and is added to §14.11's table.
- **Status bar.** §14.6 stands, with one addition: a button saying how many Agents are connected, and whether one is reading ([X30 §10.3](./X30-agents-mode.md)). The X27 status-bar Agents control is removed ([X30 §10.2](./X30-agents-mode.md)).

## 16. Amendment — B3 top chrome

> **Implemented.** Every subsection below, §16.1 to §16.7, is built. This section records the B3 top-chrome redesign: the tab strip, the navigator, the title bar with its breadcrumb gone, and (§16.7) the title bar itself gone, the navigator running the window's full height. Where it names a part of §14.1–§14.4, it is what ships.

### 16.1 Why

The strip spent a header button on every Connection group, a colour rule under it, and a different "active" cue on each surface (a top line on a tab, a heavy bottom line on the view tabs, a fill on the Agents tab). Three signals said the same thing and two cues said different things. The Connection is now a dot on each tab, and one cue says "selected" everywhere.

### 16.2 The tab strip, this slice

- **No Connection header.** The header button of §14.4, its collapse, its sticky position and the group colour rule are removed. A group keeps its `role="group"` wrapper named for the Connection (with "(read-only)" when it is), so tabs stay gathered by Connection, group order is unchanged and a drag reorders only inside a group. Groups are 6px apart. This supersedes the header and the group rule of §14.4, and the 2026-12-17 decision of [X16 §13.1](./X16-multi-connection.md) that the header is always drawn: the dot on every tab and the navigator replace it.
- **A dot on every tab.** An 8px dot in the Connection's colour (lightened in the dark theme as before) comes before the kind icon; a tab whose Connection has not resolved wears the border colour. The pin marker is a 12px pin icon, so it is never read as the dot.
- **One active style.** The selected tab, the Agents tab and the collection view tabs draw an inset 2px accent underline, weight 600, with no fill. The drag-over cue is a 2px accent-border bar at the tab's left edge, so it cannot be read as the underline.
- **Naming a clash.** After the database suffix, a tab whose label equals another Connection's tab label names its Connection as ` · {name}`, muted and hidden from assistive technology (the accessible name already carries the Connection). It goes away when the clash does.
- **Tooltip.** A tab's tooltip reads `{Connection} ({Family}) · {database.collection}`; the Family moves here from the header. The share marker no longer sits in the strip; it stays on the navigator root and the Switcher rows.
- **Agents tab.** It shows a short label, `Agents · {page}` (a session shows only its Agent), and a tooltip carries the full label. Its accessible name stays the full label, of which the visible text is a prefix. The tab list keeps the full label. The tab stays neutral: no dot, the plug icon, last.

### 16.3 The navigator, this slice

> Amended on 2026-12-28: this slice first gave every saved Connection a root. After a restart that buried the few in use under a long run of "not connected" rows, so the navigator now lists the Connections in use and the Switcher ([X16 §13.3](./X16-multi-connection.md)) is the list of all of them.

- **A root for every Connection in use.** That is: an open one (connected, connecting, failed); a closed one that still has a tab, of any kind; and a closed one that is pinned. Any other saved Connection has no root and is reached through `+ Open connection` (§16.5), the palette or the Connections table. A Connection gets its root the moment it is opened. An explicit Disconnect closes its tabs, so its root goes too, unless it is pinned; so does a Connection with no tabs and no pin that drops on its own, or whose connect is cancelled.
- **Two sections.** Open roots come first in today's order. Below them the closed ones: those with tabs, then the pinned ones without, each in today's order. A closed Connection both pinned and with tabs is drawn once, among those with tabs. When both sections have a root, a 1px rule separates them; it is inert, hidden from assistive technology and skipped by the arrow keys and `aria-activedescendant`. There is no cap: the tree is virtualized.
- **Dimmed, not faded.** A closed root's text is the muted text colour, never reduced opacity, so it keeps its 4.5:1 contrast. Its muted spine stays. It prints no status word: the ring and the muted text say it, and its accessible name and tooltip still say "Not connected". `connecting` and `failed` are printed as before.
- **Dot, Family, pin and badge.** An 8px dot in the Connection's colour (lightened in the dark theme as on the tabs) comes before the name; a closed root shows a hollow ring in that same colour instead. The Family name follows the name, muted. A pinned root, open or closed, carries a pin icon and says "Pinned" in its accessible name. The read-only badge is the last thing on the row, so the badges line up whatever else a row carries.
- **One click opens it.** Clicking a closed root connects it and expands it, and stamps its last-used time as the Switcher does.
- **Filtering hides them.** While the collection Filter has text, the closed roots and the rule are hidden: a filter searches collections, and a closed root has none to match.
- **No root at all.** With saved Connections and none in use, the tree's place says "No connection open." with an `Open a connection` button, a further trigger of the Switcher's popover that behaves as `+ Open connection` does. It waits until the Connections, the tabs and the pins have loaded, so it never flashes at launch, and it is not drawn on the welcome canvas. When the last root goes while the tree has the keyboard, focus moves to that button.

### 16.4 Acceptance criteria

- No button in the strip carries a Connection's name; each Connection's tabs are one named group.
- Every tab has a dot in its Connection's colour, or the border colour while unresolved.
- Only the selected tab, and no other, draws the accent underline; a drag-over tab draws a left bar instead.
- `accounts` open on two Connections reads `accounts · {name}` on each, and the suffix is gone once one closes.
- The Agents tab's visible text is a prefix of its accessible name.
- After a relaunch the navigator lists the open Connections, then below one rule the closed ones with a tab, then the pinned ones; a saved Connection that is none of these has no root.
- Opening a Connection from the Switcher, the palette or a tab gives it a root, expanded; Disconnect takes the root away unless it is pinned.
- A closed root shows a ring in its Connection's colour and no "not connected" text; its accessible name still says so.
- A pinned root shows a pin, and the read-only badges line up at the right edge.
- With no root to draw, "No connection open." and `Open a connection` are shown, and the button opens the Switcher's list.
- One click on a closed root connects it, expands it and updates its last-used time.
- The arrow keys never land on the rule, and typing in the collection Filter hides every closed root.

### 16.5 The title bar, and the Switcher's one trigger

Supersedes the breadcrumb bullets of §14.2 and §10, and the breadcrumb criteria of §14.13.

- **No breadcrumb in the title bar.** Left to right the bar is: the 70px traffic-light inset, the sidebar toggle, a drag spacer, the search field (§14.3), **Console**, Settings, and the Query Builder toggle. There is no `<nav aria-label="Location">` in the banner, in Databases mode or in Agents mode. The Focused Tab's identity is stated where it already is: the tab names the collection, its dot and the status bar (§14.6) name the Connection, and the view header (§14.5) carries the figures.
- **`+ Open connection`.** The Switcher's one trigger is a full-width row above the navigator tree: `+ Open connection` on the left, a magnifier on the right. Its accessible name is exactly `Open connection`, whatever Connection is focused or open, so a query for the trigger resolves to one button (`Open a connection`, §16.3's button when there is no root, is a different name). It is drawn in Databases mode only, never in Agents mode, and not on the welcome canvas. It opens the same popover as before ([X16 §13](./X16-multi-connection.md), [ADR 0001](../docs/adr/0001-data-view-home-connection-switcher.md)); Escape or an outside click closes it and returns focus to the row. The navigator's footer `+ Add connection` stays, and ⌘E still opens the Connections table.
- **Choosing a row.** ↵ or a click on a row connects it and opens no tab (§4.6 of [X16](./X16-multi-connection.md)), then reveals that Connection's root in the navigator: the root expands, scrolls into view, and the tree takes focus so the next keys walk its databases, as after a palette connect. Focus therefore goes to the tree rather than back to the row in that one path.
- **The empty state keeps its own trigger.** With saved Connections, none open and no tab, the canvas still shows `Select a connection`, a second entry to the same popover with a different name. The navigator's own `Open a connection` (§16.3) shows beside it, and is the third.
- **The Agents breadcrumb moves into the page.** `Agents › {page}` is the first thing in the Agents tab's content (a header above the page), each crumb but the last opening its page ([X30 §19.8](./X30-agents-mode.md)).

#### Acceptance criteria

- The banner contains no `navigation` named `Location`, with a tab in front, with none, and with the Agents tab in front.
- `Open connection` is one button above the navigator tree in Databases mode, and absent in Agents mode and on the welcome canvas.
- Escape on the open popover returns focus to `Open connection`.
- Enter on a closed Connection's row connects it and expands its root in the navigator.
- The status bar names the Focused Tab's Connection; with no tab in front it names none, and the canvas names the Connection that is open.
- The Agents breadcrumb is inside the Agents tab's panel, first in its content, and each crumb but the last opens its page by keyboard and click.

#### Test cases

- **Unit**: `mostRecentlyConnected` (the canvas's subject); `navigatorRoots` (which Connections have a root, and in what order, §16.3).
- **Component** (`navigator-closed-roots`): the sections, the ring, the pin, the hint and where focus goes when the last root leaves.
- **Component**: the trigger's name and its popover; ↵ connects and reveals the root; Escape returns focus; the status bar's Connection and Read-only badge; no `Location` navigation in the banner; the Agents crumbs in the page.
- **E2E**: the keyboard contract of the Switcher from the new trigger; focus return after the Connections table closes; the status dot read from Agents mode and from a collapsed sidebar.

### 16.6 The mode switch is compact

The Databases | Agents switch of [X30 §2](./X30-agents-mode.md) is two 24px icon tabs, right-aligned in a 36px row at the top of the sidebar, with the shared accent underline on the selected one and the Needs you badge over the Agents icon. Its roles, names, keys and tooltip are unchanged. The component assumes no placement; §16.7 put it at the right of the navigator's 44px top row.

### 16.7 The window chrome: the navigator runs full height

Supersedes §14.1's band table, §14.2's control placement and §14.3's width, and the "title bar" of §16.5. The location bar is gone. Like the Claude desktop app, the navigator takes the window's full height, title-bar row included, and the tab strip is the top of everything to its right.

| Band | Height | Holds |
| --- | --- | --- |
| Navigator top row | 44 | traffic-light inset, sidebar toggle, Databases \| Agents switch |
| Tab strip | 44 | tabs, then at the right `+ ▾`, the tab list, search, Console, Settings, Query Builder toggle |
| View header | 36 | §14.5 |
| Filter Bar row | 44 | [W05 §9](./W05-query-bar.md) |
| Canvas header | 28 | [W06 §8](./W06-result-views.md) |
| Status bar | 24 | §14.6, under the main column only |

- **The navigator.** It spans the window from top to bottom. Its top row, level with the tab strip, is the 70px traffic-light inset, the sidebar toggle, a drag spacer, and the compact mode switch (§16.6) at the right. Below it come `+ Open connection` (§16.5) and the navigator tree, or the Agents sidebar in Agents mode. The trigger row takes its own height and the tree the rest, so nothing in the navigator runs past its bottom.
- **The tab strip.** The window's top header to the right of the navigator, 44px. The tablist comes first, as wide as its tabs and no wider than the row leaves it; its tabs are the row's full height, the selected one with the accent underline at the bottom edge. The rest of the row up to the controls is a drag spacer. The controls, left to right: `+ ▾` (`New tab`, §14.4), the tab list (§14.4), the search field (§14.3), **Console** ([W11 §8](./W11-mongo-shell.md)), Settings, and the Query Builder toggle at the window's right edge (§14.2). `+ ▾` and the tab list sit beside the tablist, not inside it, so a tab scrolled into view only has to clear the tablist's own edge.
- **The search field** is 200px. When the tablist would have less than 240px, it folds to a 28px magnifier with the same name, `Search collections and actions`, and the same `palette.discover` hint anchor; its tooltip carries `⌘K`. The room is counted with the field at full size, so folding it cannot unfold it again.
- **The status bar** runs under the main column only, from the navigator's right edge.
- **A collapsed sidebar.** The navigator is gone, and the tab strip starts at the window's left edge. Its lead is the traffic-light inset and the sidebar toggle. The mode switch is not drawn; `⌘⇧A` opens the sidebar on the mode it asks for.
- **One sidebar toggle.** Exactly one `Toggle sidebar` button exists at a time: in the navigator's top row, or in the strip's lead while collapsed. Its accessible name is `Toggle sidebar`, its tooltip `Toggle sidebar ⌘B`, and it is `aria-pressed` while the sidebar is open. Whenever the toggle held focus as the sidebar opened or closed (it was pressed, or `⌘B` came while it was focused), focus moves to the one that replaces it; focus anywhere else stays where it was.
- **Window dragging.** The navigator's top row, the tab strip and the welcome bar each drag the window. Every control in them opts out, and so does the tablist as a whole: nothing inside it drags, so a tab drag reorders tabs and the wheel scrolls them. A flexible box is never marked no-drag; the spacers stay draggable.
- **Order.** The navigator comes first in the document, then the strip, then the page, so Tab walks them in that order.
- **The welcome canvas** keeps its 40px bar: the inset, a drag spacer, the 320px search field and Settings.
- **The traffic lights.** On macOS the window sets `trafficLightPosition: { x: 16, y: 15 }`, which centres the lights in the 44px row, and every top row (the navigator's, the strip's collapsed lead, the welcome bar) leaves the 84px inset for them (the lights end near x=68, so the first control sits 16px clear). Off macOS no inset is drawn: the row starts after a 10px pad. The platform comes from the preload's `__atelierEnv__`, as for the shortcut labels.
- **Windows and Linux.** The window-control overlay on Windows and Linux is unchanged and unverified: `titleBarStyle: 'hiddenInset'` is passed there as before, and what it draws, and whether it clears the top row's controls, has not been checked.
- **The narrowest row.** At the 900px minimum window width the navigator's width floor is 184px. On macOS the row is the 84px inset, the 28px toggle and the compact mode switch (two 24px tabs, a 4px gap, an 8px right pad: 60px), 172px in all, so the switch is not clipped and nothing wraps. Off macOS, with the 10px pad, it is 98px.

#### Acceptance criteria

- The navigator's top edge is the window's, and it runs the window's height; the strip header and the status bar start at its right edge.
- With the sidebar collapsed, the strip header and the status bar start at the window's left edge.
- No box inside the navigator ends below the navigator, and none in the main column ends below the status bar's top.
- One `Toggle sidebar` exists, expanded or collapsed; pressing it from the keyboard leaves focus on the toggle that replaces it.
- `+ ▾` and the tab list are not inside the tablist.
- Below 240px of room for the tablist the search field is an icon named `Search collections and actions`.
- The rows drag; every button, the tablist and the right-hand cluster do not; nothing inside the tablist drags.

#### Test cases

- **Component** (`window-chrome-drag-region`, `strip-controls`, `workspace-panel-prefs`): the drag regions of the navigator top row, the strip header and the welcome bar; the tab list and `+ ▾` in the controls; the search field folding under a narrow row; one sidebar toggle, and focus following it.
- **E2E** (`sidebar-above-status-bar`, `results-toolbar-no-clip`): the geometry above, in Databases mode, Agents mode and collapsed; focus staying on the toggle as it moves. Native window dragging is not observable from Playwright.
