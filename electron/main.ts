import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeTheme,
  Notification,
  powerMonitor,
  safeStorage,
  screen,
  session,
  type WebContents,
} from 'electron';
import fs from 'node:fs';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';
import type { Database } from 'better-sqlite3';
import { openFailureText } from './db/migrationSafety.ts';
import { openDatabase, closeDatabase, truncateWal, adoptLegacyDatabase, resetDatabaseInPlace, removeMigrationCopies, DB_FILENAME } from './db/sqlite.ts';
import { AppStateRepo } from './db/repositories/AppStateRepo.ts';
import { AppStateService } from './services/AppStateService.ts';
import { SecretsVault, type SafeStorageLike } from './secrets/SecretsVault.ts';
import { ColumnCipher } from './db/columnCipher.ts';
import {
  columnKeyDialogCopy,
  encryptLegacyRows,
  loadOrCreateColumnKeys,
  resetProtectedData,
  type LoadedColumnKeys,
} from './db/columnKeyStore.ts';
import { AppError } from './errors.ts';
import { MongoPool } from './mongo/MongoPool.ts';
import { ConnectionRepo } from './db/repositories/ConnectionRepo.ts';
import {
  ConnectionService,
  connectionReader,
} from './mongo/ConnectionService.ts';
import { registerConnChannels } from './ipc/handlers/conn.ts';
import { registerConnExportChannels } from './ipc/handlers/connExport.ts';
import { registerConnImportChannels } from './ipc/handlers/connImport.ts';
import { ConnectionExportService, type ConnectionExportDialogs } from './services/ConnectionExportService.ts';
import { ImportWizardService } from './services/ImportWizardService.ts';
import { createPickedCredentialPaths } from './security/credentialPaths.ts';
import { registerAppChannels, resetGateOnFreshPage, saveFilters } from './ipc/handlers/app.ts';
import { registerMongoChannels } from './ipc/handlers/mongo.ts';
import { registerMetaChannels } from './ipc/handlers/meta.ts';
import { registerIndexChannels } from './ipc/handlers/indexes.ts';
import { registerCollectionAdminChannels } from './ipc/handlers/collectionAdmin.ts';
import { registerUserChannels } from './ipc/handlers/users.ts';
import { registerAdminChannels } from './ipc/handlers/admin.ts';
import { registerPrefsChannels } from './ipc/handlers/prefs.ts';
import { registerUpdatesChannels } from './ipc/handlers/updates.ts';
import { UpdateService, shouldCheckForUpdates } from './services/UpdateService.ts';
import { loadUpdater } from './updater/loadUpdater.ts';
import { registerSecretsChannels } from './ipc/handlers/secrets.ts';
import {
  NOTIFY_OUTSIDE_WINDOW_KEY,
  PLAINTEXT_FALLBACK_KEY,
  QUERY_TIME_LIMIT_KEY,
  queryTimeLimitMs,
  VERBOSE_LOGGING_KEY,
} from './ipc/prefKeys.ts';
import { registerTabsChannels } from './ipc/handlers/tabs.ts';
import { registerQueryChannels } from './ipc/handlers/query.ts';
import { registerDocChannels } from './ipc/handlers/doc.ts';
import { registerSavedChannels } from './ipc/handlers/saved.ts';
import { registerRecentChannels } from './ipc/handlers/recent.ts';
import { registerAggChannels } from './ipc/handlers/agg.ts';
import { registerDocsChannels } from './ipc/handlers/docs.ts';
import { registerMshellChannels, makeMshellEmitter } from './ipc/handlers/mshell.ts';
import { registerLiveChannels, makeLiveEmitter } from './ipc/handlers/live.ts';
import { LiveTailService } from './services/LiveTailService.ts';
import { ShellService } from './services/ShellService.ts';
import { registerScriptChannels } from './ipc/handlers/script.ts';
import { ScriptService } from './services/ScriptService.ts';
import { createUtilityProcessSpawner } from './services/runner/utilityProcessSpawner.ts';
import { DiagnosticService } from './services/DiagnosticService.ts';
import { vaultSafeStorage, selectedBackend } from './secrets/keychainAvailability.ts';
import { registerRefsChannels } from './ipc/handlers/refs.ts';
import { registerNotesChannels } from './ipc/handlers/notes.ts';
import { NotesRepo } from './db/repositories/NotesRepo.ts';
import { NotesService } from './services/NotesService.ts';
import { ReferenceRulesRepo } from './db/repositories/ReferenceRulesRepo.ts';
import { ReferenceRulesService } from './services/ReferenceRulesService.ts';
import { registerFamiliesChannels } from './ipc/handlers/families.ts';
import { registerFamilyExportChannels } from './ipc/handlers/familyExport.ts';
import { FamilyExportService } from './services/FamilyExportService.ts';
import { registerRowSummaryChannels } from './ipc/handlers/rowSummary.ts';
import { FamilyRepo } from './db/repositories/FamilyRepo.ts';
import { RowSummaryRepo } from './db/repositories/RowSummaryRepo.ts';
import { FamilyService } from './services/FamilyService.ts';
import { RowSummaryService } from './services/RowSummaryService.ts';
import { AggregationService } from './mongo/AggregationService.ts';
import { MetaService } from './mongo/MetaService.ts';
import { IndexService } from './mongo/IndexService.ts';
import { CollectionAdminService } from './mongo/CollectionAdminService.ts';
import { UserService } from './mongo/UserService.ts';
import { MonitorService } from './mongo/MonitorService.ts';
import { WorkspaceTabRepo } from './db/repositories/WorkspaceTabRepo.ts';
import { WorkspaceStateService, applyRestoreTabsPref } from './services/WorkspaceStateService.ts';
import { SavedQueryRepo } from './db/repositories/SavedQueryRepo.ts';
import { SavedQueryService } from './services/SavedQueryService.ts';
import { RecentQueryRepo } from './db/repositories/RecentQueryRepo.ts';
import { RecentQueryService } from './services/RecentQueryService.ts';
import { RecentFieldValueRepo } from './db/repositories/RecentFieldValueRepo.ts';
import { RecentFieldValueService } from './services/RecentFieldValueService.ts';
import { MaintenanceService } from './services/MaintenanceService.ts';
import { AgentAccessService } from './services/AgentAccessService.ts';
import { BridgeInstaller } from './agent/bridgeInstall.ts';
import { bundledBridgePath, installedBridgePath } from './agent/bridgePaths.ts';
import { registerAgentAccessChannels } from './ipc/handlers/agentAccess.ts';
import { registerAgentProposalsChannels } from './ipc/handlers/agentProposals.ts';
import { AgentProposalService } from './services/AgentProposalService.ts';
import { NeedsYouNotifier, readAllOpen } from './services/NeedsYouNotifier.ts';
import { NeedsYouFocus } from './services/needsYouFocus.ts';
import { AppLinkInbox } from './links/appLinkInbox.ts';
import { linkFromArgv, registerAppLinkScheme } from './links/appLink.ts';
import { registerAppLinkChannels } from './ipc/handlers/appLinks.ts';
import { AgentProposalRepo } from './db/repositories/AgentProposalRepo.ts';
import { registerAgentNoteProposalsChannels } from './ipc/handlers/agentNoteProposals.ts';
import { AgentNoteProposalService } from './services/AgentNoteProposalService.ts';
import { AgentNoteProposalRepo } from './db/repositories/AgentNoteProposalRepo.ts';
import { AgentReadLogRepo } from './db/repositories/AgentReadLogRepo.ts';
import { AgentSessionRepo } from './db/repositories/AgentSessionRepo.ts';
import { AgentTokenRepo } from './db/repositories/AgentTokenRepo.ts';
import { AuditRepo } from './db/repositories/AuditRepo.ts';
import { AuditService } from './services/AuditService.ts';
import { UndoStore } from './services/UndoStore.ts';
import { registerAuditChannels } from './ipc/handlers/audit.ts';
import { registerDataChannels, makeDataEmitter } from './ipc/handlers/data.ts';
import { ImportService } from './mongo/ImportService.ts';
import { DEFAULT_EXPORT_CAP, QueryService } from './mongo/QueryService.ts';
import { DocumentService } from './mongo/DocumentService.ts';
import { createLogger, createRateGate, logLevel, type Logger } from './log.ts';
import {
  awaitRendererFlush,
  createBeforeQuitHandler,
  createQuitGate,
  describeQuitDetail,
  resetUnsavedWork,
  runTeardown,
  type RunningWork,
  type UnsavedWorkStore,
} from './quitGuard.ts';
import { createRouter, type AppRouter } from './ipc/router.ts';
import { senderCheck } from './ipc/senderGuard.ts';
import { makeAppLocationCheck } from './security/appLocation.ts';
import { installPermissionHandlers } from './security/permissions.ts';
import { buildAppMenuTemplate } from './security/appMenu.ts';
import { IPC_CHANNELS } from '@shared/ipc';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

