# X30 — Agents mode: a sidebar for Agents and their sessions

> **Status: Implemented.** The design was reviewed and approved in Claude Design on 2026-11-27 (canvas "Atelier — Agents, first class", page "Agents mode").
>
> **Amended 2026-12-10:** §19 is Implemented.
>
> **Amended 2026-12-18:** §20 (an Agent shows a query) is **Draft**: built to its text, designed without a Claude Design pass by the maintainer's waiver, and waiting for the maintainer to accept it.

## Purpose

[X27](./X27-agent-access.md) let Agents read shared Connections, but in the app they were scattered over seven places: a Settings section, a status-bar control, four Share menus and a token window. None of them answered what a user asks: which Connections can an Agent reach, which Agent is this, what did it do, and does it want something from me. X30 gives Agents one place. The sidebar switches between **Databases**, today's navigator, and **Agents**, which lists only Agents and their sessions. Each item opens in one Agents tab: Home, an Agent, a session. Requests that need the user arrive as toasts wherever the Needs you list is not on screen, and a badge on the switch keeps the count. With the window in the background, a badge on the app icon keeps the same count, and an OS notification, if the user turned it on, announces each new item (§8.1).

## Scope

### In

- The sidebar mode switch, the Agents sidebar and the Agents tab.
- **Home**: what needs you, which Connections Agents can reach, setup on first run, all activity.
- **Session page**: who it is, what it asks, what it did.
- **Agent page**: the token's sessions, copying its setup again, renaming and revoking it.
- **Connect an Agent**: the guided copy-paste-connect panel on X27 §16.8.
- **Setup & capabilities**: the Agent Access switch, the bridge, troubleshooting, and what Agents can and cannot do.
- Toasts and the badge outside the Needs you list (§10.1).
- The app icon's badge, and an OS notification behind a preference, for requests while the window is in the background (§8.1).
- Agent calls in a collection's two History popovers, Documents and Aggregation.
- Settings → Agent Access reduced to a pointer.
- The command palette entries and the `agents.share` hint.

### Out

- **An Agent asking the user to run a script or an update.** It is drawn on the canvas as future work. It needs its own spec and threat model, because what it asks for writes to a database: an Agent steered by text in the data could ask for something harmful. When it comes, it reuses Needs you and the toasts below.
- Anything outside the app window other than §8.1's icon badge and its opt-in OS notification: no sound, no email, no other channel. (Until 2026-12-17 OS notifications were out of scope altogether; §8.1 reopens that, with the notification off by default.)
- Sharing below the Connection (X27 §1).
- Anything that lets an Agent act without a click: X27's and X28's rules are unchanged.

## Dependencies

- [X27](./X27-agent-access.md), §16 in particular: sessions, Connection requests, the log channels, the setup copy.
- [X28](./X28-agent-proposals.md): Proposals, their strip and their channels.
- [W01 §14](./W01-workspace-shell.md): the shell bands, the tab strip, the keyboard table. §15 there points here.
- [W02](./W02-db-collection-navigator.md): the Databases sidebar, unchanged apart from the shared marker (§10).
- [W09](./W09-saved-queries.md), [W10](./W10-recent-preview.md): the Saved | History popover.
- [X06](./X06-feature-hints.md): the `agents.share` hint.
- [X07](./X07-command-palette.md): palette commands.

## 1. Terms

- **Agents mode**: the sidebar showing Agents instead of databases.
- **Agents tab**: the one workspace tab that shows Agents pages.
- **Needs you**: the list of open requests from Agents: Connection requests (X27 §16.6), `pending` Proposals (X28) and Query requests (§20). A `later` Proposal is listed apart, under Not now, and is not counted.
- **Session**: one Agent client connection (X27 §16.2), live or ended.

X27 §1's terms are kept in every string. "MCP" appears only where the user must match a client's own wording ("Add L'Atelier to Claude Code (MCP)").

## 2. The mode switch

- A compact pair of 24px icon tabs (a database, a plug) at the right of a 36px row above the navigator's filter: **Databases** | **Agents**, `role="tablist"` with arrow keys and one tab stop. The names are visually hidden text, so each tab's accessible name is still "Databases" or "Agents"; the tooltip shows the name and ⌘⇧A. The selected tab draws the shared accent underline. The Agents tab carries a badge with the Needs you count over its corner, hidden at zero. The badge's accessible text is "{n} Agent requests".
- It is always shown, whether Agent Access is on or not. It replaces the status bar's "Agents off" as the way into the feature: on first run, Home is the setup.
- The mode is stored in `app_state` under `sidebar.mode` (`'databases' | 'agents'`), added to the renderer's `prefs` allowlist (`electron/ipc/prefKeys.ts`) with that enum schema. It survives relaunch.
- **⌘⇧A** switches modes and moves focus into the sidebar. It is not bound anywhere today (checked on 2026-11-27). Like W01 §14.11's keys, it does not fire under an open dialog, and it is listed in the cheat sheet and the switch's tooltip.
- Switching to Agents opens the Agents tab, or focuses it, on the page it last showed in this run, otherwise Home. Switching to Databases focuses the tab that was focused before. Choosing a tab in the strip never changes the mode.

## 3. The Agents sidebar

> Amended on 2026-12-10 by §19.4: rows show the folder, the call count and a problem marker, empty ended sessions are hidden, Show all carries a count, and only the Agent whose sessions changed is re-read.

From top to bottom:

1. **Home**, with the Needs you badge.
2. A header, **Agents**, with a gear button, "Setup & capabilities" (§7).
3. One row per Agent Token, by name, sorted with `localeCompare`: a key icon, the name, and at the right "{n} live", "last seen {relative}" or "never connected". It expands to its sessions:
   - the live sessions, newest first: a green dot, the client's name, and a second line with the folder's last segment and the time since it connected ("shop-api · 34 min"), with a badge when the session has open requests. A session with no folder shows the client's version instead;
   - then up to five ended sessions, dimmed, "ended · today 09:12–09:40", and **Show all** when there are more, which opens the Agent page.
4. At the bottom, **+ Connect an Agent** (§6).

- The list is a `role="tree"` with the navigator's keyboard model ([W02](./W02-db-collection-navigator.md)): arrows move, Right and Left expand and collapse, Enter opens.
- Expansion is kept in memory for the run. An Agent with a live session starts expanded.
- An Agent row's menu: **Copy setup again…**, **Rename…**, **Revoke…** (§5.3).
- With no Agent yet, the sidebar shows Home and the Connect button only.
- Client names and folders are untrusted text (X27 §16.5): rendered as text, cut with an ellipsis, with the full value in the tooltip.

## 4. The Agents tab

> Amended on 2026-12-18 by [W01 §16](./W01-workspace-shell.md): the strip shows the short label `Agents · {page}` (a session shows only its Agent), with the full label in the tooltip and the accessible name; there is no Connection header left in the strip for the tab to differ from.

> Amended on 2026-12-10 by §19.5 and §19.8: a session's label carries its start time, and the breadcrumb's crumbs open their pages.

> Amended on 2026-12-18 by [W01 §16.5](./W01-workspace-shell.md): the breadcrumb is the header at the top of the Agents page's content, no longer in the title bar.

