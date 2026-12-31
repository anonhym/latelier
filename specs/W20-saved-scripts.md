# W20 — Saved scripts

> **Status: Implemented.**

## Purpose

A script tab keeps its text across a relaunch, but the text belongs to the tab: close the tab and, once the session's reopen list is gone, the script is gone too. Queries and pipelines can be saved by name and found again; scripts could not, although `SavedKind` already listed `script`. This spec gives scripts the same library.

## Scope

- **In**: the payload of a Saved Script and its checks; saving, opening, renaming and deleting from the Script tab; the mark for unsaved changes; the palette's rows for Saved Scripts; what closing, reopening and deleting do to the link between a tab and its Saved Script.
- **Out**: sharing a Saved Script across Connections; folders or tags; import and export; version history; saving a run's result; running only the selected text.

## Dependencies

- [W09](./W09-saved-queries.md): the table, the repository, the `saved:*` channels and the Saved list this reuses.
- [W12](./W12-script-editor.md): the Script tab, its Run path and the confirmation before a destructive script (§8.4).
- [W01](./W01-workspace-shell.md): opening and reopening tabs (§5, §14.8), the tab strip's mark (§14.4), shortcuts (§14.11).
- [X07](./X07-command-palette.md) §13: Saved objects in the palette.

## 1. What a Saved Script is

A Saved Script belongs to a **Connection**, not to a Collection: a script names its own collections and can switch database with `use()`.

```ts
// shared/types.ts
export interface SavedScriptPayload {
  kind: 'script';
  source: string;
  /** The toolbar's Database field. Absent means the Connection's default database. */
  dbName?: string;
  /** The toolbar's Timeout. Absent means 60 s. */
  maxTimeMs?: number;
  description?: string;
}
```

- It is a row of `saved_queries` with `kind = 'script'` and `db_name` and `collection` both `''`. No migration: the column check already allows `script`, and both columns only have to be non-null.
- The unique index of migration 003 covers `(connection_id, db_name, collection, kind, name)`, so with the two empty columns a name is unique **per Connection**. The same name on another Connection is allowed.
- The payload is encrypted at rest like every other saved payload ([X21](./X21-encryption-at-rest.md)), and deleting the Connection deletes its Saved Scripts.
- A result, an error or printed output is never part of the payload. The write schema refuses any field not listed above.

## 2. IPC

No new channel.

| Channel | Change |
| --- | --- |
| `saved:create` | The `script` variant takes `{ connectionId, kind, name, payload }` with no `dbName` or `collection`, and its payload is checked. |
| `saved:update` | A payload sent for a stored script is checked against the same schema. |
| `saved:list` | Unchanged. `{ connectionId, kind: 'script' }` lists a Connection's Saved Scripts. A list filtered by collection never holds one. |
| `tabs:openScript` | Takes an optional `savedId` (§4). |

Reads are not checked, as for the other kinds (W09 §2).

## 3. The Script tab

### 3.1 State

`ScriptTabState` gains two fields, both persisted with the tab:

- `savedId`: the Saved Script this tab is linked to.
- `stored`: the name, source, database and timeout as last read from, or written to, that Saved Script.

The tab **has unsaved changes** when it is linked and its title, source, database or timeout differs from `stored`. This is a comparison, not a flag, so undoing an edit clears it. A blank database equals an absent one, an absent timeout equals 60 s, and a blank title counts as unchanged. A tab that is not linked never shows the mark: nothing was saved that it could differ from.

### 3.2 Toolbar

To the left of Run: **Save**, and beside it a menu button with **Save as…**, then **Saved scripts**.

- **Save** on a linked tab writes the tab's source, database and timeout to its Saved Script. The title is the script's name: when it was edited, Save renames the Saved Script too. The stored description is kept (W09 §2). Save is disabled while there is nothing to save.
- **Save** on a tab that is not linked opens the save dialog, with the tab's title as the name.
- **Save as…** always opens the dialog. On a linked tab the name is the title followed by ` (copy)`. The tab is then linked to the new Saved Script and takes its name; the first one is left as it was.
- Both are disabled while the source is blank.
- **⌘S** is Save, from anywhere in the tab. It does nothing inside a dialog or popover opened from the tab, and neither does ⌘↵.
- A dot named `Unsaved changes` shows to the left of Save while the tab has them, and the tab strip shows its own (W01 §14.4).
- A name already taken on the Connection is said in the dialog, which stays open. When Save renames onto a taken name, an error says so and nothing is written.

