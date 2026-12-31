# X01 — Theme & window state persistence

> **Status: Implemented.** §1–§8 shipped; theme changes arrive on `prefs:theme-event`, not on the `prefs:watch` channel named here.

## Purpose

Move theme preference and window geometry from renderer-only `localStorage` (current state) to main-process-owned persistence in the `app_state` table, so both are authoritative across renderers, survive hard reloads, and follow the "all state in main" rule.

## Scope

- **In**: `AppStateService`, `prefs:*` channels for theme + window bounds, window-bound capture/restore in main, renderer `ThemeContext` rewire.
- **Out**: Per-collection preview fields (W10), per-tab UI state (W01).

## Dependencies

- F02 (`app_state`), F06 (applies window bounds at startup).

## 1. Keys

`app_state` stores a tiny KV: `{ key, value_json, updated_at }`. Well-known keys used in iteration 1:

| Key                   | Shape                                                     |
| --------------------- | --------------------------------------------------------- |
| `theme.mode`          | `'light' \| 'dark' \| 'system'`                          |
| `window.bounds`       | `{ x, y, width, height }`                                 |
| `window.maximized`    | `boolean`                                                 |
| `ui.showSystemDbs`    | `boolean`                                                 |
| `agg.instrumentation` | `'facet' \| 'separate' \| 'off'` (A04)                   |

## 2. Service

```ts
// electron/services/AppStateService.ts
export class AppStateService {
  get<T>(key: string): T | null;
  set<T>(key: string, value: T): void;
  delete(key: string): void;
}
```

Reads/writes synchronously via `AppStateRepo`. Cached in-process map to avoid hot re-reads.

## 3. IPC

| Channel          | Input                     | Output        |
| ---------------- | ------------------------- | ------------- |
| `prefs:get`      | `{ key }`                 | `unknown \| null` |
| `prefs:set`      | `{ key, value }`          | `unknown`     |
| `prefs:watch`    | `{ key }`                 | subscription (event stream) |

`prefs:watch` lets the renderer react to changes the main side may make (e.g., OS theme change with mode `'system'`).

Specific, typed helpers are exposed on `window.atelier.prefs`:
- `prefs.getTheme(): Promise<'light'|'dark'|'system'>`
- `prefs.setTheme(mode)`
- `prefs.onThemeChanged(cb)`
- (etc., for each key above)

## 4. Theme

### Modes
- `light`: force light.
- `dark`: force dark.
- `system`: follow `nativeTheme.shouldUseDarkColors` (Electron). Re-emits on OS change via `nativeTheme.on('updated', ...)`.

### Renderer
- `ThemeContext` replaces the current `localStorage`-backed hook:
  ```ts
  useEffect(() => {
    api.prefs.getTheme().then(setMode);
    const off = api.prefs.onThemeChanged(setMode);
    return off;
  }, []);
  ```
- `toggle()` calls `api.prefs.setTheme(next)`. Main persists + broadcasts; the renderer updates on the broadcast.
- Default on first run: `'system'`.

### Settings

The Settings modal exposes the stored mode as a Light / Dark / System segmented control. It reads and writes through `useThemeMode()` (`api.prefs.getTheme`, `onThemeChanged`, `setTheme`), so the header toggle and any other `useTheme()` caller follow it through the main-process broadcast. A rejected save reverts the control and shows a toast.

Settings also holds these preferences, each an allow-listed `prefs` key (`electron/ipc/prefKeys.ts`):

| Key                            | Shape                           | Effect                                                           |
| ------------------------------ | ------------------------------- | ---------------------------------------------------------------- |
| `ui.workspace.defaultPageSize` | one of 10, 25, 50, 100, 250, 500 | seeds a new collection tab's page size                           |
| `query.timeLimitSeconds`       | one of 10, 30, 60, 120          | how long the server may work on a query before it is stopped; 30 when unset |
| `ui.workspace.defaultView`     | `'Table' \| 'Tree' \| 'JSON'`   | seeds a new collection tab's result view                         |
| `ui.editor.fontSize`           | integer 10–20                   | read at boot and set live as `--atelier-editor-font-size` (px)   |

#### Query time limit

`query.timeLimitSeconds` is the one preference in the table the main process reads too: it is where the limit is enforced. An absent or unlisted stored value reads as 30, the limit the app always had.