process.env.APP_ROOT = path.join(__dirname, '..');

export const VITE_DEV_SERVER_URL = process.env['VITE_DEV_SERVER_URL'];
export const MAIN_DIST = path.join(process.env.APP_ROOT, 'dist-electron');
export const RENDERER_DIST = path.join(process.env.APP_ROOT, 'dist');

process.env.VITE_PUBLIC = VITE_DEV_SERVER_URL
  ? path.join(process.env.APP_ROOT, 'public')
  : RENDERER_DIST;

// The one URL the window is loaded from, and the one every navigation and IPC
// sender is judged against. Built once so the two can never disagree: a guard
// comparing against a separately-assembled path is a guard that silently denies
// everything the day the two expressions drift.
const APP_URL =
  VITE_DEV_SERVER_URL ?? pathToFileURL(path.join(RENDERER_DIST, 'index.html')).href;
const isAppLocation = makeAppLocationCheck(APP_URL);

// Brand identity -------------------------------------------------------------
// Override the app name early so it shows as "L'Atelier" in the macOS menu
// bar / About dialog and in the dock tooltip. By default Electron reads
// package.json `name` ("latelier") which would surface as "Latelier".
//
// In packaged builds, electron-builder's `productName` overrides this and
// the embedded `.icns`/`.ico` is the dock/window icon source; the `build/`
// folder only exists in the dev tree, so we skip the runtime setIcon
// fallback when not present.
app.setName("L'Atelier");
const APP_ICON_PATH = path.join(process.env.APP_ROOT, 'build', 'icon.png');
const APP_ICON_AVAILABLE = fs.existsSync(APP_ICON_PATH);
if (APP_ICON_AVAILABLE && process.platform === 'darwin' && app.dock) {
  app.dock.setIcon(APP_ICON_PATH);
}

// Single-instance guard ------------------------------------------------------
//
// The lock is per-app (by bundle id on macOS), not per-userData. When a
// developer has `npm run electron:dev` running and runs `npm run test:e2e`
// in parallel, the test instance loses the lock and calls `app.quit()`,
// which Playwright surfaces as "Target page, context or browser has been
// closed" before any window appears. Skip the lock under the test harness
// — each e2e instance has its own throwaway userData dir, enforced by
// app.setPath('userData', ...) below.
const testUserDataDir =
  process.env.NODE_ENV === 'test' ? process.env.ATELIER_USER_DATA_DIR : undefined;
const isTestInstance = !!testUserDataDir;

// A test run must touch nothing outside its throwaway dir. Redirecting only
// the app's own database (resolveUserDataDir) left Chromium's profile (Local
// Storage, caches) in the real ~/Library/Application Support/L'Atelier.
if (testUserDataDir) app.setPath('userData', testUserDataDir);

// A second instance must never reach the boot body: it would open the first
// one's database and, among other things, close that instance's live Agent
// sessions as crash leftovers. `app.quit()` is asynchronous and lets `ready`
// fire first, so exit at once, and the boot body checks the flag as well.
const isSecondInstance = !isTestInstance && !app.requestSingleInstanceLock();
if (isSecondInstance) app.exit(0);

// E2E runs headless-style. macOS has no xvfb-equivalent (Electron renders via
// Quartz, not X11), so "headless" here means: never show the window (see
// createWindow) and keep the app out of the Dock so it never steals foreground
// focus while the suite runs. A hidden BrowserWindow still renders and is fully
// Playwright-controllable (Playwright drives the renderer through webContents).
if (isTestInstance && process.platform === 'darwin' && app.dock) {
  app.dock.hide();
}

// Services (initialized in app.whenReady) ------------------------------------