An edit made while a save is on its way stays unsaved. A save or a run that lands after the user has moved to another tab updates the tab it was started from, and a run shows as running, and can be cancelled, on that tab only.

### 3.3 Saved scripts list

The popover is the Saved list of W09 §12, listing the Connection's Saved Scripts: search, the highlighted script's source to read before opening it, **Open**, inline rename, and delete with its confirmation. Renaming a script that is open renames its tab, unless the user has edited that title.

## 4. Opening

`tabs:openScript` with a `savedId` reads the row in main, so a tab never opens empty over a stored script whose next Save would wipe it.

- An unknown id answers `NOT_FOUND`. A row of another kind, of another Connection, or whose payload does not have the shape of §1 answers `VALIDATION`; one that no longer decrypts answers `COLUMN_DECRYPT_FAILED`. None of them opens or changes a tab.
- When a tab is already linked to that script it is focused as it stands, unsaved changes included. A Saved Script is open in at most one tab.
- Otherwise a new tab opens, titled with the script's name. Opening runs nothing.

## 5. When the link breaks

The source in a tab is the user's work and is never lost to what happens to the row.

- **Deleted from the list or the palette while open**: the tab keeps its source, database and timeout, and is no longer linked. Its next Save opens the dialog.
- **Deleted some other way**: a Save answered `NOT_FOUND` breaks the link and opens the dialog. When tabs are listed, a tab whose row is gone is unlinked too.
- **Closing**: as W12 §8.3. Undo and ⌘⇧T bring back the source, unsaved changes and the link. When the script was deleted meanwhile, or is open in another tab, the tab comes back with its source and no link.

A disconnect's list of scripts that would close (`unsavedScriptTitles`) leaves out a linked script with no unsaved changes: it is in the library.

## 6. Command palette

Amends X07 §13.4 to §13.6.

- The Saved objects include the focused Connection's Saved Scripts, tagged `Script`, with the Connection's name as the subtitle.
- **Open** opens as §4.
- **Run** opens it, then asks the tab for the same Run as its button: the destructive-script confirmation and the Read-Only refusal apply, and there is no other path. A Connection that is not connected gets the message the other saved kinds give, and nothing is queued. A script already open with unsaved changes is focused and not run, with a message to review it first: what would run is not what was saved.
- **Rename…** opens the script and its Saved scripts list with the name being edited. On a Connection that is not connected it says to connect first, as for the other saved kinds.
- **Delete…** asks the same confirmation as the list.

## 7. Acceptance criteria

- Saving a script, closing its tab, relaunching and opening it from the list gives back its source, database and timeout, and it runs.
- A second Saved Script with the same name on one Connection answers `CONFLICT` with a readable message; on another Connection it is accepted.
- `saved:create` and `saved:update` refuse a script payload with a missing source or a field that §1 does not list, a run's result included.
- Save on a linked tab updates the row and keeps its description; on any other tab it opens the dialog with the tab's title.
- The mark appears when the title, source, database or timeout differs from what is stored, goes when it is put back, and goes on Save.
- Opening a script that is open focuses its tab and leaves its unsaved changes alone.
- Opening an unknown id, another kind or another Connection's script is refused, and no tab opens.
- Deleting a script that is open leaves the tab's source and breaks the link. A Save on a row that is gone loses nothing.
- Undo and ⌘⇧T restore the link.
- The palette lists Saved Scripts with Open, Run, Rename… and Delete…. Its Run of a destructive script asks first.
- ⌘S saves from the editor and the toolbar fields; ⌘↵ and ⌘S inside the save dialog neither run the script nor save again.

## 8. Test cases

- **Unit** (`saved-script`): the unsaved-changes comparison and the payload built from a tab. `closed-tabs`, `tab-marks`, `recentRuns`: the additions to each.
- **Integration** (`tabs-open-saved-script`, `saved-handlers`): the payload checks; name uniqueness per Connection; every case of §4 and §5 that main decides; encryption of the stored source.
- **Component** (`script-tab-saved`): Save, Save as, ⌘S, the mark, conflict, a row that is gone, a tab switch during a save, the list's open, rename and delete, keys inside the dialog. `script-tab`: a tab switch during a run. `workspace-palette-saved-scripts`: the palette's four actions.
- **E2E** (`w20-saved-scripts`): save, close, relaunch, reopen from the list, run.