- **What follows it**: `query:find`, `query:explain`, an aggregation Run (its writes and per-stage counts included) and `agg:explain`. Each reads the preference when it starts, so a change applies to the next run, in every open tab, without a reconnect. An explain carries it on the `explain` command itself; inside the explained command the server ignores it. An explain cut short comes back from the server as a plan with partial counts, which is reported as `TIMEOUT` rather than shown.
- **What keeps its own bound**: counts and stage previews (5 s), exports and Update all / Delete all (120 s), other document writes, single-document reads and reference lookups (30 s), Scripts (their own Timeout field) and Agents (X27).
- **It bounds each command, not a whole Run.** A Run sends its rows (or its write) and its per-stage counts separately, each with the same limit.
- **It is a ceiling.** A query's own `maxTimeMS` (W14 §9) can lower it, never raise it.
- **There is no "unlimited", and nothing above 120 s.** An unresponsive server must not hold a pool connection forever, and an export is bounded at 120 s, so a longer page could be read but never exported.
- **It outlasts the Connection's Socket timeout.** That timeout (30 s by default) closes a socket that has been silent, which a server busy with a slow query is, so on its own it would end a 60 s query at 30 s and report a dropped connection. A query that follows the limit waits at least the limit plus 5 s for its answer; a longer Socket timeout still stands. The driver applies that per-call value to a cursor's first batch only, so a page is asked for in one batch. A result over the server's 16 MB reply size still needs a second one, which falls back to the Connection's own Socket timeout.

### Migration
On first start after upgrade, if `localStorage['ml-theme']` exists, migrate it to `app_state['theme.mode']` and clear the localStorage key. (One-time in renderer code.)

## 5. Window state

### Capture
- In main, after the window is created and visible, hook `resize`, `move`, and `maximize`/`unmaximize` events.
- Debounced 400ms write to `app_state['window.bounds']` = current `getBounds()` (only when not maximized). On maximize/unmaximize, write `app_state['window.maximized']`.
- Multi-screen safety: on restore, if the stored bounds do not overlap any current `screen.getAllDisplays()`, fall back to defaults (1280×800 centered).

### Restore
- In main at boot (F06), read both keys. Apply to `new BrowserWindow({ ...bounds, show: false })`. If maximized, call `win.maximize()` after `ready-to-show`.

## 6. Acceptance criteria

- Theme toggles persist across relaunches and across hard reloads of the renderer.
- Switching to `system` tracks OS theme in real time.
- Moving the window and quitting restores the same position next launch.
- Maximizing and quitting reopens maximized.
- A bounds value that would place the window offscreen is discarded in favor of defaults.
- No calls to `localStorage` remain in the renderer for theme.
- Settings offers Light, Dark and System; choosing System persists across a relaunch.
- A collection tab opened after changing the default page size or result view starts with those values; a stored value outside the allowed set is ignored.

## 7. Test cases

### Integration
- **kv-crud.spec.ts**: set/get/delete a key; surfaces updated_at bump.
- **theme-default.spec.ts**: no prior value → `getTheme` returns `'system'`.
- **system-theme-flip.spec.ts**: stub `nativeTheme` toggle → `onThemeChanged` callback fires with new value.
- **migration.spec.ts**: seed `localStorage` shim with `ml-theme=dark` → on init, `app_state['theme.mode'] === 'dark'` and localStorage cleared.
- **bounds-offscreen.spec.ts**: stored bounds outside all displays → restored to defaults.

### E2E
- **theme-persist.e2e.ts**: toggle to dark → quit → relaunch → dark still applied. Pick System in Settings → quit → relaunch → still System.
- **window-bounds.e2e.ts**: move + resize → quit → relaunch → same bounds.
- **Query time limit** (`query-service`, `aggregation-service`, `query-caps`, `query-bar-find-options`, `settings-modal-preferences`, E2E `w14-find-options`): on a Connection whose Socket timeout is shorter than the limit, a slower find, Run, write and explain still succeed, and one past the limit is `TIMEOUT`; a change applies to the next run and to the open Query bar's text.

## 8. Amendment — the theme toggle leaves the title bar

> **Implemented.**

- The sun/moon button is removed from the workspace title bar. A set-once preference does not earn a permanent slot in the bar that states where the user is ([W01 §14.2](./W01-workspace-shell.md)).
- The theme is changed in Settings → Appearance (Light / Dark / System) and with the palette's `Dark mode` toggle. Both already exist and are unchanged.
- §2–§5 (the stored key, the service, the IPC, the window state) are untouched.

### Acceptance criteria

- The title bar has no control named "Switch to dark theme" or "Switch to light theme".
- Settings → Appearance and the palette's `Dark mode` toggle each still change the theme, and the choice still survives a relaunch.

### Test cases

- **Component**: the title bar renders no theme control; the palette's `Dark mode` toggle flips the theme.
- **E2E** (`theme-persistence`): unchanged, through Settings.
