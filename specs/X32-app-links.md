# X32 — App links: `latelier://` takes the user to a place in L'Atelier

> **Status: Accepted.** The links and the card (§7.1) are built. The checklist for packaged builds has not been run.

## Purpose

An Agent can describe what it found, but it cannot send the user to it. The places already exist: a Connection in the navigator, a collection's tab, a Proposal in Needs you, a session page, a call in All activity. X32 registers the `latelier://` URL scheme with the operating system and defines five link targets. An Agent puts a link in a tool result, the user clicks it in the Agent's host, and L'Atelier comes forward on that place.

A link is a way to get somewhere, never a way to do something. Anyone can write one, so the app treats every link as untrusted input from outside.

## Threat model

Any program, web page or message can hand the OS a `latelier://` URL, and the OS passes it to the app without asking the user. So a link is written by an attacker until proven otherwise.

- **A link only navigates.** It never opens (connects) a Connection, never runs a query, never changes a setting, never accepts or declines anything. Every action at the landing spot still needs the user's own click.
- **Ids only.** A link names a Connection, Proposal, session or call by the app's own UUID. A collection link also names a database and a collection, because that is how a collection is identified. No filter, value, query text or option is ever read from a link, and there is no query string.
- **A bad link does nothing but say so.** An unknown target, a malformed link or an id that matches nothing shows one notification and changes nothing else. Parsing never throws.
- **No reflection of link text.** The notification for a bad link is fixed text. A collection's names appear only in the notice for a closed Connection, after they passed the name checks in §3.

## Scope

### In

- The scheme, its five targets and the parser (§2, §3).
- OS registration, cold start and running-app delivery on macOS, Windows and Linux (§4).
- Packaging (§5).
- Where each target lands in the renderer (§6).
- Links in tool results (§7).
- URL-mode elicitation for the open-Connection question ([X29](./X29-agent-access-mcp-2026.md) §4) (§8).

### Out

- **A "sent here by an Agent" mark** on the landing spot. Navigation alone needs no new visual language.
- **Links to anything else** (a saved query, a server tab, a Note). Add a target when a tool has a reason to point at one.
- **Links that act**, such as "open this Connection" or "run this query". They would let any web page drive the app.
- **`https://` links.** There is no web counterpart to the app.

## Dependencies

- [X27](./X27-agent-access.md) §8 and §16.6: the tool results and the `NOT_OPEN` text that carry links.
- [X28](./X28-agent-proposals.md) §4: `propose_reference_rule` and `show_query`.
- [X29](./X29-agent-access-mcp-2026.md) §4: the open-Connection question.
- [X30](./X30-agents-mode.md) §4 and §5: the Agents tab and its pages, where three targets land.
- Electron `app.setAsDefaultProtocolClient`, `app.on('open-url')` and `app.on('second-instance')`. electron-builder's top-level `protocols`.

## 1. Terms

- **App link**: a URL with the scheme `latelier`.
- **Target**: what an app link points at: `connection`, `collection`, `proposal`, `session` or `call`.
- **Landing**: what the renderer shows for a target.

## 2. Targets

| Target | Link | Lands (§6) |
| --- | --- | --- |
| Connection | `latelier://connection/<connectionId>` | Databases mode, the Connection revealed in the navigator |
| Collection | `latelier://collection/<connectionId>/<database>/<collection>` | the collection's tab, or the Connection revealed with a notice if it is closed |
| Proposal | `latelier://proposal/<proposalId>` | Agents Home with the Proposal open for review |
| Session | `latelier://session/<sessionId>` | the session page |
| Call | `latelier://call/<callId>` | All activity with that call's detail open |

Every id is the app's own lowercase UUID (`crypto.randomUUID()`). `<database>` and `<collection>` are percent-encoded with `encodeURIComponent`, so a `/` inside a name stays inside its segment.

## 3. Parsing

`electron/links/appLink.ts` holds two pure functions, `parseAppLink(raw)` and `buildAppLink(link)`. `parseAppLink` answers an `AppLink` (`shared/types.ts`) or `{ kind: 'invalid' }`, and never throws. In order:

1. Not a string, or longer than 2,048 characters: invalid.
2. Any character outside printable ASCII (`!` to `~`): invalid. A link that came through a shell, a browser or the OS is already percent-encoded. A raw space, tab, line break or non-ASCII character means the link was altered or forged.
3. A `?` or a `#` anywhere: invalid. There is no query string and no fragment.
4. The scheme, compared without case, must be `latelier://`. `latelier:connection/…`, with no `//`, is invalid.
5. The rest is split on `/`. The first segment is the target, compared without case. The number of segments must be exactly the target's: two for `connection`, `proposal`, `session` and `call`, four for `collection`. A trailing `/` makes an empty segment and is invalid.
6. An id must match `^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, lowercase only.
7. A name is `decodeURIComponent`d inside a `try`; a decoding error is invalid. The decoded name has 1 to 256 characters and no control, format, private-use, unassigned or surrogate code point, and no line or paragraph separator (the `hasUnsafeChars` rule from `electron/agent/safeText.ts`, which also refuses NUL). A name made only of dots (`.`, `..`) or only of whitespace (a space, a no-break space) is invalid too: it names nothing a person could read back.

`new URL()` is not used. For a non-special scheme it removes `.` and `..` path segments, decoded or not, and silently drops tabs and line breaks inside the string, so the place it reads can differ from the one the link spells. A split on `/` reads exactly what the link says. No regular expression has a nested quantifier.

`buildAppLink` is the inverse. It answers the link text, or `null` when an id or a name fails the rules above, or when the finished link would be longer than the 2,048-character cap (a name of CJK letters encodes to nine characters each, so two long ones pass the name rule and still do not fit), so a link the app writes always parses back to the same target. A caller that gets `null` writes no link.

`linkFromArgv(argv)` finds, among the arguments that start with `latelier:` (compared without case), the first one that parses as a valid link, and falls back to the first such argument when none does, so a bad link still reports as bad. Windows and Linux pass the link as a command-line argument.

## 4. Delivery in main

- **Registration.** `registerAppLinkScheme(app, isTestInstance)` calls `app.setAsDefaultProtocolClient('latelier')` only when `app.isPackaged` is true and the app is not an e2e test instance; otherwise it never asks the OS. A dev build or a test run never takes the scheme over from the installed app. On macOS the packaged app's `Info.plist` declares the scheme (§5), so registration there is a formality; on Windows it is what writes the protocol key.
- **macOS.** `app.on('open-url')` is registered at the top of `electron/main.ts`, before `ready`, so the link that launches the app is not missed. It calls `event.preventDefault()`.
- **Windows and Linux.** A cold start reads `linkFromArgv(process.argv)` once the app is ready. A running app gets the second launch's arguments in `second-instance`, which already brings the window forward, and reads `linkFromArgv` from them too. The second instance itself exits before the boot body, as before.
- **The inbox.** `electron/links/appLinkInbox.ts` holds one pending link, parsed, the last one received. On a link it brings the window forward (restoring a minimised one, and showing it, except in an e2e test instance, whose windows stay hidden). With no window, which macOS allows while the app keeps running, it opens one. Before the app is ready it only holds the link. It then pushes `app:open-link-event`, a ping that carries nothing.
- **The pull.** The renderer answers the ping, and also asks once when the Workspace mounts, with `app:takePendingLink`. The channel answers the held link and clears it, so each link lands once. A cold start, a reload or a window opened for the link all read the link the same way, whether or not anything listened to the ping.
- **Logging.** Main logs the target kind of each link it receives, never the link text.

## 5. Packaging

`electron-builder.yml` has a top-level `protocols: [{ name: "L'Atelier link", schemes: ["latelier"] }]`. electron-builder 26 writes it into the macOS `Info.plist` (`CFBundleURLTypes`) and into the Linux `.desktop` file as `MimeType=x-scheme-handler/latelier`. Its NSIS installer writes no protocol key (its schema calls `protocols` macOS-only), so on Windows the key under `HKEY_CURRENT_USER` is written by `setAsDefaultProtocolClient` (§4) the first time the installed app runs. Until then a link does not reach it.

The Linux build is an AppImage, which registers its `.desktop` file only once it is integrated into the desktop (by AppImageLauncher, or by hand). A plain AppImage that was never integrated does not receive links. That is the AppImage format's limit, not the app's.

## 6. Landing

The renderer's `AppLinkRoute` (mounted in `RootLayout`) brings the Workspace to the front when a ping arrives on another screen. The Workspace takes the link once its Connections and tabs have loaded, and `landAppLink` (`src/features/appLinks/landAppLink.ts`) lands it:

- **Connection:** Databases mode, the sidebar opened if it was collapsed, and the Connection expanded and revealed in the navigator. It is not connected: a closed Connection stays closed. A Saved Connection (closed, with no tab) has no root in the navigator unless it is pinned ([X16](./X16-multi-connection.md) §4.2), so, pinned or not, it first gets its server overview tab ([C05](./C05-connection-manager-shell.md) §11.3), which shows it as not connected with its own Connect, and then its root is revealed.
- **Collection:**
  - A namespace an Agent may not read ([X27](./X27-agent-access.md) §7.4: the `admin`, `local` and `config` databases, compared without case, and any `system.*` collection) is refused whether or not the Connection is open: the bad-link notification, nothing else. The renderer holds its own copy of those two rules, and a unit test keeps it equal to main's guard.
  - On an open Connection: Databases mode and the collection's tab, reused when it has one. The tab opens **unrun**, held back from the automatic first find that a plain opened tab gets, as Open as query holds back a seeded tab ([X30](./X30-agents-mode.md) §5.2): the link carries no query, and the user's own Run is what reads the collection. The hold is stored with the tab (`heldUnrun`), so it lasts across tab switches, a later connect and a relaunch, the tab restored in front (W01 §14.10) included. No tab runs by itself while the open is on its way, and an Undo or an Import in the collection does not refresh a held tab. The user's first Run of the tab's query clears the hold, and the tab restores as any other from then on; a pipeline run on its Aggregation view leaves it. A tab whose query has already run since launch, or is running, when the link lands is not held. Unlike an Agent-seeded query the tab carries no Agent mark, since a link need not come from an Agent. The landing runs no query; as for any tab, the header still reads the collection's stats, and an open filter drawer counts a filter the user had left in a reused tab.
  - On a Connection that is not open: the Connection revealed, as for a Connection link, and the notice "Open the Connection to see {database}.{collection}." Nothing connects.
- **Proposal:** Agents mode, Home, with the Proposal open for review in Needs you (X30 §8). A Proposal that is not open, because it was decided or never existed, gets the bad-link notification.
- **Session:** Agents mode and the session's page. A session the Agent Read Log does not have gets the bad-link notification.
- **Call:** Agents mode and All activity with no filters, so no saved filter can hide the call, with that call's detail open and its row highlighted. A second link, or a different one, that arrives while All activity is already showing does the same again: the table drops the call it had open and opens the new one. The same call linked twice counts as two links: after the user closed its detail or scrolled away, the second link opens it and brings it into view again (each landing is stamped with a fresh number the table reacts to). The filters the user had are not forgotten by this: a later bare visit to All activity brings them back. A call that is not among the rows loaded so far shows an inline note under the table, above its Load older: "This call is not in the loaded rows.", or "This call is not in the Agent Read Log." once every older row has loaded.
- **A Connection id that matches no saved Connection, an invalid link, or any other miss:** the error notification "This L'Atelier link does not point to anything here." Nothing else changes.

Each check reads only app state: the Connection list, the open Proposals, the stored sessions. None reaches a database.

## 7. Links in tool results

Only links that hold ids alone go into a tool result, and they go outside the untrusted-data envelope ([X27](./X27-agent-access.md) §9.3), because every character in them is the app's own. A collection link carries names an Agent sent, so no tool result holds one.

- `propose_reference_rule`: after the JSON line, `Open in L'Atelier: latelier://proposal/<proposalId>`.
- `NOT_OPEN`, when it says the user was asked to open the Connection: `The user can open it from latelier://connection/<connectionId>.` The runner adds it per call, because the default message is fixed text. The declined and still-opening messages do not carry it.
- `show_query`: after the filed note, `Open the session in L'Atelier: latelier://session/<sessionId>`, where the session page lists the request.