let win: BrowserWindow | null = null;
let db: Database | null = null;
let dbFilename = DB_FILENAME;
let appState: AppStateService | null = null;
let vault: SecretsVault | null = null;
let pool: MongoPool | null = null;
let docSvc: DocumentService | null = null;
let mshellSvc: ShellService | null = null;
let liveSvc: LiveTailService | null = null;
let scriptSvc: ScriptService | null = null;
let aggSvc: AggregationService | null = null;
let importSvc: ImportService | null = null;
let log: Logger | null = null;
/** The verbose logging preference, read once the database is open and kept current. */
let verboseLogging = false;
let ipcRouter: AppRouter | null = null;
let connExportSvc: ConnectionExportService | null = null;
let importWizardSvc: ImportWizardService | null = null;
let tabsSvc: WorkspaceStateService | null = null;
let agentSvc: AgentAccessService | null = null;
// A click on an OS notification, held until the window it needs is up (X30 §8.1).
let needsYouFocus: NeedsYouFocus | null = null;
// `latelier://` links (X32 §4). It lives from the first line, not from `ready`:
// macOS delivers the link that launched the app before then. Until the window
// is created it only holds the link; the renderer takes it when it mounts.
let appLinksReady = false;
const appLinks = new AppLinkInbox({
  window: () =>
    win === null
      ? null
      : {
          isDestroyed: () => win?.isDestroyed() ?? true,
          isMinimized: () => win?.isMinimized() ?? false,
          restore: () => win?.restore(),
          show: () => win?.show(),
          focus: () => {
            // macOS brings the app forward itself for a link it delivers, but not for one the Agent card asks for
            // while the Agent's own app is in front. `steal` is Electron's way to ask for that explicitly.
            if (process.platform === 'darwin' && !isTestInstance) app.focus({ steal: true });
            win?.focus();
          },
          sendLinkPing: () => win?.webContents.send(IPC_CHANNELS.appOpenLinkEvent),
        },
  createWindow: () => {
    if (db) createWindow();
  },
  ready: () => appLinksReady,
  // An e2e run keeps its windows hidden: a link must not show one on the user's screen.
  showWindow: !isTestInstance,
  // The kind only: the link's text is whatever its sender wrote.
  onReceived: (kind) => log?.info('app-link', 'link received', { kind }),
});
// Electron frees a Notification when nothing holds it, and its click never fires; each is held until it ends.
const liveNotifications = new Set<Notification>();
let renderCrashesInWindow = 0;
// What the renderer last reported as unsaved (`app:setUnsavedWork`). Reset
// whenever the page that reported it goes (reload, crash, window closed), so
// a stale report cannot make every later quit ask: the form's report is
// dropped, and dirty pipelines are recounted from the saved tabs, which
// outlive the page. Not recounted once shutdown has begun, since the database
// may already be closed.
const unsaved: UnsavedWorkStore = { connectionForm: 0, pipelines: 0 };
function clearUnsavedWork(): void {
  resetUnsavedWork(unsaved, () => (beforeQuit.isShuttingDown() ? 0 : (tabsSvc?.dirtyPipelineCount() ?? 0)));
}
// The pending flush request's ack while a quit waits on the renderer, so
// `app:flushDone` has somewhere to land; a stray answer outside a quit does nothing.
let flushAck: (() => void) | null = null;
// Caps `app:log` at 50 renderer lines a minute. A fresh page starts with a
// fresh allowance, so the errors of a reload after a render loop still land.
const rendererLogGate = createRateGate(50, 60_000);
let firstCrashAt = 0;

function resolveUserDataDir(): string {
  return process.env.ATELIER_USER_DATA_DIR ?? app.getPath('userData');
}

// Window bounds persistence --------------------------------------------------

interface StoredBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

const DEFAULT_BOUNDS: StoredBounds = { x: -1, y: -1, width: 1280, height: 800 };

function boundsAreOnScreen(b: StoredBounds): boolean {
  const displays = screen.getAllDisplays();
  for (const d of displays) {
    const wa = d.workArea;
    // Accept if the top-left corner lies on any display.
    if (
      b.x >= wa.x - 80 &&
      b.x <= wa.x + wa.width - 80 &&
      b.y >= wa.y - 80 &&
      b.y <= wa.y + wa.height - 80
    ) {
      return true;
    }
  }
  return false;
}

let pendingBoundsWrite: NodeJS.Timeout | null = null;
function scheduleBoundsWrite(): void {
  if (pendingBoundsWrite) clearTimeout(pendingBoundsWrite);
  pendingBoundsWrite = setTimeout(persistBoundsNow, 400);
}
function persistBoundsNow(): void {
  if (!win || win.isDestroyed() || !appState) return;
  const maximized = win.isMaximized();
  appState.set('window.maximized', maximized);
  if (!maximized) {
    const b = win.getBounds();
    appState.set<StoredBounds>('window.bounds', {
      x: b.x,
      y: b.y,
      width: b.width,
      height: b.height,
    });
  }
}

// Window creation ------------------------------------------------------------

function backgroundForTheme(): string {
  const themeMode = appState?.get<string>('theme.mode') ?? 'system';
  const dark =
    themeMode === 'dark' || (themeMode === 'system' && nativeTheme.shouldUseDarkColors);
  return dark ? '#0F0F12' : '#FAF8F2';
}

// Renderer hardening ---------------------------------------------------------
//
// The renderer's whole job is displaying documents from whatever cluster the
// user connects to, so its input is attacker-influenceable by construction.
// `nodeIntegration: false` + `contextIsolation: true` on the BrowserWindow are
// the two protections that matter most; these are the layers underneath.

/**
 * Content-Security-Policy for the renderer. Every relaxation below is one the
 * app actually needs — none is a placeholder.
 *
 * The dev policy is looser than the shipped one on purpose. Vite's dev server
 * injects an inline module preamble for React Fast Refresh and talks to itself
 * over a websocket for HMR; neither exists in a build, so the shipped policy
 * keeps `script-src` and `connect-src` closed.
 */
function contentSecurityPolicy(dev: boolean): string {
  return [
    "default-src 'self'",
    dev ? "script-src 'self' 'unsafe-inline'" : "script-src 'self'",
    dev ? "connect-src 'self' ws: http://localhost:*" : "connect-src 'self'",
    // `'unsafe-inline'` here is not laziness and a nonce would not replace it:
    // CSP nonces exempt <style> elements, never `style=""` attributes, and this
    // renderer writes inline style attributes throughout. Mantine also appends
    // a <style> element on every colour-scheme change.
    "style-src 'self' 'unsafe-inline'",
    // Self-hosted since the fonts were vendored — no third-party request.
    "font-src 'self'",
    // Vite inlines assets below its 4 KB threshold as data: URIs.
    "img-src 'self' data:",
    "object-src 'none'",
    "frame-src 'none'",
    "worker-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
  ].join('; ');
}

/**
 * Session-wide hardening, installed once before any window exists. Everything
 * here runs on the default session — the app never creates another partition.
 */
function hardenSession(): void {
  const dev = !!VITE_DEV_SERVER_URL;

  // Serve the policy as a header rather than a <meta> tag: one document, two
  // origins (the dev server over http, the build over file:), and a meta tag
  // would have to carry the looser of the two policies into the shipped app.
  session.defaultSession.webRequest.onHeadersReceived((details, callback) => {
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [contentSecurityPolicy(dev)],
      },
    });
  });

  installPermissionHandlers(session.defaultSession);
}

/**
 * Applied to every webContents via `web-contents-created`, the main window
 * included, so a window or view added later inherits the guard instead of
 * needing someone to remember to call it.
 */
function guardWebContents(wc: WebContents): void {
  // Nothing in this app opens a second window. Denying by default means a
  // window.open or a target=_blank that slipped past review cannot spawn one
  // with this app's privileges. External links go through app:openExternal,
  // which validates the protocol and hands off to the system browser.
  wc.setWindowOpenHandler(() => ({ action: 'deny' }));

  // Top-level navigation is likewise never legitimate here — the renderer is a
  // single-page app. Without this, a link click could replace the app with a
  // remote page that still holds the preload bridge.
  wc.on('will-navigate', (event, url) => {
    if (!isAppLocation(url)) {
      event.preventDefault();
      log?.warn('window', 'blocked navigation', { url });
    }
  });

  // No <webview> anywhere in the app; one would get its own renderer process.
  wc.on('will-attach-webview', (event) => event.preventDefault());
}