- One tab, labelled "Agents · {page}" (Home, the Agent's name, or "{Agent} · {folder or client}" for a session), with the plug as its kind icon and the Needs you count (§8) after the label, nothing at zero. It is neutral: a grey rule in place of a Connection colour, and no Connection header, so it cannot be taken for a Connection's group. The breadcrumb, a header at the top of the page ([W01 §16.5](./W01-workspace-shell.md)), reads `Agents › {page}`, or `Agents › {Agent} › {session}`.
- Opening any sidebar item shows it in this tab. There is never a second Agents tab.
- While the first read of Agent Access state is out the tab says "Loading…". If that read fails it says "Could not read Agent Access state." with a **Retry**, never "Loading…" for good.
- It is a **renderer-only tab**. It is never sent to `tabs:*` or stored in `workspace_tabs`: every row there belongs to a Connection by foreign key, and the Agents tab has none. So:
  - it is always **last** in the strip and cannot be dragged; the stored tabs keep their own `position` values, unaffected by it;
  - it answers to ⌘W and ⌘⌥←/→ like any tab, and ⌘1–⌘9 count it where it is drawn, last;
  - after a relaunch it is absent until the user switches to Agents mode or uses the Agents sidebar. If it was focused at quit, the last focused stored tab is restored as the Focused Tab.
- Closing it leaves the mode as it is. The next switch to Agents, or a click in the Agents sidebar, opens it again.

## 5. Pages

### 5.0 Leaving a page and coming back

- The Agents tab remembers how each of its pages was left, for as long as the app runs: All activity's filters, its open call and how far its list was scrolled; a session page's Outcome filter, open call and scroll; an Agent page's Sort by, folder, Hide empty sessions and Only with problems, and its scroll; every other page's scroll. It holds this in its own state, not in a stored tab's state, so a relaunch starts every page fresh.
- Another tab coming forward, or another Agents page opening, does not reset any of it: coming back finds the same filters, the same call open and the list where it was. A page that is still reading its rows when it returns is put back as far as its rows reach; older rows are read as the list is put back, until its place is reached or the log runs out.
- A link to All activity that names no filter (Home's **All activity**, the command palette's **Agents: All activity**) opens it with the filters it last had. A link that names one (a Reached pill, a Connection's last call on Home, a collection's activity) shows exactly what it names. Clearing the last filter on the page itself leaves it cleared.

### 5.1 Home

> Amended on 2026-12-10 by §19.2, §19.6 and §19.8: refused and failed are told apart, All activity gains columns, filters and a virtualized table, and Last Agent call opens the activity behind it.

- **Header**: "Agents", one status line ("Agent Access is on · 3 live sessions from 2 Agents", "Agent Access is off", "Bridge not installed"), the **Agent Access** switch (the one of Setup & capabilities, same label, which is also its visible `<label>`, so a click on the words flips it: on goes through X27 §3.1's main dialog, off is immediate and asks nothing), and **All activity** and **+ Connect an Agent**.
- **Setup.** While Agent Access is off, or no Connection is shared, or no session has ever been recorded, a checklist comes first: **Turn on Agent Access** (X27 §3.1's main dialog), **Share a Connection** (scrolls to the table below), **Connect an Agent** (§6). Each step is ticked from real state; the last ticks when the first session is recorded. It shows whenever one of the three is not true, so turning Agent Access off later brings it back with the other steps already ticked.
- **Needs you** (§8): every open request from every session, newest first, with Not now collapsed below.
- **Connections Agents can reach**: every saved Connection, shared ones first, then by name with `localeCompare`. Columns:
  - the Connection, with its status dot and the last privilege result as a pill: read-only, can write or cannot verify (X27 §3.3);
  - **Shared**, a switch. Turning it on calls `agentAccess:set-shared`, so main's dialog and privilege check run as today. Turning it off is immediate;
  - **Status**: "Connecting…" while a connect is in flight and "Error" after a failed one, whatever the sharing; otherwise "Open · reachable", "Not open", "Open · not shared" or "Closed · not shared";
  - **Used now by**: the live sessions that called it in the last five minutes;
  - **Last Agent call**: a relative time, "refused · {relative}", or "never". When that Connection's Read Log could not be read it says "could not read" instead of "never", is no link, and carries **Retry**, which reads that Connection again. A call that arrives live replaces the failed read with itself;
  - an action: **Open** on any Connection that is not open and not connecting, shared or not. On an errored one it connects again. Opening an unshared Connection does not share it.

  Above the table a **Filter connections** box narrows the rows to names containing the typed text (case-insensitive); with no match the table says "No connection matches". The **Connection**, **Status** and **Last Agent call** headers sort: first click ascending (A to Z, open first, most recent call first), second descending, third back to the default order above. **Open** is drawn as a tinted button so it reads as the way to open a closed Connection.

  A row with an open Connection request is tinted with the warning colour and names the Agent that asked. Under the table: "An Agent sees a Connection only while it is shared and open."
- **All activity**: the whole Agent Read Log in this tab, as the session page's Activity (§5.2) with filters for Agent (revoked ones included, §19.6), Connection and outcome.

### 5.2 Session page

> Amended on 2026-12-10 by §19.2 and §19.5: Refused only becomes an outcome filter, the detail shows what the Agent was told, Reached pills open the activity behind them, and previous and next session buttons join.

- **Identity**, each value with where it comes from:
  - **Agent**: the token's name, "your name for this token, checked at connect";
  - **Client**: name and version, "as the client reports it";
  - **Folder**: the display form, "reported by the bridge", or "not reported" for a bridge speaking protocol 1;
  - **Session**: a short id, the time it connected, and "live" or "ended {time} · {reason}";
  - **Reached**: a pill per Connection this session called, a refused one in the warning style with its code in words ("refused, not open").
- Pills for the call count and the refusal count.
- **End this session** (`agentAccess:end-session`) closes that one session; the client may reconnect. **Revoke {Agent}…** asks in an app dialog and calls `agentAccess:revoke-token`, which ends every session of that token. Both are absent on an ended session.
- **Needs you** for this session, with its pending Note Proposals.
- **Notes** ([X31 §7](./X31-catalog.md)): a block under Needs you listing this session's Note Proposals, each as `{db.collection}` and its status in words, then each line as `{field}: saved`, `waiting for you`, `declined` or `no longer needed`, with **Review** while one is pending or set aside. It is absent when the session filed none.
- **Activity**: `agentAccess:list-calls` for the session, newest first, appended live from `agentAccess:call-event`. Columns: time, tool, target, result (`50 documents · 38 ms`, `refused · not open`, `50 documents · cut at the limit (50)`, and `asked you to open {Connection}` for an `INPUT_REQUIRED` asking round, [X29 §5](./X29-agent-access-mcp-2026.md)). A refused row has the warning tint. The detail of a `submit_notes` row lists its fields as **Saved**, **Waiting for you** and **Unchanged** (an empty field reads "the collection", or "the database" when the call named no collection), with **Review** while its Proposal is still open. **Refused only** filters; paging loads older rows on scroll. A row opens a detail panel:
  - the request as sent, as JSON text, with the limits applied and the outcome;
  - **Open as query** on an `ok` row of `find`, `count` or `aggregate` whose request was not cut at 16 KiB. It opens a collection tab with the filter, sort, projection, limit and skip (a count's filter only), or the pipeline, in place. The skip fills the tab's Skip field (W15 §4.4), 1 to the 10,000 X27 allows; an Agent that sent none, or 0, leaves it blank. It **does not run it**: it would run with the user's permissions, so the user reads it and presses Run. A find or count marks the tab Agent-seeded in its stored state (`agentSeeded`), and an Agent-seeded query never runs automatically: not on landing, not when its Connection connects later, and not after a relaunch as the tab restored in front (W01 §14.10). The user's first Run in that tab clears the mark, and the tab restores as any other from then on. A pipeline opens on the Aggregation view, which never runs by itself;
  - **Open collection** on every row that names a database and a collection, whatever its tool or outcome. It opens that collection's tab, or brings its tab forward, without running anything. The tab stays unrun, after a relaunch too, until the user's first Run, by the stored hold a collection link uses (`heldUnrun`, [X32](./X32-app-links.md) §6), with no Agent tag; a tab that has already run since launch is not held. While the Connection is not open it stays in place (reachable by keyboard) with the title "Open the Connection first" and does nothing;
  - **Copy** on every row. A refused or cut request gets Copy only, because a document can steer an Agent into asking for `$out` or `$merge`, and that must never be one click from running.
- An ended session's page shows the same sections, read-only.

### 5.3 Agent page

> Amended on 2026-12-10 by §19.3: sort, folder filter, hidden empty sessions, a count, live updates that keep the loaded pages, and Clear ended sessions.

- The token's name, when it was created and last used, and its sessions, live and ended, with **Show more** paging through `agentAccess:list-sessions`.
- **Copy setup again…** opens the Connect panel (§6) bound to this Agent, in its reconnect wording, instead of a dialog of its own. If the Agent is revoked while the panel is open, it says "This Agent no longer exists: it was revoked." with a way back to Home. A new Agent's preview shows `latelier`, or `latelier-AGENT_NAME` once `latelier` is taken, since the name derives from the name typed (`AgentAccessState.newAgentSetup`). Pressing Copy there runs X27 §16.8's `copy-setup`; the confirm says the token will be regenerated and live sessions will end.
- **Rename…** (`agentAccess:rename-token` `{ id, name }`, 1 to 64 characters, as `agent_tokens.name`). The Read Log keeps the name each row was written with.
- **Revoke…**, as on the session page.
- **Notes** ([X31 §6](./X31-catalog.md)): the switch "Save Notes without asking", whose turning on asks in main's own dialog (`agentAccess:set-note-trust`) and whose turning off is immediate; the count of the Agent's Unreviewed Notes; **Review**, which opens them with **Keep**, **Edit** and **Delete** on each; and **Delete unreviewed Notes ({n})…**, which asks "Delete {n} notes {Agent} saved without review?" and says it cannot be undone and that Notes the user kept or wrote stay. The delete sends the count the user was shown; when the Agent has a different number now, main deletes nothing and answers CONFLICT, and the page says so. The delete action is also reachable from the Unreviewed group in Needs you, so it survives revoking the Agent.

## 6. Connect an Agent

A panel in the Agents tab, from + Connect an Agent, the checklist, or the palette.

1. **Name and client.** A name ("Work laptop") and a client: Claude Code (command), Claude Code (JSON), Claude Desktop, Cursor. These are the `SnippetClient` values main already builds (`electron/agent/snippets.ts`).
2. **Copy the setup.** One button calls `agentAccess:connect-client`. Main asks its one-question confirm, creates the token and writes the setup to the clipboard (X27 §16.8). Only when the call resolves does step 1 turn green, with "Copied to your clipboard at 11:02", and a toast says "{client} setup copied. It contains the Agent Token for “{name}”. Paste it into {client} now." Cancel leaves the step as it was. After a first success the panel holds the new token's id, and pressing Copy again calls `agentAccess:copy-setup` on it (a regenerate), so a second press never creates a second Agent with the same name.
3. **Paste it.** Where the setup goes for that client, and the setup itself with `YOUR_TOKEN` in place of the token. A new Agent shows `AgentAccessState.snippetTemplates` (main builds one per client with the placeholder, as it builds `claudeCodeCommand` today; never a token). An existing Agent shows its own, from `AgentAccessState.agentSetups[tokenId].templates`, under its own server name (X27 §16.8). For Claude Code (command) three lines follow: "Check it: `claude mcp list` should show {name} connected.", "Remove it: `claude mcp remove {name} --scope user`." and the bridge's `--doctor`, to run with `LATELIER_AGENT_TOKEN` set: it checks the bridge, the app and the token (X27 §17.8). For the JSON clients, "merge its {name} entry" names the derived key.
4. **Wait for the connection.** "Waiting for {client} to connect…" turns into "Connected: {client name} {version}", with a link to the session, when the first session with that token arrives.

The wording of where to paste for Claude Desktop and Cursor is checked against the current clients when this is built (manual test). Until then it names the client's MCP settings without a menu path.

**Copy is blocked** while Agent Access is off ("Agent Access is off") or the bridge is not installed ("The Agent Bridge is not installed"): the button is disabled and one line of red text below it gives the reason, since a setup copied then would wait for a first call that cannot arrive. Agent Access is checked first.

**Reconnecting.** An Agent's **Copy setup again…** (the sidebar menu, the Agent page) opens this panel bound to that Agent, always fresh: the heading is "Reconnect {name}", step 1 reads "Copy the setup again (this replaces the old token; its live sessions end)", there is no name field to fill, and the last step reads "Waiting for {name} to reconnect…" until a session of that token starts **after** the copy, since copying ended the ones before it. Then it turns to "Connected" with the link to the session, as for a first connect.

Losing the clipboard means **Copy setup again**: the token is never on screen and never in the renderer.

## 7. Setup & capabilities

The gear in the Agents sidebar header opens it in the Agents tab:

- **Agent Access**: the switch (X27 §3.1's main dialog to turn on; off is immediate) and one status line. While the switch is on but the server could not start listening (X27 §4.4), one more line in the red inline-error style (`role="alert"`) says "Agent Access is on, but L'Atelier could not start listening: {reason}." The same line shows in Settings (§11), which draws the same switch.
- **Notifications**: a switch under the Agent Access switch, "Notify me when an Agent needs me and L'Atelier is in the background", off by default (§8.1). Settings draws the same switch with the Agent Access one.
- **Bridge**: installed or not, its path, and **Remove bridge** (refused while Agent Access is on, as today). When the copy is missing the line reads "The Agent Bridge is not installed: {reason}.", the reason being one short phrase from a fixed list in main ("this build of L'Atelier does not include it", "the disk is full", "the system refused to write it (permission denied)", "its folder is read-only", "the existing file is in use", "the copy failed"), never a path or the system's own message; before main has tried, the line has no reason. A **Retry** button next to it asks main to copy the bridge again and the state that comes back shows the new reason, or the bridge installed.
- **Troubleshooting**, collapsed: the socket path and, on Windows, X27 §4.3's pipe caveat in plain words.
- **What an Agent can do**: the tools in groups. Explore: list Connections, databases, collections and indexes, collection schema, collection stats, server info, and the three Catalog reads of X31 §5: describe a database, describe a collection, search the catalog. Read: find, count, distinct values, aggregate. Check: explain. Relations: list and suggest references. Propose: a Reference Rule, reading the status of a Proposal it filed, and listing the Proposals it filed with what you decided. Show: a query for you to look at, in a tab it fills but never runs (§20). Then the limits from X27 §6.4 and §9.2 as a short table; the size card reads "64 KiB per answer by default, up to 1 MiB on request, cut cleanly and labelled", and the queue card reads "2 + 16 running + waiting per Connection (15 s at most), then BUSY", the numbers of X27 §6.4.
- **What an Agent never does**: write to a database, see a host, URI or credential, open a Connection, run `$out` or `$merge`, read `admin`, `local`, `config` or `system.*`.
- **Prompts that work**: three examples ("Which collections in Local dev reference customers?", "How many orders failed yesterday on Local dev?", "Propose Reference Rules for shop.orders").

## 8. Needs you

> Amended on 2026-12-10 by §19.7: Connection requests are grouped by Connection, with Not now for all.

One list model, used on Home, on a session page and by the toasts:

| Kind | Sentence | Actions |
| --- | --- | --- |
| Connection request | "**{Agent}** asked for **{Connection}**. It is shared, but not open, so the call was refused", or "… so the call is waiting for you" when the client paused it ([X29 §4](./X29-agent-access-mcp-2026.md)); then accept in {client} to continue. Meta: client · folder · time · `{tool} on {db.collection}` | **Open {Connection}** (the user's ordinary connect action) · **Not now** (`agentAccess:dismiss-request`) |
| Proposal (`pending`) | "**{Agent}** proposes a Reference Rule `{source} → {target}`" Meta: client · folder · time | **Review** (opens it in the session page, with X28 §5's reason and check) · **Decline** (X28's decline, after an app confirm) |
| Note Proposal (`pending`) | "**{Agent}** proposes {n} notes on `{db.collection}`" Meta: client · folder · time | **Review** (a dialog: each line ticked with the current Note beside the proposed text, saved for the family or this connection only) · **Decline** (declines every line, after an app confirm) |
| Unreviewed Notes | "**{Agent}** saved {n} notes you have not reviewed" Meta: time of the newest | **Review** (a dialog with **Keep**, **Edit** and **Delete** on each Note) |
| Query request (§20, Draft) | "**{Agent}** wants to show you a find on **{db}.{collection}**" ("an aggregation" for a pipeline), the Agent's reason under it as a quote. Meta: client · folder · time | **Open** (the pre-filled, unrun tab) · **Decline** |

- Newest first. Proposals set aside sit under a collapsed **Not now ({n})**, each with **Review** and **Move back**.
- **One word per action**, on the toasts, in Needs you and on the Proposal card and strip, kept in one module (`actionWords.ts`) that a new kind of item reuses:

| Action | Word |
| --- | --- |
| Set an item aside; it can come back | **Not now** |
| Bring a set-aside item back | **Move back** |
| Refuse this item; for a Proposal this also stops the Agent proposing the pair again, so it asks an app confirm ("Decline this Proposal?") | **Decline** |
| Open a Proposal for a decision | **Review** |

  "Later" and "Never for this pair" are retired words in Agents mode. X26's discovery strip is not an Agent surface and keeps its own wording.
- Each item's tile is in the warning colours for a Connection request (a refusal) and for the Unreviewed group (saved Notes nobody has kept), and in the accent colours for a Proposal, a Note Proposal and a Query request (suggestions).
- The badge counts Connection requests, `pending` Proposals, `pending` Note Proposals and Query requests (§20). The Unreviewed group is listed but never counted, and never toasts; the heading's count leaves it out too.
- Note Proposals set aside sit under **Not now ({n})** with Proposals. A Note Proposal toasts like a Proposal, and two or more from one Agent fold into one toast, "{n} Note Proposals from {Agent}"; another Agent's stay apart.
- An empty list says "Nothing needs you. Agents never change your data; when one needs something, it shows here."

### 8.1 Outside the window

*(Added 2026-12-17; reopens the scope-out of OS notifications. Built without a Claude Design pass, by the maintainer's waiver for that run; the defaults below are open to review.)*

- **App icon badge.** Main sets `app.setBadgeCount(n)`, where `n` is the number the in-app badge shows (one per Connection with requests, plus each `pending` Proposal and Note Proposal; Unreviewed Notes do not count). It moves whenever the state or a Proposal changes, so it is right with the window closed to the Dock, and it is 0 (cleared) when nothing needs the user. The number is on macOS and on Linux desktops that support it; Windows has no such badge, and main does not set one there.
- **OS notification**, **off by default**, behind the preference `agents.notifyOutsideWindow` (a boolean in `app_state`, read and written through `prefs`; an absent value reads as off). Its switch is "Notify me when an Agent needs me and L'Atelier is in the background", in Setup & capabilities (§7) and Settings (§11). While it is on and the window is **not focused**, each **new** Needs you item shows one notification titled "L'Atelier": "{Agent} asks you to open {Connection}" for a Connection that had no open request, "{Agent} proposes a Reference Rule" for a new `pending` Proposal, or "{Agent} proposes Notes" for a new `pending` Note Proposal. A later refusal on a Connection that already has a request is not new. The Agent's and the Connection's names are untrusted text: main replaces each run of control, format (zero-width, bidi override) and separator characters with a space, cuts each name at 60 code points without splitting a surrogate pair, and escapes `&`, `<` and `>` before it is shown.
- **Never for what was open at launch**, nor for what arrived while the preference was off or the window had focus: the notifier remembers every item it has seen, whether or not it showed one. An item that goes away (opened, set aside) and comes back is new again.
- **Click.** Clicking a notification restores and focuses the window and pushes `agentAccess:focus-needs-you-event`; the renderer shows Agents Home, where Needs you is listed, from whatever screen it is on.
- A Proposal set aside as `later` is not counted and does not notify, as in the in-app badge.
## 9. In a collection's History

Agent calls on a collection appear in its two histories, beside the user's own runs: the Documents view's Saved | History popover ([W10 §6](./W10-recent-preview.md)) and the Aggregation view's History popover ([W10 §1](./W10-recent-preview.md), Aggregation tab usage):

- A segmented filter, **All · Mine · Agents**, defaulting to All.
- Agent rows come from `agentAccess:list-calls` filtered to the tab's Connection, database and collection: finds and counts in the Documents history, `aggregate` calls in the Aggregation history. They merge with the user's rows by time. Nothing is written to `recent_queries` (X27 §6.3).
- Each Agent row carries a chip, "Agent · {client name}", and its tooltip names the Agent and session. A row whose call has a session also carries a **Session** link, which closes the History and shows that session's page in the Agents tab; a call with no session has none.
- Agent rows offer **Load**, which fills the editor without running, never "Run here". Load marks the tab Agent-seeded as Open as query does (§5.2), so the loaded query never runs automatically, on a later connect or after a relaunch, until the user runs it. In the Aggregation history Load replaces the pipeline, with an Undo toast when it had stages, and marks the pipeline, not the tab's find, as from an Agent. Refused and cut rows, and a pipeline with `$out` or `$merge`, offer Copy only, for the reason in §5.2.
- The footer links to the session pages: "All Agent activity on {collection}" opens All activity filtered to it.

## 10. Databases mode

### 10.1 Toasts

- A toast for each **new** Needs you item: one per Connection request (a later refusal of the same pair updates it, never adds one) and one per new `pending` Proposal. Ordinary Agent calls never toast.
- Newest on top, bottom right, above the status bar. Each shows the sentence of §8 and two actions:
  - Connection request: **Open {Connection}**, **View session**;
  - Proposal: **Review** (switches to Agents mode on it), **Not now** (hides the toast and sets the Proposal aside; it waits under Not now in Needs you).
  - Query request (§20, Draft): **Open**, **Not now** (hides the toast; the request stays in Needs you), **Decline**.
- A request toast **stays until acted on or dismissed** (✕). Dismissing hides the toast only; the badge keeps the item.
- From the fourth open request toast, they fold into one: "{n} Agent requests" with **Open Agents**.
- Proposal toasts fold on their own count, from the fourth: "{n} Proposals from {Agent}" when they all come from one Agent, else "{n} Agent Proposals", with **Open**, which shows the Proposals in Needs you and hides the toasts. The fold stands where the newest of them stood. A new kind of Needs you item folds by the same rule.
- No toast is shown while the Needs you list is on screen: the Agents tab in front, on Home. The item appears in the list in place. Agents mode alone does not suppress it: with a collection tab in front, or on another Agents page, the toast shows as in Databases mode. That includes a session page, although it lists that session's own requests (§5.2): the toast is for requests from any session, and a second sign of one that is on screen costs less than missing one that is not.
- **Open {Connection}** on a toast, in Needs you or on Home is the user's ordinary connect action. If it fails, a notification says "Could not open {Connection}. {reason}", since the Connection pane that would show the error is not on screen.
- The region is `role="region"` with `aria-label="Agent requests"` and is one polite live region (`aria-live="polite"`, `aria-relevant="additions"`), so a new toast is announced and none takes focus. A toast carries no role of its own, so nothing nests.
- Each ✕ is named for what it closes: "Dismiss request for {Connection}", "Dismiss Proposal from {Agent}", "Dismiss {n} Agent requests", "Dismiss {n} Proposals from {Agent}". A Needs you button that acts on one session names it too ("Not now: {request}").

### 10.2 What moves out of Databases mode

> Amended on 2026-12-18 by [W01 §16](./W01-workspace-shell.md): the tab strip has no group header, so the shared marker sits on the navigator root and the Switcher rows only.

- **The status-bar Agents control** (X27 §12.2) is removed, and its Share and Agent Access switch with it. The status bar holds the Connection, and one read-only line about Agents (§10.3). The switch's badge replaces its count.
- **Share actions**: the navigator root's context menu keeps **Share with Agents…** and **Stop sharing with Agents**, the one in-context place. The Switcher, Connections table and Server Tab entries are removed. Home's table is where sharing is managed.
- **The shared marker** moves before the Connection's name on the navigator root and the Tab Group header, so the row's hover buttons no longer cover it. It uses the plug icon everywhere (the navigator's Share action used a link icon). Its tooltip gives the last privilege result. The Switcher's rows and the Connections table show it too.

### 10.3 The status bar's Agent item

- Beside the Connection, in the status bar's text style: "{n} Agent connected" or "{n} Agents connected", n being the Agents (tokens) with a live session, and " · reading" while any Agent call landed in the last 5 seconds. "Reading" comes from the live call push alone: the bar reads no log, so it costs nothing before the Agents tab has opened.
- Absent while no Agent has a live session, whether Agent Access is on or off. With Agent Access on and no session there is nothing to count, so it says nothing.
- It is a button: a click or Enter shows Home in the Agents tab, in Agents mode. It carries no switch; the Agent Access switch is Home's (§5.1).

## 11. Settings → Agent Access

Reduced to the switch, one status line, the notification switch of §8.1 and **Open Agents**, which switches to Agents mode on Setup & capabilities. The token table, setup steps, shared list and can/cannot copy move to §5–§7.

## 12. Palette and hint

- [X07](./X07-command-palette.md) commands: **Agents: Home**, **Agents: Connect an Agent**, **Agents: All activity**, **Agents: Setup & capabilities**, and **Toggle Agents sidebar** (⌘⇧A).
- [X06](./X06-feature-hints.md)'s `agents.share` hint is anchored to the mode switch instead of the removed status-bar control. It shows under the same condition (a collection tab of an open Connection, Agent Access off, nothing shared) and its Set up action switches to Agents mode on Home.

## 13. IPC

On top of X27 §16.9 and X28 §8, through the 5-file contract:

- `agentAccess:end-session` `{ sessionId }`: closes one live session, recorded with X27 §16.2's `end_reason` `user-ended`.
- `agentAccess:rename-token` `{ id, name }`.
- `AgentAccessState.snippetTemplates`: `Record<SnippetClient, string>`, each built by main with `YOUR_TOKEN`. Never a token.
- `AgentAccessState.agentSetups`: per Agent id, its MCP `serverName` and the same four setups built under it. Never a token.
- The `sidebar.mode` and `agents.notifyOutsideWindow` preferences on the existing `prefs` channels.
- `agentAccess:install-bridge` (no input) → `AgentAccessState`: copies the bundled bridge to the per-user path again (Setup's Retry) and answers with the new state. Allowed while Agent Access is on: the copy goes in through a rename.
- `AgentAccessState.bridgeError`: `string | null`, why the bridge copy is missing (§7); null while it is installed.
- `agentAccess:focus-needs-you-event` (push, no payload): the user clicked an OS notification (§8.1). The renderer subscribes with `window.atelier.agentAccess.onFocusNeedsYou`. Its name carries the `-event` suffix every push channel has.
- §20 (Draft): `AgentAccessState.queryRequests`, `agentAccess:open-query-request` `{ id }` and `agentAccess:decline-query-request` `{ id }`.
- `AgentCallSummary.appliedLimits` and `AgentCallRow.appliedLimits`: `Array<'limit' | 'bytes'> | null`, the limits that cut the result (§19.6; X27 §11.1).
- [X31 §9](./X31-catalog.md)'s `agentNoteProposals:list`, `:decide`, `:later`, `:reopen` and `:changed-event`, and `agentAccess:set-note-trust`. `AgentTokenInfo` gains `saveNotesUnreviewed` and `unreviewedNoteCount`, and a call row gains `resultSummary`.

No channel carries a secret, and the `SECRET_INPUT` allowlist is unchanged.

## 14. What this supersedes

- X27 §11.3 and §12.1–§12.3: the read count, the Settings section, the status-bar control, and the Share entries listed in §10.2.
- X27 §5.2's token window, through X27 §16.8.
- W01 §14 gains the mode switch, the Agents tab kind and ⌘⇧A ([W01 §15](./W01-workspace-shell.md)).

## 15. Decisions recorded

Settled at the canvas review on 2026-11-27, with the proposed defaults:

- Agents pages open in **one reused tab**, not in a main area that replaces the tabs.
- A request toast **stays until acted on or dismissed**.
- Requests to run a script or an update come **later, in their own spec**.
- An accepted Proposal is saved for **this Connection only** by default (X28 §6).
- The setup is cleared from the clipboard **after five minutes** if unchanged (X27 §16.8).
- History's filter defaults to **All**.
- The costs: a migration for sessions (X27 §16.2) and a bridge change for the folder (X27 §16.3).

Settled for §19 on 2026-12-10, inside the approved layout, with no new canvas review: the additions are columns, filters, row text and toolbar controls in places the canvas already has.

- **Refused and failed are two words**, with two tints: a policy decision is not a fault, and a timeout must not read as the user's sharing choice.
- **Hide empty sessions is on by default**, on the Agent page and in the sidebar. A live session always shows.
- **Needs you groups by Connection**, and the badge counts groups: three sessions asking for one Connection is one thing to do.
- **Clearing sessions is confirmed by main**, not by an app dialog: it deletes Agent Read Log rows, which are the user's record of what Agents read.
- **A session is named by its start time** in its tab label, not by its id: two sessions in one folder differ by when they started.

Settled on 2026-12-17: for requests outside the window, **the icon badge comes first and the OS notification is a preference, off by default**. This reverses §Scope's earlier "Out" line. The remaining choices of the first build (the wording of the two notifications, the switch's place under the Agent Access switch, one notification per new item with no folding, a click that opens Home) were made without a canvas review and are open to the user's.
## 16. Acceptance criteria

- The switch shows Databases and Agents with the Needs you count, survives relaunch, and ⌘⇧A toggles it except under a dialog.
- Agents mode lists Agents with their live sessions and up to five ended ones, and opens each in the single Agents tab. The Agents tab is never written to `workspace_tabs`.
- Home lists every saved Connection with its shared, open and privilege state. The switch shares through main's dialog. A shared Connection that an Agent asked for shows the request and an Open button that uses the ordinary connect action.
- The setup checklist ticks each step from real state, shows while any step is not true, and is absent while all three are.
- A session page shows the Agent, the client as reported, the folder as reported (or "not reported"), the Connections reached, and its Activity, live.
- Open as query fills a tab without running, only for an `ok`, uncut `find`, `count` or `aggregate`. Refused and cut requests offer Copy only.
- An Agent-seeded query (Open as query, History Load) never runs automatically: not on landing, not on a later connect, not after a relaunch. The user's first Run clears the mark. A tab opened by Open collection is held the same way until its first Run.
- Connect an Agent reports "copied" only after main resolves, never shows a token, and turns to "Connected" on the token's first session.
- Connect an Agent cannot copy while Agent Access is off or the bridge is missing, and says why. Copy setup again… opens it bound to that Agent and completes on a session that starts after the copy. A second Agent's setup registers `latelier-<slug>`, and the paste text says how to check and remove it.
- A failed read of Agent Access state, of a Connection's last call, or of older calls says so with a Retry, and is logged.
- Each new request toasts once, stays until acted on or dismissed, and folds into one from the fourth. While the Needs you list is on screen (the Agents tab in front, on Home) nothing toasts.
- The status-bar Agents control is gone. The Switcher, Connections table and Server Tab have no Share entries. The navigator root keeps them, and the marker sits before the name.
- A collection's histories list that collection's Agent calls with a chip, finds and counts under Documents and `aggregate` calls under Aggregation; both filter All · Mine · Agents, and Agent rows Load without running.
- Every Agent-supplied string renders as text only.

## 17. Test cases

**Unit**

- `needs-you.spec.ts`: merging Connection requests and Proposals, the badge count (Not now excluded), ordering.
- `agent-toasts.spec.ts`: one toast per new item, updates in place, the fold from the fourth, none while the Needs you list is on screen.
- `agents-open-connection.spec.tsx`: a toast with a collection tab in front in Agents mode and on another Agents page, none on Home; a connect that resolves with status `error`, and one that rejects, each show "Could not open {Connection}. {reason}"; a connect that succeeds shows nothing.
- `agent-activity-row.spec.ts`: the seed carries a find's limit, as a plain number or a BSON number, and none for a count, a missing limit or a value that is not a positive integer.
- `prefKeys.spec.ts` (extend): `sidebar.mode` accepts the two values only.

**Component** (mocked `window.atelier`)

- `agents-mode-switch.spec.tsx`: the badge, ⌘⇧A, inert under a dialog, focus moves into the sidebar.
- `agents-sidebar.spec.tsx`: Agents, live and ended sessions, Show all, the tree keyboard model, a long hostile client name rendered as text.
- `agents-home.spec.tsx`: the checklist ticking, the Connections table rows and states, the switch calling `set-shared`, the request tint and its Open.
- `agents-session-page.spec.tsx`: identity sources, the folder "not reported", live append, Refused only, Open as query rules, End and Revoke.
- `agents-connect-panel.spec.tsx`: "copied" only after resolve, cancel leaves step 1, a second Copy calls `copy-setup` on the same token, "Connected" on the first session, no token in the DOM.
- `aggregation-history.spec.tsx`: Agent `aggregate` calls merged with the user's pipeline runs, Load without run and marked as from an Agent, Copy only on refused, cut and write-stage rows.
- `history-agent-rows.spec.tsx`: merged rows, the chip, the filter, Load without run, Copy only on refused rows, the Session link.
- `agents-tab.spec.tsx`: one tab only, always last, never sent to `tabs:*`, counted last by ⌘1–⌘9; ⌘W closes it and leaves the mode; focused at quit, the last focused stored tab is restored; All activity's filters and open call, a session's Outcome and an Agent page's Sort by and scroll come back after another tab was in front, and a cleared filter stays cleared (§5.0).

**E2E**

- Turn on, share, connect through the panel with a stubbed confirm, start the built bridge with the copied setup's token, and see the session appear in the sidebar, its calls in Activity, and the checklist complete.
- With a shared Connection closed, an Agent's call raises a toast in Databases mode (and in Agents mode off Home, which the component tests cover); Open connects it; the request leaves Needs you.

## 18. Definition of done

All eight gates in `CLAUDE.md` § Definition of done apply. Run the `spec-compliance-reviewer` agent against this spec, X27 §16 and X28 in the PR that ships them, and update each status line there.

## 19. Amendment — failed calls, sessions at scale, activity and navigation

> **Implemented.** Agreed on 2026-12-10 with [X27 §17](./X27-agent-access.md), which adds the main-process side. It amends §3, §4, §5.1–§5.3 and §8, each of which points here, and is recorded in §15. Everything stays inside the approved layout: nothing moves, and nothing here lets an Agent act without a click.

### 19.1 Why

A real profile had 61 sessions, 59 of them with no call. The Agent page blanked and lost its pages each time a session started, the sidebar re-read every expanded Agent on any change, and sessions in one folder could not be told apart. All activity could not say which Agent made a call or filter by tool or time, and a timeout read as "refused". Three sessions asking for one Connection were three things to do.

### 19.2 Refused and failed

- Every outcome but `ok` and `INPUT_REQUIRED` is **refused** or **failed** (X27 §17.5). A row's result reads `refused · {words}` with the warning tint, or `failed · {words}` with the error tint. The words cover every code: for example `UNREACHABLE` "server unreachable" and `INTERNAL` "internal error".
- The session page's **Refused only** becomes a segmented outcome filter, **All · OK · Refused · Failed**, as All activity's.
- Session pills read "{n} calls · {r} refused · {f} failed", the refused part in the warning style and the failed part in the error style when non-zero.
- Home's **Last Agent call** reads "refused · {relative}" or "failed · {relative}".
- The detail panel shows **What the Agent was told**: the error text from the log, as text (it can hold field names the Agent typed), with the server code and code name when there are any, or "No detail recorded" for a row written before X27 §17.3.

### 19.3 Agent page

- **Toolbar**: a sort (Started, Last call, Calls), a folder filter (a text field, applied 250 ms after typing stops), **Hide empty sessions** (on by default), **Only with problems**, and a menu with **Clear ended sessions…**. Each change re-reads from the first page.
- The header counts: "{n} sessions", and "{e} empty hidden" while empty ones are hidden, from the token's `sessionCount` and `emptySessionCount`.
- Each row: the folder's last segment (or the client when there is none), the client and version, the start time, live or how long it ran, the call count with refused and failed counts, and the short id.
- A session starting or ending updates the rows it touches, merged by id; the loaded pages stay, and so does the scroll position.
- A read that fails says "Could not load this Agent's sessions." with **Retry**, never "This Agent has not connected yet."
- **Clear ended sessions…** offers Empty sessions only, Ended more than 30 days ago, and All ended sessions. The choice goes to `agentAccess:clear-sessions` for this Agent; main asks with the counts (X27 §17.7). After it, the page re-reads.

### 19.4 Sidebar

- A live session's second line adds the call count: "shop-api · 34 min · 12 calls".
- An ended session's first line is the folder's last segment, or the client when there is none, and its second line "ended · today 09:12–09:40 · 12 calls".
- A session with a refusal or a failure carries a small marker in the matching tint, labelled for screen readers ("has refused calls", "has failed calls").
- Each session's tooltip gives the client, the full folder and the short id.
- Ended sessions with no call are not listed. **Show all** reads "Show all ({n})", with the Agent's `sessionCount`.
- When sessions open or close, only the Agents whose live sessions changed are re-read, at most once per 500 ms.

### 19.5 Session page

- The tab label and the last crumb read "{folder or client} · {start}", the start as "today 09:12" or a date in the chosen time zone ([X01 §9](./X01-theme-window-state.md)), so sessions in one folder differ.
- The page reads its session with `agentAccess:get-session`, and the Reached pills from `agentAccess:session-reached`; it no longer pages through every session or every call.
- Each **Reached** pill opens All activity filtered to this session and that Connection.
- **Previous session** and **Next session** buttons move through the same Agent's sessions by start time, skipping ended ones with no call. Each is disabled at the end of the list. Both are read again when another session starts, so **Next session** enables on the newest session's page when a newer one starts.
- A read that fails says "Could not load this session." with **Retry**. "Not in the Agent Read Log any more" is kept for a session that is truly gone.

### 19.6 All activity

- **Columns**: Time, **Agent** (the Agent's name and the client, opening the session; only on tables that span sessions), Tool, **Target** (the Connection, then `db.collection`; the Connection is always shown), Result.
- **Filters**: Agent, Connection, Tool, Outcome (All · OK · Refused · Failed), **Time** (Any time, Last hour, Last 24 hours, Last 7 days, Last 30 days), and a **Session** chip when the page was opened for one session, removable like the namespace chip. The Connection and Tool options come from `agentAccess:list-call-facets`, so a Connection deleted since still filters by its last name. The Agent options come from the same read (every Agent with a call in the log, merged with the Agents that exist now); one whose token was revoked reads "{name} (revoked)", so its calls can still be isolated.
- The detail panel gains **View session** when the row has one.
- **Result** says what came back in the tool's own unit and, for a cut result, why: `50 documents · 38 ms`, `1 count · 38 ms`, `50 documents · cut at the limit (50)`, `12 documents · cut at the size limit`, `200 documents · cut at the limit (200) and the size limit` when both hit, and just `7 documents · cut` for a row written before the reason was stored (X27 §11.1). The unit by tool: `find` and `aggregate` documents, `distinct` values, `collection_schema`, `describe_collection` and `suggest_references` "documents sampled" (the count is what was read to build the answer, not what the answer holds), a `count` always "1 count" (the number it holds is the answer, not rows read), `list_connections` Connections, `list_databases` databases, `list_collections` and `describe_database` collections, `search_catalog` matches, `list_indexes` indexes, `list_references` rules, `propose_reference_rule` Proposals, and "items" for any tool not named. A limit cut quotes its number only where the count is the row cap; for a sampling tool and for `list_connections` it reads just "cut at the limit". A size cut never quotes a number, since the stored size includes the wrapper and the cap can be raised by `maxKiB`, which a row does not store.
- The table fills the page and is virtualized with `react-window`. It is a `role="grid"` with a header row screen readers read and `aria-rowcount`. Arrow keys move between rows, Enter or Space opens a row's detail, and older rows load as the end comes into view. When an older read fails, the rows already shown stay, and "Could not load older calls." appears beside a **Retry** button that reads the same page again; a failure is never taken for the end of the log.
- The time cell's tooltip is the date and time in the chosen time zone, never the stored UTC text.

### 19.7 Needs you

- Connection requests for the same Connection are one item: "{n} sessions asked for **{Connection}**", with each session listed under it (Agent · client · folder · time · `{tool} on {db.collection}`). A single request reads as in §8.
- **Open {Connection}** appears once. **Not now for all** dismisses every request in the group (`agentAccess:dismiss-request` per pair); each listed session keeps its own **Not now**.
- The badge counts items as listed: one per Connection with requests, plus each `pending` Proposal.
- Toasts are unchanged: one per new request (§10.1).

### 19.8 Navigation and time

- The breadcrumb is drawn at the top of the Agents page, inside the tab, and not in the title bar.
- Every crumb but the last is a link to its page, keyboard-reachable.
- Home's **Last Agent call** cell opens All activity filtered to that Connection.
- A relative time older than five weeks shows the date in the chosen time zone, never the stored UTC one.

### 19.9 Acceptance criteria

- No row, filter, count or label calls a runtime failure "refused". The outcome filters offer All, OK, Refused and Failed, and every outcome code has words.
- The detail shows the text the Agent received for any error row written after X27 §17.3, as text.
- The Agent page sorts, filters by folder, hides empty sessions by default, counts its sessions, keeps its loaded pages when sessions start or end, shows a failed read as failed, and clears ended sessions only through main's dialog.
- Sidebar rows show folder, calls and a problem marker; empty ended sessions are hidden; Show all carries a count; a session event re-reads only the affected Agent, at most twice a second.
- The session page loads with one `get-session` and one `session-reached` call, labels itself with its start time, steps to the previous and next session, and its Reached pills open filtered activity.
- All activity names the Agent and Connection of every row, filters by tool, session and time, offers deleted Connections from the log, opens a row's session, stays smooth over thousands of rows, and is a keyboard-usable grid.
- Needs you shows one item per Connection with Not now for all.
- The app icon's badge carries the in-app count and clears at zero; with the preference on and the window not focused, each new item shows one notification and none for what was open at launch; the preference is off until the user turns it on.
- Setup says why the bridge is not installed, from a fixed list, and Retry copies it again.
- A result says its tool's unit and, when cut, which limit cut it; a legacy cut row says only "cut".
- Crumbs and the Last Agent call cell navigate; no time is shown or tooltipped in UTC unless that is the chosen zone.

### 19.10 Test cases

**Unit**

- `agent-activity-row.spec.ts` (extend): refused and failed words and tints for every code; `outcome` filter matching. The rows' time text in the chosen zone is in `time-zone-surfaces.spec.tsx`.
- `agents-sidebar-model.spec.ts` (extend): live and ended lines with call counts, markers, hidden empties, the Show all count.
- `agents-page.spec.ts` (extend): the session label with its start time; crumbs carrying their pages.
- `needs-you.spec.ts` (extend): grouping by Connection, the badge counting groups.
- `needs-you-notices.spec.ts` (new): the count and entries main notifies by, and `notificationsFor`: only new, only unfocused, only with the preference on, names cut at 60 code points with bidi and zero-width characters dropped, an emoji never split, markup escaped.
- `needs-you-focus.spec.ts` (new): a click with no window opens one and focuses it once its page has loaded; a click while loading is held.
- `agent-bridge-reason.spec.ts` (new): each reason of the fixed list.
- `agents-home-model.spec.ts` (extend): Last Agent call with refused and failed.
- An `agentsTime` test: past five weeks, the date in the chosen zone.

**Component** (mocked `window.atelier`)

- `agents-agent-page.spec.tsx` (extend): sort, folder filter, Hide empty sessions on by default, the header count, a session start that keeps the second page loaded, the failed state and Retry, Clear ended sessions calling the channel with each scope.
- `agents-sidebar.spec.tsx` (extend): row text, markers, Show all count, a session event re-reading only its Agent.
- `agents-session-page.spec.tsx` (extend): one `getSession` and one `sessionReached` call, previous and next, Reached pills navigating, the outcome filter, the failed state.
- `agents-all-activity.spec.tsx` (new): columns, every filter, facet options including a deleted Connection, View session, grid roles and keyboard, 2,000 rows rendering only a window of them.
- `needs-you-list.spec.tsx` (extend): a group of three, Open once, Not now for all dismissing three pairs.
- `agents-notify-outside.spec.tsx` (new): the preference's switch (off by default, saved both ways, put back on a refusal) and the click that brings Home forward.
- `agents-setup-capabilities.spec.tsx` (extend): the bridge line with its reason and Retry.

**Integration**

- `needs-you-notifier.spec.ts` (new): the badge count over real requests and Proposals, the notification's rules, a look that triggers another.
- `migration-027-agent-read-log-cut-reason.spec.ts` (new): over a populated database, the column and its CHECK, legacy rows reading as cut with no reason.
- `agent-read-log.spec.ts`, `agent-access-handlers.spec.ts` (extend): the reason stored and read back; `bridgeError` and `install-bridge`.

**E2E**

- `x30-agents-mode.e2e.ts` (extend): forty sessions of one Agent, most empty; the Agent page hides the empties and counts them; a new session keeps the loaded rows; Clear ended sessions with a stubbed main dialog.

## 20. Amendment — an Agent shows a query

> **Status: Draft.** Added 2026-12-18 for the "show a query" ticket. Built to this text without a Claude Design pass, by the maintainer's waiver for that run: the sentence, the actions, the toast and the badge below are defaults open to review. The maintainer accepts the section; until then it stays Draft. The tool the Agent calls is [X28 §4.4](./X28-agent-proposals.md).

### 20.1 Why

An Agent that wants the user to look at a query could only paste it in its chat. The app can already open an Agent's call as a pre-filled, unrun tab (Open as query, §5.2). `show_query` lets the Agent ask for that directly: it files a **Query request**, and the user decides in the app whether to look.

### 20.2 What the user sees

- **Needs you** (§8) lists each open Query request: "**{Agent}** wants to show you a find on **{db}.{collection}**", or "… an aggregation on …" for a pipeline. The meta line is client · folder · time, as for a Proposal. When the Agent gave a reason, it shows under the sentence, labelled "In {Agent}'s words", as a quoted, italic block of plain text, as a Proposal's reason does (X28 §5): never Markdown or HTML, nothing in it a link. Every name in the item came from the Agent: text only.
- Its icon is the code glyph on the accent tile, the Proposal's colours: like a Proposal, it is a suggestion, not a refusal.
- **Open** opens the query in a tab filled as Open as query fills one (§5.2): a find in its collection's tab through the saved-query load, marked Agent-seeded, never run; a pipeline in its collection's tab on the Aggregation view, which never runs by itself. The request leaves Needs you only once the tab is filled: a tab that could not be opened says so in a notification and leaves the request waiting. A closed Connection is no obstacle to the request; the tab opens as Open as query opens one on it.
- **Decline** removes the request at once, with no app confirm: it costs the Agent nothing but this query. The same query from that Agent is then refused `QUERY_DECLINED`, in every session, until the app restarts ([X28](./X28-agent-proposals.md) §4.4).
- There is no Not now in the list: an open request already waits there. A session page lists its own session's Query requests (§5.2).
- Activity and History show a `show_query` row as "filed a query request · {ms} ms": it read nothing, so it counts no documents.
- If the request has gone by the time the user clicks (its session ended, its Connection was unshared), the click says "This query is no longer waiting." in a notification and does nothing else.

### 20.3 Toasts

- One toast per new Query request, by §10.1's rules: newest on top, not while the Needs you list is on screen, stays until acted on or dismissed. Its sentence is §20.2's, with the reason quoted under it, and its reason is cut to three lines with an ellipsis (Needs you shows all of it), and its actions are **Open**, **Not now** (hides the toast; the request stays in Needs you and in the badge) and **Decline**. The ✕ reads "Dismiss query from {Agent}".
- From the fourth open Query request toast they fold, by the rule of §10.1, into "{n} queries from {Agent}" when one Agent sent them all, else "{n} Agent queries", with **Open**, which shows Needs you and hides those toasts. The ✕ reads "Dismiss {title}".

### 20.4 The badge and outside the window

- The switch's badge and the app icon's badge (§8.1) each count every open Query request, so the two numbers stay the same.
- With §8.1's preference on and the window in the background, a new Query request notifies: "{Agent} wants to show you a query on {db}.{collection}", each name made safe as §8.1 says.

### 20.5 Lifetime

A Query request lives in main's memory only: at most 5 open at once per session, 10 per Agent, and 20 new ones per Agent in an hour ([X28](./X28-agent-proposals.md) §4.4). It goes when the user opens or declines it, when its session ends, and when its Connection is unshared, edited to point elsewhere or deleted. A restart forgets it.

### 20.6 IPC

Through the 5-file contract, on the existing `registerAgentAccessChannels`:

- `AgentAccessState.queryRequests`: `AgentQueryRequest[]`, oldest first, each `{ id, sessionId, tokenName, clientName, folder, connectionId, connectionName, database, collection, kind, reason, createdAt }`. The query itself is not in the state, which is pushed on every change.
- `agentAccess:open-query-request` `{ id, keep? }` → `{ kind, connectionId, database, collection, request }`, `request` being the query parts as the Agent sent them, as JSON text. With `keep: true` the request is read and stays in the state; the renderer reads it that way, fills the tab, and only then takes it with a second call without `keep`, so a failed tab open loses nothing. Without `keep` the request leaves the state. An id that is not open is `NOT_FOUND`.
- `agentAccess:decline-query-request` `{ id }` → `{ ok: true }`, whether or not the request was still open.

No channel takes a secret.

### 20.7 Acceptance criteria

- `show_query` reads no documents and runs nothing: it never takes a gate slot or opens a client, on an open or a closed Connection.
- Each refusal of X28 §4.4 returns its code; a closed shared Connection is not refused and makes no Connection request.
- The same query (X28 §4.4) in one session returns the same request id; a request past a limit is refused `QUERY_LIMIT`; a declined query is refused `QUERY_DECLINED` in every session of that Agent until the app restarts; a query opened in the last 10 minutes files nothing.
- The call writes one Agent Read Log row with `doc_count` 0, and the request appears in `AgentAccessState.queryRequests`.
- Open fills the tab and does not run it; Decline removes the request; Not now on a toast hides only the toast.
- The in-app badge and the app icon's badge count the same requests.

### 20.8 Test cases

- `agent-query-requests.spec.ts` (unit): the normalized key, dedupe, each limit after the dedupe, decline blocking a refile for its Agent past a session's end, the memory of an opened query, session end and Connection end clearing.
- `agent-show-query.spec.ts` (integration): no gate acquisition, the row, the state, decline then refile returning `QUERY_DECLINED`, the limit, each refusal, open and decline through the handlers.
- `needs-you.spec.ts`, `agent-toasts.spec.ts` (unit, extend): the item, the count, the session filter, the toast and its fold.
- `needs-you-list.spec.tsx`, `agent-toasts.spec.tsx`, `agents-open-as-query.spec.tsx` (component): the sentence and the quoted reason, Open filling an unrun tab, Decline, Not now hiding the toast only.