The server instructions ([X27](./X27-agent-access.md) §9) tell the Agent to show a link to the user with a label that says where it goes and never to open it itself: an Agent that opens it moves the user's window without a click. The wording is guidance only; the app cannot tell who opened a link, so the threat model above does not rely on it.

### 7.1 The card

Some hosts draw an MCP App card (`io.modelcontextprotocol/ui`) beside a tool's text result. To a client that declares it, with the `text/html;profile=mcp-app` type, `tools/list` gives `propose_reference_rule` and `show_query` a `_meta.ui.resourceUri` of `ui://latelier/open-card.html`. Any other client gets the list as it was. The text result is the same for everyone and stands alone: the card adds to [X27](./X27-agent-access.md) §8's text-only rule and replaces nothing, so there is still no `structuredContent`.

- **What it shows.** What the call named (`orders.customerId → customers._id`, or `Query on shop.orders`), one line on where it stands, and an **Open in L'Atelier** button. A refused call shows no button.
- **What it does.** One thing, on the user's click: it shows the place the link in the text result points at. Where the host lets a card call its own server (`hostCapabilities.serverTools`), it calls `open_in_latelier` with the link, and the app comes forward. Where the host does not, or the call fails (the app is closed), it asks the host to open the link, and the host may ask the user first. When the host will not open a `latelier://` link either, the card shows the link to copy; when the user says no to either question (the host's error says denied or cancelled), it stops and shows nothing. The call comes first because the Claude desktop app opens a custom scheme only for a remote connector, never for a local server such as this one, and its declared `openLinks` does not say so.
- **`open_in_latelier`.** A tool for the card alone: `tools/list` gives it `_meta.ui.visibility: ["app"]`, so the host keeps it from the model, and a client that draws no cards neither sees it nor can call it (`INVALID_INPUT`, as for any unknown name). It takes one Proposal or session link, refuses any other, and does what following that link does (§4), so it holds no power the link did not already have: it reads nothing and changes nothing. The app cannot tell the card's call from the model's, which is why it stays that narrow. Each call writes its Agent Read Log row before the window moves; Activity shows it as "shown in L'Atelier".
- **What it cannot do.** It calls no other tool, loads nothing (the host's default policy allows no network), and sets every name as text, because the names are the Agent's arguments. It takes the link only from the result, outside the untrusted-data envelope, where names and data are, and only when it is a Proposal or session link with a UUID. When more than one is left it takes the last, which the app writes after any name that comes with no envelope.
- **Serving it.** The server declares `resources`. `resources/list` is always empty, as MCP Apps allows for a resource that is only a card, and `resources/read` answers that one address. It is a static page of the app's own, so it passes no gate and writes no Agent Read Log row. The Agent Bridge declares the same while the app is away, or a client started first would never read the card.

## 8. URL-mode elicitation

When a modern-era request declares `elicitation.url`, the open-Connection question ([X29](./X29-agent-access-mcp-2026.md) §4.2) is a URL-mode elicitation instead of a form: `mode: "url"`, the same message, and `url: latelier://connection/<connectionId>`. SDK 2.4.0 builds it with `inputRequired.elicitUrl({ message, url })`, and its outbound check requires exactly `elicitation: { url: {} }` for it. A request that declares both modes gets the URL. One that declares only form gets the form, as before. The message words it for following the link: `The Connection "<name>" is closed. Follow the link to see it in L'Atelier, open it there, then accept to continue.` Accepting a URL-mode question means the user agreed to follow the link; the retry then reads the Connection's real state, as X29 §4.3 says. The link itself still only shows the Connection, so the user opens it with their own click.

## 9. Alternatives considered

- **Carrying the link in the push.** The renderer would miss a link pushed before it listened (a cold start, a reload, the Workspace not mounted). One held link and a take-and-clear pull deliver every link once, wherever the renderer was.
- **Opening the Connection from a link.** Faster for the user, and a remote-control button for any web page. Refused.
- **A query string for options** (a filter, a page). It would carry values and query text, which the threat model forbids.

## Acceptance criteria

- Each of the five targets lands where §6 says, from a running app and from a cold start.
- A collection link opens its tab without running a query, and the tab stays unrun, after a relaunch too, until the user first runs it. A link to an `admin`, `local` or `config` database or a `system.*` collection shows the bad-link notification.
- A call link that lands while All activity is showing opens that call, even after an earlier call link, a filter change, or the user closing that call's detail.
- A link to a closed Connection reveals it without connecting it. A collection link on a closed Connection reveals the Connection, shows the notice and does not connect.
- An invalid link, an unknown target and an unknown id each show "This L'Atelier link does not point to anything here." and change nothing else.
- No link connects a Connection, runs an Agent's query, or changes a setting.
- `parseAppLink` never throws, on any input; `buildAppLink` output parses back to the same target.
- `electron/links/appLink.ts` is in Stryker's `mutate` list at 90% or more.
- A dev build and an e2e run never register the scheme.
- `propose_reference_rule`, the `NOT_OPEN` "asked the user" text and `show_query` carry their links; no tool result carries a collection link.
- A client that declares MCP App cards gets the card on those two tools, in both protocol eras; one that does not gets the same `tools/list` as before, and both get the same text result.
- On a click the card brings the app forward on its Proposal or session through `open_in_latelier`, and falls back to opening the link when that call is not possible. The tool follows no other link, and a client that draws no cards can neither list nor call it.
- The card opens its link only on a click, draws the Agent's names as text, and offers the link to copy when the host will not open it.
- A modern request that declares `elicitation.url` gets a URL-mode open-Connection question pointing at the Connection's link.
- Human checklist, on a packaged build of each OS, each with the app closed (cold start) and with it running:
  - macOS: `open 'latelier://…'` from Terminal.
  - Windows: `start latelier://…` from `cmd`, after the installed app has run once.
  - Linux: `xdg-open 'latelier://…'`, from an AppImage integrated into the desktop.
  - Each of: a Connection link (closed and open Connection), a collection link (closed and open Connection), a Proposal link, a session link, a call link (recent, and one older than the first page), and a garbage link such as `latelier://nothing/here`.
  - Each time: the window comes forward, the right place shows, and no Connection was opened by the link.

## Test cases

- `tests/unit/app-link.spec.ts`: every target parses; each rule in §3 rejects, dot-only and whitespace-only names included; scheme and target case; `buildAppLink` refuses bad ids and names and a link past the cap; `linkFromArgv` prefers a link that parses; `registerAppLinkScheme` never asks the OS from a dev build or a test instance.
- `tests/unit/app-link-namespace-parity.spec.ts`: the renderer's namespace rule equals main's guard.
- `tests/unit/app-link.property.spec.ts`: any string, any `unknown`, never throws; `parseAppLink(buildAppLink(x))` equals `x` for generated targets with arbitrary names, up to 256 UTF-16 units and CJK included (a link too long to write is `null`, never one the parser refuses).
- `tests/unit/app-link-inbox.spec.ts`: hold before ready, focus and ping with a window, no `show` for a test instance, open a window with none, take clears, the last link wins.
- `tests/integration/app-link-channels.spec.ts`: `app:takePendingLink` through the router answers the held link once, then `null`; refuses a payload with a value.
- `tests/component/workspace-app-link.spec.tsx`: one case per target, a closed Connection for both Connection and collection links with a `mongo.connect` spy that is never called, an unknown id and an invalid link, a collection link whose tab is not run and one to a refused namespace, the hold across tab switches and relaunches until the first Run, a tab that has run or is running left unheld, and a call link while All activity is showing (a second call, after a filter, and with the remembered filters kept).
- `tests/unit/agent-open-connection-pause.spec.ts`, `tests/integration/agent-mcp-2026.spec.ts`: URL mode chosen when declared, form when only form is declared, each with its own wording.
- `tests/unit/agent-card.spec.ts`, `tests/component/agent-card.spec.ts`, `tests/integration/agent-mcp-2026.spec.ts`: which clients get the card and its tool, the links the tool follows, and the card's own script against a fake host (the direct call, each fallback, the user's No, hostile names). `tests/e2e/x30-needs-you.e2e.ts` calls the tool through the bridge and finds the Proposal open in the app.
- `tests/e2e/x32-app-links.e2e.ts`: a link on the launch command line (a cold start), a link through `second-instance` and a link through `open-url` each reach the running app; a Connection link reveals a closed Connection without connecting it, and a garbage link shows the nowhere message; a collection link's tab is still unrun after a quit and relaunch, and restores as normal once the user has run it. The session, Proposal and call landings are covered by the Workspace component tests. OS registration is the human checklist's.