function createWindow(): void {
  const saved = appState?.get<StoredBounds>('window.bounds') ?? null;
  const savedMaximized = appState?.get<boolean>('window.maximized') ?? false;

  const bounds =
    saved && boundsAreOnScreen(saved)
      ? saved
      : DEFAULT_BOUNDS;

  win = new BrowserWindow({
    x: bounds.x >= 0 ? bounds.x : undefined,
    y: bounds.y >= 0 ? bounds.y : undefined,
    width: bounds.width,
    height: bounds.height,
    minWidth: 900,
    minHeight: 600,
    titleBarStyle: 'hiddenInset',
    // Centres the traffic lights in the 44px top row (W01 §16.7). macOS only:
    // what hiddenInset draws elsewhere is unconfirmed, so those options stay as they were.
    ...(process.platform === 'darwin' ? { trafficLightPosition: { x: 16, y: 15 } } : {}),
    backgroundColor: backgroundForTheme(),
    icon: APP_ICON_AVAILABLE ? APP_ICON_PATH : undefined,
    show: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      // The preload only reaches for `contextBridge` and `ipcRenderer`, both of
      // which a sandboxed preload still gets, so this costs nothing here. Keep
      // it that way: a preload that needs `fs` or `path` would have to give
      // this up, and the OS-level sandbox is worth more than the convenience.
      sandbox: true,
      webSecurity: true,
      // Blocks Cmd/Ctrl+Alt+I and programmatic openDevTools in a shipped build.
      devTools: !app.isPackaged,
      preload: path.join(MAIN_DIST, 'preload.cjs'),
    },
  });

  win.webContents.on('did-finish-load', () => needsYouFocus?.onPageLoaded());

  win.once('ready-to-show', () => {
    const w = win;
    if (!w) return;
    if (savedMaximized) w.maximize();
    // Headless-style under the e2e harness: keep the window hidden. It still
    // renders and stays Playwright-controllable; this just avoids a window
    // popping up / stealing focus on macOS during the suite.
    if (!isTestInstance) w.show();
    if (VITE_DEV_SERVER_URL) w.webContents.openDevTools({ mode: 'detach' });
  });

  // Null it on close. Without this, `win` stays a non-null but *destroyed*
  // BrowserWindow, and reading `.webContents` off one throws rather than
  // returning null — so every `win?.webContents` below is a null check that
  // cannot fire. On macOS the app outlives its window, and `nativeTheme`
  // emits on its own when the OS switches to dark mode at sunset; that read
  // became an uncaughtException, an error dialog, and `app.exit(1)`.
  win.on('closed', () => {
    win = null;
    // On macOS the app outlives its window, and the page that reported is gone.
    clearUnsavedWork();
    void liveSvc?.stopAll();
    // An import token does not outlive the window that asked for it.
    importWizardSvc?.clearPending();
  });

  // Windows: the session is ending and cannot be held back, so asking is moot.
  win.on('session-end', () => quitGate.markSystemShutdown());
  // Closing the last window quits the app off macOS (`window-all-closed`), so
  // that is where the question belongs: asked after the window is gone, a
  // Cancel would leave an app with no window to come back to. On macOS the app
  // outlives its window and closing it stops nothing.
  if (process.platform !== 'darwin') {
    const closing = win;
    win.on('close', (e) => {
      if (quitGate.check() === 'allow') return;
      e.preventDefault();
      quitGate.ask().then(
        (yes) => {
          if (yes && !closing.isDestroyed()) closing.close();
        },
        (err: unknown) => log?.error('shutdown', 'could not ask about quitting', { err: String(err) }),
      );
    });
  }
  win.on('resize', scheduleBoundsWrite);
  win.on('move', scheduleBoundsWrite);
  win.on('maximize', persistBoundsNow);
  win.on('unmaximize', persistBoundsNow);

  // A reload (or any full page load) starts a fresh renderer state. The app's
  // own route changes are hash navigations, which are same-document and keep
  // their reports.
  win.webContents.on('did-start-navigation', (details) => {
    if (!details.isMainFrame || details.isSameDocument) return;
    clearUnsavedWork();
    // The feeds went with the page (W21 §1).
    void liveSvc?.stopAll();
  });
  resetGateOnFreshPage(win.webContents, rendererLogGate);
  win.webContents.on('render-process-gone', (_evt, details) => {
    clearUnsavedWork();
    const now = Date.now();
    log?.error('window', 'render-process-gone', { reason: details.reason });
    if (firstCrashAt === 0 || now - firstCrashAt > 10_000) {
      firstCrashAt = now;
      renderCrashesInWindow = 1;
      win?.reload();
    } else {
      renderCrashesInWindow++;
      if (renderCrashesInWindow >= 2) {
        log?.error('window', 'repeated crashes — quitting');
        app.quit();
      } else {
        win?.reload();
      }
    }
  });

  // `loadURL(APP_URL)` in both cases rather than `loadFile`, so the URL the
  // window actually holds is the same string the guards compare against. With
  // `loadFile` the expected value would be re-derived, and a difference in
  // percent-encoding or path normalisation would deny every navigation.
  win.loadURL(APP_URL).catch((err: unknown) => log?.error('window', 'loadURL failed', { err: String(err) }));
}

// Platform events ------------------------------------------------------------

// Windows and Linux hand a link to the running app as the second launch's argument.
app.on('second-instance', (_event, argv) => {
  const link = linkFromArgv(argv);
  if (link !== null) {
    appLinks.receive(link);
    return;
  }
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.focus();
});

