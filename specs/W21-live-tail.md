# W21 — Live tail

> **Status: Implemented.**

## Purpose

Watch one Collection change as it happens: a feed of its inserts, updates, replaces and deletes, without writing a script or refreshing a query. It reads a MongoDB change stream and writes nothing.

## Scope

- **In**: a **Live** view on a collection tab; start, pause, resume and stop; a filter; showing or hiding each kind of change; what each change set and removed; how many changes the feed keeps; what the view says when a server cannot send changes.
- **Out**: watching a whole database or server; changes from before Start; the document as it was before a change (it needs a server-side collection option); saving or exporting a feed; notifications while the app is in the background; transactions (#1181).

## Dependencies

- [W01](./W01-workspace-shell.md): the collection tab's views (§14.5) and shortcuts (§14.11).
- [F04](./F04-ipc-bridge.md): the envelope and push events. [F05](./F05-mongo-client-pool.md): clients and the `status` event.
- [X18](./X18-deepening-seams.md) §3: Shell Syntax in the filter. [X01](./X01-theme-window-state.md) §4: the setting. [X16](./X16-multi-connection.md): Dormant Connections.

## 1. The stream

`LiveTailService` (main) owns every stream. One Start opens one change stream on one Collection with `fullDocument: 'updateLookup'`, over a client opened for that stream and closed with it, so a stream never holds a connection of the user's own pool.

- Start resolves once the server has accepted the stream, so a change made after it is never missed. An error before that is the answer to Start.
- The driver resumes a stream by itself after a short interruption, with nothing missed.
- A stream is a read: it works on a read-only Connection.
- At most **10** streams run at once. Start on an eleventh is refused and says so.
- A stream ends when it is stopped, when its tab closes, when the window closes, when its Connection disconnects or is lost, when the Collection is dropped or renamed or its database dropped, when the server ends it, when the window reloads, and when the app quits. Except on Stop, the feed says why.

### 1.1 Filter

The filter is a query document for the changed document, in Shell Syntax like every other filter. Main turns it into a `$match` on the event by prefixing each field with `fullDocument.`, inside `$and`, `$or` and `$nor` too. `$comment` is dropped. Any other top-level operator (`$expr`, `$where`, `$text`, `$jsonSchema`) is refused with a message that names it: its field paths cannot be prefixed safely.

The server sends no document with a delete, so a filter leaves deletes out, `{ a: null }` and `$ne` included. Events that end the stream pass every filter. The view says so while a filter applies. An update is matched on the document as it is after the update; one that no longer matches, or whose document is already gone, does not appear.

### 1.2 What crosses IPC

```ts
// shared/types.ts
export type LiveOp = 'insert' | 'update' | 'replace' | 'delete';

export interface LiveChange {
  /** 1, 2, 3… within its stream. */
  seq: number;
  op: LiveOp;
  /** The server's wall clock (6.0 and later), else when main received it. ISO-8601. */
  at: string;
  /** Canonical EJSON of `documentKey._id`. */
  idJson: string;
  /** Canonical EJSON. Absent on a delete, when the document was gone before the lookup, and when `tooLarge`. */
  documentJson?: string;
  /** Update only. Canonical EJSON object: dotted path to new value. */
  setJson?: string;
  /** Update only. */
  removed?: string[];
  /** Update only: arrays cut short, as the server reports them. */
  truncated?: { field: string; newSize: number }[];
  /** The change was over the per-change limit, so its document and values were left out. */
  tooLarge?: true;
}
```

| Channel | Input | Answer |
| --- | --- | --- |
| `live:start` | `{ streamId, connectionId, dbName, collection, filter }` | nothing, once the stream is open |
| `live:stop` | `{ streamId }` | nothing; unknown ids are fine |
| `live:changes-event` (push) | | `{ streamId, changes, skipped, end? }` |

The renderer makes the `streamId` (a UUID), so a change or a Stop that crosses Start's answer still finds its feed.

Neither request channel takes a secret, and both are open on a read-only Connection.

Changes are sent in batches, at most one every 100 ms. Between two batches main holds at most 500 changes and 8 MB. Past either, the oldest held are dropped and counted in `skipped`, so a burst cannot fill memory or freeze the window; the feed says how many were not shown. A change whose text passes 1 MB keeps its `_id` and kind and is marked `tooLarge`.

`end` is `{ reason: 'disconnected' | 'dropped' | 'renamed' | 'error', message? }`, always in the last batch of a stream that was not stopped by the user.

## 2. The view

**Live** is the fourth view of a collection tab, after Schema & indexes, on `⌥4` / `Alt+4` and in the palette as "Go to live changes". While a stream runs its tab label carries a green dot and the word "on" for assistive technology, whichever view shows.

The feed belongs to the tab and lives in the renderer's memory: it survives switching views and tabs, keeps filling meanwhile, and is gone after a relaunch. Nothing starts by itself, neither on opening the view nor on launch. The filter and the chosen kinds are kept with the tab (`CollectionTabState.live`).

### 2.1 Controls

- **Filter**: one line. Enter starts, or while running applies the new filter: the stream is replaced and the feed stays. Text that differs from the running filter shows "Press Enter to apply".
- **Start** → **Pause** and **Stop**. Pause freezes the feed while the stream goes on; the status reads "Paused · 12 new changes waiting" and **Resume** brings them in. Stop ends the stream and keeps the feed.
- **Insert, Update, Replace, Delete**: toggles, all on at first. They choose what the feed shows, not what is received, so switching one back on shows its changes again. At least one stays on.
- **Clear** empties the feed without stopping.
- The status line: "Not listening", "Listening since 17:01 · 6 changes", "Paused · …", or why the stream ended.

### 2.2 Feed

Newest first: time (to the millisecond, in the app's time zone), kind, `_id`, and what changed on one line: the document for an insert or a replace, the fields set and removed for an update, and for a delete "The document is gone. Only its _id is sent."

A row opens (click, Enter or Space) on the fields set and removed, the document as it was read just after the change, **Open in Documents**, which filters the Documents view to that `_id` and runs, and **Copy change**, which copies the change as JSON. Open in Documents is absent on a delete.

The feed keeps the newest **1,000** changes, and the older ones fall off. This is the setting **Live changes kept** (Settings → Results: 200, 1,000 or 5,000; `ui.live.maxChanges`). Lowering it trims open feeds at once.

The view draws the newest 200 of them, and **Show older changes** adds 200 at a time.

Pause keeps up to the same number of waiting changes beside the ones shown, so nothing on screen disappears while it is frozen. Resume brings the total back to the setting.

### 2.3 When it cannot run

- A standalone server (error 40573): "This server can't send live changes", why, how to try it locally, and **Check again**, which starts again.
- A view or a time-series collection (error 166): "Live works on ordinary collections only."
- No permission (error 13): says the user needs the `changeStream` and `find` actions on the Collection.
- Anything else: the server's message, with **Try again**.

## Acceptance criteria

- After Start, an insert, an update, a replace and a delete made by another client each appear once, newest first, with their kind, `_id` and what changed.
- An update shows the fields it set and the fields it removed, and the document after it.
- Int32, Double, Long, Decimal128 and dates keep their type in the feed and in Copy change.
- A filter shows only changes whose document matches, also inside `$or`, and the view says deletes are left out.
- `$expr` in the filter is refused with a message that names it, and no stream starts.
- Pause freezes the feed and counts what waits; Resume shows it; Stop ends the stream on the server.
- The feed never shows more than the setting's number of changes, and no more than that wait behind Pause.
- A burst over the batch limit is cut and the feed says how many changes were not shown.
- Switching view or tab keeps the feed and the stream. Closing the tab, disconnecting, reloading and quitting end the stream.
- Dropping or renaming the Collection ends the stream and the feed says so, with a filter too.
- A standalone server shows the explanation, not a raw error.
- Live works on a read-only Connection.
- Nothing starts by itself after a relaunch.

## Test cases

- **Unit**: filter prefixing (nested logic, refused operators, `$comment`, dotted fields); change shaping (each kind, `tooLarge`, types); batching (interval, count and byte limits, `skipped`, `end` last); the feed store (cap, pause, resume, clear, late batches of an old stream).
- **Integration** (one-member replica set): every kind end to end; filter; stop, disconnect and drop; the stream limit; standalone and view errors; handlers through the router.
- **Component**: controls and their states, kinds, row expansion by keyboard, Open in Documents, the explanations.
- **E2E**: Start, change a document from another client, see it, Stop.