// macOS hands a link over as an event, the one that launched the app included,
// so this listener is registered before `ready`.
app.on('open-url', (event, url) => {
  event.preventDefault();
  appLinks.receive(url);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('activate', () => {
  if (BrowserWindow.getAllWindows().length === 0 && db) createWindow();
});

// Graceful shutdown ----------------------------------------------------------

function runningWork(): RunningWork {
  return {
    scripts: scriptSvc?.runningCount() ?? 0,
    shellCommands: mshellSvc?.busyCount() ?? 0,
    imports: importSvc?.runningCount() ?? 0,
    aggregations: aggSvc?.runningCount() ?? 0,
    unsavedForms: unsaved.connectionForm,
    // With "Reopen tabs on launch" on, tabs persist and nothing is lost; only
    // an explicit `false` clears them at the next launch (`applyRestoreTabsPref`).
    unsavedPipelines: appState?.get<boolean>('ui.workspace.restoreTabs') === false ? unsaved.pipelines : 0,
  };
}

async function askToQuit(message: string): Promise<boolean> {
  const options = {
    type: 'warning' as const,
    buttons: ['Cancel', 'Quit'],
    defaultId: 0,
    cancelId: 0,
    title: "Quit L'Atelier?",
    message,
    detail: describeQuitDetail(runningWork()),
  };
  const result = await (win && !win.isDestroyed()
    ? dialog.showMessageBox(win, options)
    : dialog.showMessageBox(options));
  return result.response === 1;
}

// Asks before quitting over running work, from the window's close and from
// `before-quit` alike; see `createQuitGate` for what each answer lets through.
const quitGate = createQuitGate({ counts: runningWork, confirm: askToQuit });

const beforeQuit = createBeforeQuitHandler({
  gate: quitGate,
  quit: () => app.quit(),
  shutdown: beginShutdown,
  onAskError: (err: unknown) => log?.error('shutdown', 'could not ask about quitting', { err: String(err) }),
});
app.on('before-quit', beforeQuit.handle);

function beginShutdown(): void {
  log?.info('shutdown', 'begin');

  const timeoutMs = 8_000;
  const work = runTeardown(
    [
      // First: nothing an Agent asked for may still be running, and no new call
      // starts, once the user has quit. A call cut short is answered CANCELLED
      // on purpose, flushed before its socket closes, within a short bound.
      ['stop agent server', () => agentSvc?.stop()],
      // `app.exit` below destroys the window without its unload events, so
      // the tab edits the renderer still holds back are asked for here, while
      // the database is open. Bounded: a renderer that does not answer is
      // logged and the quit goes on.
      ['flush renderer', flushRenderer],
      ['persist bounds', persistBoundsNow],
      ['dispose documents', () => docSvc?.dispose()],
      ['dispose shells', () => mshellSvc?.disposeAll()],
      ['stop live tails', () => liveSvc?.stopAll()],
      ['cancel scripts', () => scriptSvc?.cancelAll()],
      ['disconnect pool', () => pool?.disconnectAll()],
      // The writes the disconnect just cut off answer in a moment, and may have
      // landed. Bounded: the quit does not wait for one that never answers.
      [
        'record last writes',
        () => Promise.race([ipcRouter?.auditedCallsSettled(), new Promise<void>((r) => setTimeout(r, 1_000))]),
      ],
      [
        'close db',
        () => {
          if (db) closeDatabase(db);
        },
      ],
    ],
    (step, err) => log?.warn('shutdown', `error during ${step}`, { err: String(err) }),
  );

  void Promise.race([work, new Promise<void>((r) => setTimeout(r, timeoutMs))]).then(() => {
    log?.info('shutdown', 'end');
    // The icon's number must not outlive the app on a platform that keeps it. Here, not on `will-quit`: `app.exit` below emits neither `before-quit` nor `will-quit`.
    app.setBadgeCount(0);
    app.exit(0);
  });
}

// Nothing-happened safety: if something kept the promise pending forever,
// the exit timeout above still fires.

const RENDERER_FLUSH_TIMEOUT_MS = 1_500;

async function flushRenderer(): Promise<void> {
  const flush = awaitRendererFlush({
    send: () => {
      if (!win || win.isDestroyed()) return false;
      win.webContents.send(IPC_CHANNELS.appFlushRequestEvent);
      return true;
    },
    timeoutMs: RENDERER_FLUSH_TIMEOUT_MS,
  });
  flushAck = flush.ack;
  const outcome = await flush.promise;
  flushAck = null;
  if (outcome === 'timeout') {
    log?.warn('shutdown', 'renderer did not answer the flush request in time', { timeoutMs: RENDERER_FLUSH_TIMEOUT_MS });
  } else {
    log?.info('shutdown', 'renderer flush', { outcome });
  }
}

// Dev reset shortcut: Cmd/Ctrl+Shift+Alt+R (dev only) ------------------------

function registerDevResetShortcut(): void {
  // Same reason as the logger level: a NODE_ENV check never fires in a shipped
  // build, so this destructive shortcut — it empties the database — was live
  // for every user. `app.isPackaged` is the signal that is actually set.
  if (app.isPackaged) return;
  const accelerator =
    process.platform === 'darwin' ? 'Command+Shift+Alt+R' : 'Control+Shift+Alt+R';
  globalShortcut.register(accelerator, () => {
    if (!win || !db || !appState || !log) return;
    // In place on the live handle: every service, the vault and the cipher
    // keep working, and the Vite dev server (which exits with Electron)
    // stays up for the reload.
    try {
      resetDatabaseInPlace(db, log);
    } catch (err) {
      log.error('dev', 'DB reset failed', { message: String(err) });
      return;
    }
    appState.reset();
    // The preference went with the table, and a reset tells no listener.
    verboseLogging = false;
    // Shell sessions belong to the connections just deleted.
    void mshellSvc?.disposeAll();
    if (pool) {
      void pool.disconnectAll();
    }
    win.reload();
    log.info('dev', 'DB reset');
  });
}

// Last-resort crash guards --------------------------------------------------
//
// A synchronous throw inside the whenReady().then() boot body — e.g. a prepared
// statement failing against a corrupt-but-openable DB (schema_version intact but
// data tables dropped) — becomes an unhandled rejection. Under Node's default
// policy that kills the process with exit code 1 and NO dialog, strictly worse
// than the guarded DB-open path which shows a helpful message. Registering these
// handlers both stops the silent death and surfaces a dialog before exiting.
function reportFatalAndExit(kind: string, err: unknown): void {
  const message = err instanceof Error ? (err.stack ?? err.message) : String(err);
  log?.error('fatal', kind, { message });
  try {
    dialog.showErrorBox("L'Atelier encountered a fatal error", `${kind}\n\n${message}`);
  } catch {
    // dialog can be unavailable before the app is ready; the log line is the
    // durable record either way.
  }
  app.exit(1);
}

process.on('uncaughtException', (err) => reportFatalAndExit('Uncaught exception', err));
process.on('unhandledRejection', (reason) => reportFatalAndExit('Unhandled rejection', reason));

// Column key loss -------------------------------------------------------------

/**
 * Loads the column key, asking the user what to do when the keychain will not
 * unwrap it. Never generates a replacement on its own: that would orphan every
 * sealed cell without a word. Null means the user chose to quit.
 */
function loadColumnKey(database: Database, crypto: SafeStorageLike, logger: Logger): LoadedColumnKeys | null {
  try {
    return loadOrCreateColumnKeys(database, crypto, logger);
  } catch (err) {
    if (!(err instanceof AppError && err.code === 'COLUMN_KEY_UNREADABLE')) throw err;
    logger.error('boot', 'column key unreadable', { message: err.message, details: err.details });
  }
  const copy = columnKeyDialogCopy(crypto.isEncryptionAvailable(), process.platform);
  // Quit is the default and the cancel answer: Reset destroys data.
  const choice = dialog.showMessageBoxSync({
    type: 'error',
    buttons: ['Quit', 'Reset protected data'],
    defaultId: 0,
    cancelId: 0,
    title: "L'Atelier can't read its data key",
    message: copy.message,
    detail: copy.detail,
  });
  if (choice !== 1) {
    logger.info('boot', 'quit at the column key dialog', { kind: copy.kind });
    return null;
  }
  resetProtectedData(database, logger);
  logger.warn('boot', 'protected data reset after an unreadable column key');
  return loadOrCreateColumnKeys(database, crypto, logger);
}

// Boot sequence --------------------------------------------------------------

app.whenReady().then(() => {
  if (isSecondInstance) return;
  const userDataDir = resolveUserDataDir();
  // `app.isPackaged` rather than NODE_ENV: nothing in the build sets NODE_ENV,
  // and Electron does not set it for a packaged app, so a NODE_ENV test reads
  // as "development" in every shipped build. `isPackaged` cannot be omitted.
  log = createLogger(userDataDir, { level: () => logLevel(app.isPackaged, verboseLogging) });
  log.info('boot', 'starting', { userDataDir, platform: process.platform });
  // macOS and Linux: the system is shutting down or restarting. Asking would
  // only hold it up (or be answered by nobody), so quit without the prompt.
  powerMonitor.on('shutdown', () => quitGate.markSystemShutdown());

  // Security posture first: nothing may create a webContents before these are
  // in place. The listener also fires for the main window.
  hardenSession();
  app.on('web-contents-created', (_e, wc) => guardWebContents(wc));
  // The default menu carries View > Toggle Developer Tools and Reload. Dev
  // keeps it; a packaged build gets a role-based menu without a View menu.
  if (app.isPackaged) {
    Menu.setApplicationMenu(
      Menu.buildFromTemplate(buildAppMenuTemplate(process.platform === 'darwin', app.name, (command) =>
        win && !win.isDestroyed() && !win.webContents.isDestroyed()
          ? win.webContents.send(IPC_CHANNELS.appMenuCommandEvent, command)
          : undefined,
      )),
    );
  }

  // 1. DB + migrations
  let migrated = false;
  try {
    dbFilename = adoptLegacyDatabase(userDataDir, log);
    db = openDatabase({
      userDataDir,
      filename: dbFilename,
      log,
      appVersion: app.getVersion(),
      onMigrated: () => {
        migrated = true;
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    log.error('boot', 'db open failed', { message });
    dialog.showErrorBox("L'Atelier failed to start", openFailureText(err, userDataDir, dbFilename));
    app.exit(1);
    return;
  }

  // 2. Repos
  appState = new AppStateService(new AppStateRepo(db));
  verboseLogging = appState.get(VERBOSE_LOGGING_KEY) === true;
  appState.subscribe(VERBOSE_LOGGING_KEY, (on) => {
    verboseLogging = on === true;
    log?.info('log', verboseLogging ? 'verbose logging on' : 'verbose logging off');
  });

  // Re-broadcast theme on OS theme change so 'system' mode tracks live.
  nativeTheme.on('updated', () => {
    if (!appState) return;
    const mode = appState.get<'light' | 'dark' | 'system'>('theme.mode') ?? 'system';
    if (mode !== 'system') return;
    const wc = win?.webContents;
    if (wc && !wc.isDestroyed()) {
      wc.send(IPC_CHANNELS.prefsThemeEvent, mode);
    }
  });

  // 3. Secrets
  const appStateRef = appState;
  const vaultCrypto = vaultSafeStorage(safeStorage, process.platform);
  vault = new SecretsVault(
    db,
    vaultCrypto,
    {
      getAllowPlaintext: () =>
        appStateRef.get<boolean>(PLAINTEXT_FALLBACK_KEY) === true,
    },
  );

  // 3b. Column encryption: the key is unwrapped by the same keychain gate, and
  // plaintext left by an older version is sealed before any repo reads it.
  const columnKey = loadColumnKey(db, vaultCrypto, log);
  if (!columnKey) {
    app.exit(0);
    return;
  }
  const cipher = new ColumnCipher(columnKey.keys);
  encryptLegacyRows(db, cipher, log);

  // 4. Connection repo + Mongo pool
  const connRepo = new ConnectionRepo(db);
  pool = new MongoPool({
    repo: connectionReader(connRepo, vault),
    vault,
    log,
    debugDriverEvents: process.env.ATELIER_DEBUG_DRIVER === '1',
  });
  const connSvc = new ConnectionService({ repo: connRepo, vault, pool });
  // Main owns both dialogs, so the picked path never travels to the renderer.
  const jsonFilters = [
    { name: 'JSON', extensions: ['json'] },
    { name: 'All files', extensions: ['*'] },
  ];
  const transferDialogs: ConnectionExportDialogs = {
    savePath: async (defaultName) => {
      const options = { defaultPath: defaultName, filters: jsonFilters };
      const result = await (win
        ? dialog.showSaveDialog(win, options)
        : dialog.showSaveDialog(options));
      return result.canceled || !result.filePath ? null : result.filePath;
    },
    openPath: async () => {
      const options = { properties: ['openFile' as const], filters: jsonFilters };
      const result = await (win
        ? dialog.showOpenDialog(win, options)
        : dialog.showOpenDialog(options));
      return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0]!;
    },
  };
  connExportSvc = new ConnectionExportService({
    conns: connSvc,
    vault,
    dialogs: transferDialogs,
  });
  importWizardSvc = new ImportWizardService({
    conns: connSvc,
    vault,
    log: log ?? undefined,
    dialogs: transferDialogs,
  });

  // 5. IPC router + channels
  // Every channel goes through the sender guard. The window is created after
  // this point, so the trusted frame is read through a closure rather than
  // captured — and it is re-read per message, which is what keeps it correct
  // across a reload.
  const auditRepo = new AuditRepo(db, cipher, log);
  const auditSvc = new AuditService(auditRepo, pool, new UndoStore(), log);
  // Agent Access (X27). The switch is main-only; the server starts here when it
  // is already on and follows `AGENT_ACCESS_KEY` from then on.
  const agentReadLogRepo = new AgentReadLogRepo(db, cipher, log);
  const agentSessionRepo = new AgentSessionRepo(db, cipher, log);
  const bridgeInstaller = new BridgeInstaller({
    sourcePath: bundledBridgePath({
      platform: process.platform,
      arch: process.arch,
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appRoot: process.env.APP_ROOT ?? '',
    }),
    installedPath: installedBridgePath({
      platform: process.platform,
      userData: userDataDir,
      testInstance: process.env.ATELIER_USER_DATA_DIR !== undefined,
      env: process.env,
      homedir: os.homedir(),
    }),
    log,
  });
  // Before Agent Access: the relation tools read the same rules the user's editor does (X27 §16.7).
  const refsRepo = new ReferenceRulesRepo(db);
  const refsSvc = new ReferenceRulesService(refsRepo, pool);
  // Notes (X31): one service every surface reads through, and the Agent tools reuse it. It reads
  // `connections.family_id` itself, so it needs neither the Family repo (built below) nor the pool.
  const notesRepo = new NotesRepo(db, cipher, log);
  const notesSvc = new NotesService({
    repo: notesRepo,
    emit: (event) => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.notesChangedEvent, event);
      // A Note changing can make a Note Proposal's line obsolete, which leaves the badge.
      needsYou.refresh();
    },
  });
  // The dock badge and the OS notification for what Needs you (X30 §8): fed by the two emitters below.
  const needsYou = new NeedsYouNotifier({
    setBadgeCount: (count) => app.setBadgeCount(count),
    notify: ({ title, body }, onClick) => {
      if (!Notification.isSupported()) return;
      const notification = new Notification({ title, body });
      liveNotifications.add(notification);
      const release = () => void liveNotifications.delete(notification);
      notification.on('click', () => {
        release();
        onClick();
      });
      notification.on('close', release);
      notification.on('failed', release);
      notification.show();
    },
    isFocused: () => win !== null && !win.isDestroyed() && win.isFocused(),
    notifyEnabled: () => appState?.get<boolean>(NOTIFY_OUTSIDE_WINDOW_KEY) === true,
    // Read at call time: both services are built below, and nothing calls these before they are.
    requests: () => agentSvc?.openConnectionRequests() ?? [],
    queries: () => agentSvc?.openQueryRequests() ?? [],
    proposals: () => readAllOpen((q) => agentProposalSvc.list({ status: 'open', ...q })),
    noteProposals: () => agentNoteProposalSvc.list({ status: 'open' }),
    onClick: () => needsYouFocus?.request(),
    log,
    platform: process.platform,
  });
  needsYouFocus = new NeedsYouFocus({
    window: () =>
      win === null
        ? null
        : {
            isDestroyed: () => win?.isDestroyed() ?? true,
            isMinimized: () => win?.isMinimized() ?? false,
            isLoading: () => win?.webContents.isLoading() ?? false,
            restore: () => win?.restore(),
            show: () => win?.show(),
            focus: () => win?.focus(),
            sendFocusRequest: () => win?.webContents.send(IPC_CHANNELS.agentAccessFocusNeedsYouEvent),
          },
    createWindow,
  });
  // Agent Proposals (X28): the tools file them, the user's click accepts one through `refsSvc`.
  const agentProposalRepo = new AgentProposalRepo(db, cipher, log);
  const agentProposalSvc = new AgentProposalService({
    repo: agentProposalRepo,
    refs: refsSvc,
    rulesRepo: refsRepo,
    connections: connRepo,
    pool,
    appState,
    log,
    emit: (event) => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.agentProposalsChangedEvent, event);
      needsYou.refresh();
    },
  });
  // One token repository for Agent Access and the Note Proposals, which read "Save Notes without asking" from it.
  const agentTokenRepo = new AgentTokenRepo(db);
  // Note Proposals (X31 §5.4): `submit_notes` files them, the user's click decides one through `notesSvc`.
  const agentNoteProposalRepo = new AgentNoteProposalRepo(db, cipher, log);
  const agentNoteProposalSvc = new AgentNoteProposalService({
    repo: agentNoteProposalRepo,
    notes: notesSvc,
    notesRepo,
    tokenRepo: agentTokenRepo,
    connections: connRepo,
    emit: (event) => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.agentNoteProposalsChangedEvent, event);
      needsYou.refresh();
    },
  });
  agentSvc = new AgentAccessService({
    appVersion: app.getVersion(),
    appState,
    tokenRepo: agentTokenRepo,
    readLogRepo: agentReadLogRepo,
    sessionRepo: agentSessionRepo,
    connRepo,
    pool,
    userData: userDataDir,
    log,
    bridge: bridgeInstaller,
    platform: process.platform,
    homedir: os.homedir(),
    dialogs: {
      // The same window-or-none pattern as the quit question: a dialog that is
      // main's own, which a compromised renderer cannot answer or skip.
      showMessageBox: (options) =>
        win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options),
      writeClipboard: (text) => clipboard.writeText(text),
      readClipboard: () => clipboard.readText(),
      clearClipboard: () => clipboard.clear(),
    },
    refs: refsSvc,
    notes: notesSvc,
    proposals: agentProposalSvc,
    noteProposals: agentNoteProposalSvc,
    openLink: (link) => appLinks.receive(link),
    countUnreviewedNotes: (tokenId) => notesRepo.countUnreviewedByToken(tokenId),
    // The state holds no token; the renderer learns of every change from here.
    emit: (state) => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.agentAccessStateEvent, state);
      needsYou.refresh();
    },
    // One summary per new Agent Read Log row; never the request.
    emitCall: (row) => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.agentAccessCallEvent, row);
    },
  });
  agentSvc.init();
  // Learns what is already open, so nothing present at launch notifies, and sets the badge.
  needsYou.refresh();
  const router = createRouter(
    ipcMain,
    senderCheck(() => win?.webContents.mainFrame ?? null, isAppLocation),
    log,
    auditSvc,
    () => verboseLogging,
  );
  ipcRouter = router;
  const savedRepo = new SavedQueryRepo(db, cipher, log);
  const savedSvc = new SavedQueryService(savedRepo);
  // Workspace tabs; opening a saved pipeline reads its stored stages.
  const tabsRepo = new WorkspaceTabRepo(db, cipher, log);
  tabsSvc = new WorkspaceStateService(tabsRepo, savedSvc, log);
  applyRestoreTabsPref(appState, tabsSvc);

  const recentRepo = new RecentQueryRepo(db, cipher, log);
  const recentSvc = new RecentQueryService(recentRepo, log);
  const recentFieldValueRepo = new RecentFieldValueRepo(db, cipher, log);
  const recentFieldValueSvc = new RecentFieldValueService(recentFieldValueRepo);
  const prefs = appState;
  const queryTimeoutMs = () => queryTimeLimitMs(prefs.get(QUERY_TIME_LIMIT_KEY));
  const querySvc = new QueryService(pool, recentSvc, DEFAULT_EXPORT_CAP, log, { queryTimeoutMs });
  docSvc = new DocumentService(pool, { log });
  aggSvc = new AggregationService(pool, recentSvc, log, queryTimeoutMs);
  const metaSvc = new MetaService(pool, log);
  const indexSvc = new IndexService(pool);
  const collectionAdminSvc = new CollectionAdminService(pool);
  const userSvc = new UserService(pool);
  const monitorSvc = new MonitorService(pool, log);
  const checkpointDb = db;
  const checkpointLog = log;
  const maintenance = new MaintenanceService({
    recentRepo,
    recentFieldValueRepo,
    auditRepo,
    agentReadLogRepo,
    agentSessionRepo,
    agentProposalRepo,
    agentNoteProposalRepo,
    checkpoint: () => {
      if (!truncateWal(checkpointDb)) checkpointLog.warn('maintenance', 'wal checkpoint was blocked');
    },
  });
  maintenance.runIfNeeded(appState);

  const diagnostic = new DiagnosticService({
    userDataDir,
    connRepo,
    secretsStatus: () => ({
      encryptionAvailable: vaultCrypto.isEncryptionAvailable(),
      backend: selectedBackend(safeStorage, process.platform),
      columnKeyProtected: columnKey.protected,
    }),
  });

  const pickedCredentialPaths = createPickedCredentialPaths();
  registerConnChannels(router, connSvc, pickedCredentialPaths);
  registerConnExportChannels(router, connExportSvc);
  registerConnImportChannels(router, importWizardSvc);
  // Filled by the open dialog, read by the data channels: the only files an
  // import may read are ones the user picked in main's own dialog.
  const pickedImports = new Set<string>();
  registerAppChannels(
    router, () => win, pickedImports, pickedCredentialPaths, diagnostic, unsaved, () => flushAck?.(),
    { log, gate: rendererLogGate },
  );
  registerAppLinkChannels(router, appLinks);
  registerMongoChannels(router, pool, () => win?.webContents ?? null);
  registerMetaChannels(router, metaSvc);
  registerIndexChannels(router, indexSvc);
  registerCollectionAdminChannels(router, collectionAdminSvc);
  registerUserChannels(router, userSvc);
  registerAdminChannels(router, monitorSvc);
  registerPrefsChannels(router, appState, () => win?.webContents ?? null);
  // The renderer cannot write this switch through prefs:set; this dialog is
  // the only way to turn it on, and a compromised renderer cannot answer it.
  registerSecretsChannels(router, appState, async () => {
    const options = {
      type: 'warning' as const,
      buttons: ['Cancel', 'Store unencrypted'],
      defaultId: 0,
      cancelId: 0,
      title: 'Store passwords unencrypted?',
      message: 'Store connection passwords without encryption?',
      detail:
        'No OS keychain is available. Passwords you save will be written to disk as plain text, readable by anyone or anything that can read your user data folder.',
    };
    const result = await (win
      ? dialog.showMessageBox(win, options)
      : dialog.showMessageBox(options));
    return result.response === 1;
  }, () => ({ columnKeyProtected: columnKey.protected }));
  registerAgentAccessChannels(router, agentSvc);
  registerAgentProposalsChannels(router, agentProposalSvc);
  registerAgentNoteProposalsChannels(router, agentNoteProposalSvc);
  registerTabsChannels(router, tabsSvc);
  // Same window-lookup + `saveFilters` pattern as `app.ts`'s `saveFile`,
  // kept as a closure here rather than an import into query.ts so that file
  // never needs `electron` itself (mirrors app.ts's own `dialog` usage).
  registerQueryChannels(router, querySvc, async (defaultName) => {
    const result = await (win
      ? dialog.showSaveDialog(win, { defaultPath: defaultName, filters: saveFilters(defaultName) })
      : dialog.showSaveDialog({ defaultPath: defaultName, filters: saveFilters(defaultName) }));
    return result.canceled || !result.filePath ? null : result.filePath;
  });
  registerDocChannels(router, docSvc);
  registerSavedChannels(router, savedSvc);
  registerRecentChannels(router, recentSvc, recentFieldValueSvc);
  registerAuditChannels(router, auditSvc);
  importSvc = new ImportService(pool, { emit: makeDataEmitter(() => win?.webContents ?? null) });
  registerDataChannels(
    router,
    importSvc,
    pickedImports,
  );
  registerAggChannels(router, aggSvc);
  registerDocsChannels(router);

  // One spawner for both: scripts and shell sessions fork the same bundled entry.
  const runnerSpawner = createUtilityProcessSpawner(path.join(MAIN_DIST, 'script-runner.cjs'));
  mshellSvc = new ShellService({
    pool,
    spawner: runnerSpawner,
    emit: makeMshellEmitter(() => win?.webContents ?? null),
    log,
  });
  registerMshellChannels(router, mshellSvc);

  liveSvc = new LiveTailService({ pool, emit: makeLiveEmitter(() => win?.webContents ?? null), log });
  registerLiveChannels(router, liveSvc);

  scriptSvc = new ScriptService({
    pool,
    spawner: runnerSpawner,
    logger: log,
  });
  registerScriptChannels(router, scriptSvc);

  registerRefsChannels(router, refsSvc);
  registerNotesChannels(router, notesSvc);

  const familyRepo = new FamilyRepo(db);
  const rowSummaryRepo = new RowSummaryRepo(db);
  registerFamiliesChannels(router, new FamilyService(familyRepo, refsRepo, rowSummaryRepo, notesSvc));
  registerFamilyExportChannels(
    router,
    new FamilyExportService({
      families: familyRepo,
      rules: refsRepo,
      summaries: rowSummaryRepo,
      notes: notesSvc,
      log: log ?? undefined,
      dialogs: {
        savePath: async (defaultName, message) => {
          const options = {
            defaultPath: defaultName,
            message,
            filters: [{ name: 'Family export', extensions: ['json'] }],
          };
          const result = await (win
            ? dialog.showSaveDialog(win, options)
            : dialog.showSaveDialog(options));
          return result.canceled || !result.filePath ? null : result.filePath;
        },
        openPath: transferDialogs.openPath,
      },
    }),
  );
  registerRowSummaryChannels(router, new RowSummaryService(rowSummaryRepo, familyRepo));

  const updateLog = log;
  const updateSvc = new UpdateService(
    () => loadUpdater(updateLog),
    updateLog,
    (state) => {
      if (win && !win.isDestroyed()) win.webContents.send(IPC_CHANNELS.updatesStateEvent, state);
    },
    shouldCheckForUpdates({
      isPackaged: app.isPackaged,
      userDataOverride: process.env.ATELIER_USER_DATA_DIR,
      platform: process.platform,
    }),
    quitGate,
    { platform: process.platform },
  );
  registerUpdatesChannels(router, updateSvc);
  // `will-quit` rather than `before-quit`: a quit the user cancels at the
  // running-work question fires `before-quit` and the app keeps running, and
  // it must keep re-checking.
  app.once('will-quit', () => updateSvc.stop());

  // 6. Window
  if (registerAppLinkScheme(app, isTestInstance) === 'failed') {
    log.warn('app-link', 'could not register the latelier:// scheme');
  }
  // A cold start on Windows and Linux carries its link as an argument.
  const launchLink = linkFromArgv(process.argv);
  if (launchLink !== null) appLinks.receive(launchLink);
  appLinksReady = true;
  createWindow();
  // Off the critical path: start() never rejects.
  void updateSvc.start().then(() => updateSvc.startPeriodic());

  // 7. Dev niceties
  registerDevResetShortcut();

  log.info('boot', 'ready');
  // Only now, and not on the boot that migrated: the copies are the way back
  // until the migrated data has carried a whole boot.
  if (!migrated) removeMigrationCopies(db, userDataDir, log);
}).catch((err: unknown) => reportFatalAndExit('Boot failed', err));
