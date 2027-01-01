import { contextBridge, ipcRenderer } from 'electron';
import {
  IPC_CHANNELS,
  type ChannelIn,
  type ChannelOut,
  type Envelope,
  type InvokeChannel,
  type IpcApi,
  type MenuCommand,
} from '@shared/ipc';
import type {
  AggResult,
  AggResultWire,
  DataImportProgressEvent,
  FindResult,
  FindResultWire,
  LiveBatch,
  ShellOutputEvent,
} from '@shared/types';

function invoke<T>(channel: string, payload?: unknown): Promise<Envelope<T>> {
  return ipcRenderer.invoke(channel, payload) as Promise<Envelope<T>>;
}

// Typed against the channel's wire signature, so a binding that sends or
// expects something other than what `ChannelSig` records fails to compile.
async function call<C extends InvokeChannel>(
  channel: C,
  ...payload: undefined extends ChannelIn<C> ? [ChannelIn<C>?] : [ChannelIn<C>]
): Promise<ChannelOut<C>> {
  const env = await invoke<ChannelOut<C>>(channel, payload[0]);
  if (!env.ok) throw env.error;
  return env.data;
}

// Find/aggregate results cross the wire as a JSON string and are parsed once
// here at the preload boundary. Avoids structured-cloning every nested EJSON
// sentinel object across the IPC.
function parseFindResult(wire: FindResultWire): FindResult {
  return {
    documents: JSON.parse(wire.documentsJson) as unknown[],
    durationMs: wire.durationMs,
    hasMore: wire.hasMore,
  };
}

function parseAggResult<T extends AggResultWire>(
  wire: T,
): Omit<T, 'rowsJson'> & { rows: unknown[] } {
  const { rowsJson, ...rest } = wire;
  return { ...rest, rows: JSON.parse(rowsJson) as unknown[] };
}

const api: IpcApi = {
  conn: {
    list: () => call(IPC_CHANNELS.connList),
    get: (id) => call(IPC_CHANNELS.connGet, { id }),
    getUri: (id) => call(IPC_CHANNELS.connGetUri, { id }),
    create: (input) => call(IPC_CHANNELS.connCreate, input),
    update: (id, patch) => call(IPC_CHANNELS.connUpdate, { id, patch }),
    delete: (id) => call(IPC_CHANNELS.connDelete, { id }),
    touchUsed: (id) => call(IPC_CHANNELS.connTouchUsed, { id }),
    parseUri: (uri) => call(IPC_CHANNELS.connParseUri, { uri }),
    test: (input) => call(IPC_CHANNELS.connTest, input),
    export: (input) => call(IPC_CHANNELS.connExport, input),
    importOpen: () => call(IPC_CHANNELS.connImportOpen, {}),
    importMap: (input) => call(IPC_CHANNELS.connImportMap, input),
    importUris: (uris) => call(IPC_CHANNELS.connImportUris, { uris }),
    importCommit: (input) => call(IPC_CHANNELS.connImportCommit, input),
  },

  app: {
    pickFile: (purpose) => call(IPC_CHANNELS.appPickFile, purpose),
    openExternal: (url) => call(IPC_CHANNELS.appOpenExternal, url),
    getInfo: () => call(IPC_CHANNELS.appGetInfo, {}),
    saveFile: (input) => call(IPC_CHANNELS.appSaveFile, input),
    diagnosticBundle: () => call(IPC_CHANNELS.appDiagnosticBundle, {}),
    setUnsavedWork: (input) => call(IPC_CHANNELS.appSetUnsavedWork, input),
    onMenuCommand: (cb) => {
      const listener = (_evt: unknown, command: unknown) => cb(command as MenuCommand);
      ipcRenderer.on(IPC_CHANNELS.appMenuCommandEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.appMenuCommandEvent, listener);
    },
    onFlushRequest: (cb) => {
      const listener = () => cb();
      ipcRenderer.on(IPC_CHANNELS.appFlushRequestEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.appFlushRequestEvent, listener);
    },
    flushDone: () => call(IPC_CHANNELS.appFlushDone, {}),
    onOpenLink: (cb) => {
      const listener = () => cb();
      ipcRenderer.on(IPC_CHANNELS.appOpenLinkEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.appOpenLinkEvent, listener);
    },
    takePendingLink: () => call(IPC_CHANNELS.appTakePendingLink, {}),
    log: (input) => call(IPC_CHANNELS.appLog, input),
  },

  updates: {
    getState: () => call(IPC_CHANNELS.updatesGetState, {}),
    check: () => call(IPC_CHANNELS.updatesCheck, {}),
    restart: () => call(IPC_CHANNELS.updatesRestart, {}),
    onState: (cb) => {
      const listener = (_evt: unknown, state: unknown) => cb(state as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.updatesStateEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.updatesStateEvent, listener);
    },
  },

  docs: {
    openExternal: (input) => call(IPC_CHANNELS.docsOpenExternal, input),
  },

  mongo: {
    connect: (id) => call(IPC_CHANNELS.mongoConnect, { id }),
    disconnect: (id) => call(IPC_CHANNELS.mongoDisconnect, { id }),
    status: (id) => call(IPC_CHANNELS.mongoStatus, { id }),
    ping: (id) => call(IPC_CHANNELS.mongoPing, { id }),
    serverInfo: (id) => call(IPC_CHANNELS.mongoServerInfo, { id }),
    onStatus: (cb) => {
      const listener = (_evt: unknown, runtime: unknown) =>
        cb(runtime as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.mongoStatusEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.mongoStatusEvent, listener);
    },
  },

  meta: {
    listDatabases: (input) => call(IPC_CHANNELS.metaListDatabases, input),
    listCollections: (input) => call(IPC_CHANNELS.metaListCollections, input),
    sampleSchema: (input) => call(IPC_CHANNELS.metaSampleSchema, input),
    collectionDetails: (input) => call(IPC_CHANNELS.metaCollectionDetails, input),
  },

  index: {
    list: (input) => call(IPC_CHANNELS.indexList, input),
    create: (input) => call(IPC_CHANNELS.indexCreate, input),
    drop: (input) => call(IPC_CHANNELS.indexDrop, input),
  },

  collection: {
    create: (input) => call(IPC_CHANNELS.collectionCreate, input),
    drop: (input) => call(IPC_CHANNELS.collectionDrop, input),
    rename: (input) => call(IPC_CHANNELS.collectionRename, input),
    modify: (input) => call(IPC_CHANNELS.collectionModify, input),
  },

  database: {
    drop: (input) => call(IPC_CHANNELS.databaseDrop, input),
  },

  user: {
    list: (input) => call(IPC_CHANNELS.userList, input),
    get: (input) => call(IPC_CHANNELS.userGet, input),
    create: (input) => call(IPC_CHANNELS.userCreate, input),
    update: (input) => call(IPC_CHANNELS.userUpdate, input),
    drop: (input) => call(IPC_CHANNELS.userDrop, input),
  },

  role: {
    list: (input) => call(IPC_CHANNELS.roleList, input),
    create: (input) => call(IPC_CHANNELS.roleCreate, input),
    update: (input) => call(IPC_CHANNELS.roleUpdate, input),
    drop: (input) => call(IPC_CHANNELS.roleDrop, input),
  },

  admin: {
    currentOp: (input) => call(IPC_CHANNELS.adminCurrentOp, input),
    killOp: (input) => call(IPC_CHANNELS.adminKillOp, input),
    profileStatus: (input) => call(IPC_CHANNELS.adminProfileStatus, input),
    setProfileLevel: (input) => call(IPC_CHANNELS.adminSetProfileLevel, input),
    profileTail: (input) => call(IPC_CHANNELS.adminProfileTail, input),
  },

  prefs: {
    // A pref's value type is the caller's choice; main stores and returns JSON.
    get: <T>(key: string) => call(IPC_CHANNELS.prefsGet, { key }) as Promise<T | null>,
    set: <T>(key: string, value: T) => call(IPC_CHANNELS.prefsSet, { key, value }) as Promise<T>,
    getTheme: () => call(IPC_CHANNELS.prefsGetTheme),
    setTheme: (mode) => call(IPC_CHANNELS.prefsSetTheme, { mode }),
    onThemeChanged: (cb) => {
      const listener = (_evt: unknown, mode: unknown) => cb(mode as 'light' | 'dark' | 'system');
      ipcRenderer.on(IPC_CHANNELS.prefsThemeEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.prefsThemeEvent, listener);
    },
  },

  agentAccess: {
    getState: () => call(IPC_CHANNELS.agentAccessGetState, {}),
    requestEnable: () => call(IPC_CHANNELS.agentAccessRequestEnable, {}),
    disable: () => call(IPC_CHANNELS.agentAccessDisable, {}),
    setShared: (input) => call(IPC_CHANNELS.agentAccessSetShared, input),
    revokeToken: (input) => call(IPC_CHANNELS.agentAccessRevokeToken, input),
    removeBridge: () => call(IPC_CHANNELS.agentAccessRemoveBridge, {}),
    installBridge: () => call(IPC_CHANNELS.agentAccessInstallBridge, {}),
    onFocusNeedsYou: (cb) => {
      const listener = () => cb();
      ipcRenderer.on(IPC_CHANNELS.agentAccessFocusNeedsYouEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentAccessFocusNeedsYouEvent, listener);
    },
    onState: (cb) => {
      const listener = (_evt: unknown, state: unknown) => cb(state as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.agentAccessStateEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentAccessStateEvent, listener);
    },
    listCalls: (input) => call(IPC_CHANNELS.agentAccessListCalls, input),
    listCallFacets: () => call(IPC_CHANNELS.agentAccessListCallFacets, {}),
    listSessions: (input) => call(IPC_CHANNELS.agentAccessListSessions, input),
    getSession: (input) => call(IPC_CHANNELS.agentAccessGetSession, input),
    sessionReached: (input) => call(IPC_CHANNELS.agentAccessSessionReached, input),
    clearSessions: (input) => call(IPC_CHANNELS.agentAccessClearSessions, input),
    endSession: (input) => call(IPC_CHANNELS.agentAccessEndSession, input),
    onCall: (cb) => {
      const listener = (_evt: unknown, row: unknown) => cb(row as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.agentAccessCallEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentAccessCallEvent, listener);
    },
    dismissRequest: (input) => call(IPC_CHANNELS.agentAccessDismissRequest, input),
    openQueryRequest: (input) => call(IPC_CHANNELS.agentAccessOpenQueryRequest, input),
    declineQueryRequest: (input) => call(IPC_CHANNELS.agentAccessDeclineQueryRequest, input),
    connectClient: (input) => call(IPC_CHANNELS.agentAccessConnectClient, input),
    copySetup: (input) => call(IPC_CHANNELS.agentAccessCopySetup, input),
    renameToken: (input) => call(IPC_CHANNELS.agentAccessRenameToken, input),
    setNoteTrust: (input) => call(IPC_CHANNELS.agentAccessSetNoteTrust, input),
  },

  agentProposals: {
    list: (input) => call(IPC_CHANNELS.agentProposalsList, input),
    check: (input) => call(IPC_CHANNELS.agentProposalsCheck, input),
    accept: (input) => call(IPC_CHANNELS.agentProposalsAccept, input),
    later: (input) => call(IPC_CHANNELS.agentProposalsLater, input),
    reopen: (input) => call(IPC_CHANNELS.agentProposalsReopen, input),
    decline: (input) => call(IPC_CHANNELS.agentProposalsDecline, input),
    onChanged: (cb) => {
      const listener = (_evt: unknown, event: unknown) => cb(event as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.agentProposalsChangedEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentProposalsChangedEvent, listener);
    },
  },

  agentNoteProposals: {
    list: (input) => call(IPC_CHANNELS.agentNoteProposalsList, input),
    decide: (input) => call(IPC_CHANNELS.agentNoteProposalsDecide, input),
    later: (input) => call(IPC_CHANNELS.agentNoteProposalsLater, input),
    reopen: (input) => call(IPC_CHANNELS.agentNoteProposalsReopen, input),
    onChanged: (cb) => {
      const listener = (_evt: unknown, event: unknown) => cb(event as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.agentNoteProposalsChangedEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.agentNoteProposalsChangedEvent, listener);
    },
  },

  secrets: {
    setPlaintextFallback: (enabled) =>
      call(IPC_CHANNELS.secretsSetPlaintextFallback, { enabled }),
    status: () => call(IPC_CHANNELS.secretsStatus),
  },

  query: {
    find: async (input) => parseFindResult(
      await call(IPC_CHANNELS.queryFind, input),
    ),
    count: (input) => call(IPC_CHANNELS.queryCount, input),
    findOne: (input) => call(IPC_CHANNELS.queryFindOne, input),
    explain: (input) => call(IPC_CHANNELS.queryExplain, input),
    cancel: (input) => call(IPC_CHANNELS.queryCancel, input),
    export: (input) => call(IPC_CHANNELS.queryExport, input),
  },

  doc: {
    insert: (input) => call(IPC_CHANNELS.docInsert, input),
    insertMany: (input) => call(IPC_CHANNELS.docInsertMany, input),
    updateOne: (input) => call(IPC_CHANNELS.docUpdateOne, input),
    deleteOne: (input) => call(IPC_CHANNELS.docDeleteOne, input),
    confirmDeleteMany: (input) => call(IPC_CHANNELS.docConfirmDeleteMany, input),
    deleteMany: (input) => call(IPC_CHANNELS.docDeleteMany, input),
    confirmUpdateMany: (input) => call(IPC_CHANNELS.docConfirmUpdateMany, input),
    updateMany: (input) => call(IPC_CHANNELS.docUpdateMany, input),
  },

  saved: {
    list: (input) => call(IPC_CHANNELS.savedList, input),
    get: (input) => call(IPC_CHANNELS.savedGet, input),
    create: (input) => call(IPC_CHANNELS.savedCreate, input),
    update: (input) => call(IPC_CHANNELS.savedUpdate, input),
    delete: (input) => call(IPC_CHANNELS.savedDelete, input),
    duplicate: (input) => call(IPC_CHANNELS.savedDuplicate, input),
  },

  data: {
    import: (input) => call(IPC_CHANNELS.dataImport, input),
    previewCsv: (input) => call(IPC_CHANNELS.dataPreviewCsv, input),
    cancelImport: (input) => call(IPC_CHANNELS.dataCancelImport, input),
    onImportProgress: (cb) => {
      const listener = (_evt: unknown, payload: unknown) => cb(payload as DataImportProgressEvent);
      ipcRenderer.on(IPC_CHANNELS.dataImportProgressEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.dataImportProgressEvent, listener);
    },
  },

  audit: {
    list: (input) => call(IPC_CHANNELS.auditList, input),
    undo: (input) => call(IPC_CHANNELS.auditUndo, input),
  },
  recent: {
    list: (input) => call(IPC_CHANNELS.recentList, input),
    get: (input) => call(IPC_CHANNELS.recentGet, input),
    clear: (input) => call(IPC_CHANNELS.recentClear, input),
    valuesForField: (input) => call(IPC_CHANNELS.recentValuesForField, input),
    recordFieldValues: (input) => call(IPC_CHANNELS.recentRecordFieldValues, input),
    clearFieldValues: () => call(IPC_CHANNELS.recentClearFieldValues, {}),
  },

  agg: {
    run: async (input): Promise<AggResult> => parseAggResult(
      await call(IPC_CHANNELS.aggRun, input),
    ),
    previewUpToStage: (input) => call(IPC_CHANNELS.aggPreviewUpToStage, input),
    cancel: (input) => call(IPC_CHANNELS.aggCancel, input),
    runAndSave: async (input) => parseAggResult(
      await call(IPC_CHANNELS.aggRunAndSave, input),
    ),
    explain: (input) => call(IPC_CHANNELS.aggExplain, input),
  },

  refs: {
    list: (input) => call(IPC_CHANNELS.refsList, input),
    get: (input) => call(IPC_CHANNELS.refsGet, input),
    create: (input) => call(IPC_CHANNELS.refsCreate, input),
    update: (input) => call(IPC_CHANNELS.refsUpdate, input),
    delete: (input) => call(IPC_CHANNELS.refsDelete, input),
    resolve: (input) => call(IPC_CHANNELS.refsResolve, input),
    autodetect: (input) => call(IPC_CHANNELS.refsAutodetect, input),
    override: (input) => call(IPC_CHANNELS.refsOverride, input),
    resetToShared: (input) => call(IPC_CHANNELS.refsResetToShared, input),
  },

  notes: {
    list: (input) => call(IPC_CHANNELS.notesList, input),
    set: (input) => call(IPC_CHANNELS.notesSet, input),
    override: (input) => call(IPC_CHANNELS.notesOverride, input),
    resetToShared: (input) => call(IPC_CHANNELS.notesResetToShared, input),
    delete: (input) => call(IPC_CHANNELS.notesDelete, input),
    review: (input) => call(IPC_CHANNELS.notesReview, input),
    listUnreviewed: (input) => call(IPC_CHANNELS.notesListUnreviewed, input),
    deleteUnreviewed: (input) => call(IPC_CHANNELS.notesDeleteUnreviewed, input),
    copyToCollection: (input) => call(IPC_CHANNELS.notesCopyToCollection, input),
    onChanged: (cb) => {
      const listener = (_evt: unknown, event: unknown) => cb(event as Parameters<typeof cb>[0]);
      ipcRenderer.on(IPC_CHANNELS.notesChangedEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.notesChangedEvent, listener);
    },
  },

  families: {
    list: () => call(IPC_CHANNELS.familiesList, {}),
    create: (input) => call(IPC_CHANNELS.familiesCreate, input),
    rename: (input) => call(IPC_CHANNELS.familiesRename, input),
    setMembership: (input) => call(IPC_CHANNELS.familiesSetMembership, input),
    delete: (input) => call(IPC_CHANNELS.familiesDelete, input),
    overrides: (input) => call(IPC_CHANNELS.familiesOverrides, input),
    settings: (input) => call(IPC_CHANNELS.familiesSettings, input),
    export: (input) => call(IPC_CHANNELS.familiesExport, input),
    readExport: () => call(IPC_CHANNELS.familiesReadExport, {}),
    planApply: (input) => call(IPC_CHANNELS.familiesPlanApply, input),
    apply: (input) => call(IPC_CHANNELS.familiesApply, input),
  },

  rowSummary: {
    get: (input) => call(IPC_CHANNELS.rowSummaryGet, input),
    set: (input) => call(IPC_CHANNELS.rowSummarySet, input),
    clear: (input) => call(IPC_CHANNELS.rowSummaryClear, input),
  },

  mshell: {
    start: (input) => call(IPC_CHANNELS.mshellStart, input),
    write: (input) => call(IPC_CHANNELS.mshellWrite, input),
    stop: (input) => call(IPC_CHANNELS.mshellStop, input),
    list: () => call(IPC_CHANNELS.mshellList),
    onOutput: (cb) => {
      const listener = (_evt: unknown, payload: unknown) => cb(payload as ShellOutputEvent);
      ipcRenderer.on(IPC_CHANNELS.mshellOutputEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.mshellOutputEvent, listener);
    },
  },

  live: {
    start: (input) => call(IPC_CHANNELS.liveStart, input),
    stop: (input) => call(IPC_CHANNELS.liveStop, input),
    onEvent: (cb) => {
      const listener = (_evt: unknown, payload: unknown) => cb(payload as LiveBatch);
      ipcRenderer.on(IPC_CHANNELS.liveEvent, listener);
      return () => ipcRenderer.removeListener(IPC_CHANNELS.liveEvent, listener);
    },
  },

  script: {
    run: (input) => call(IPC_CHANNELS.scriptRun, input),
    cancel: (input) => call(IPC_CHANNELS.scriptCancel, input),
  },

  tabs: {
    list: () => call(IPC_CHANNELS.tabsList),
    openCollection: (input) => call(IPC_CHANNELS.tabsOpenCollection, input),
    openAggregation: (input) => call(IPC_CHANNELS.tabsOpenAggregation, input),
    openDefault: (input) => call(IPC_CHANNELS.tabsOpenDefault, input),
    openScript: (input) => call(IPC_CHANNELS.tabsOpenScript, input),
    openServer: (input) => call(IPC_CHANNELS.tabsOpenServer, input),
    update: (id, patch) => call(IPC_CHANNELS.tabsUpdate, { id, patch }),
    close: (id) => call(IPC_CHANNELS.tabsClose, { id }),
    setActive: (id) => call(IPC_CHANNELS.tabsSetActive, { id }),
    reorder: (orderedIds) => call(IPC_CHANNELS.tabsReorder, { orderedIds }),
    setPinned: (input) => call(IPC_CHANNELS.tabsSetPinned, input),
    collectionRenamed: (input) => call(IPC_CHANNELS.tabsCollectionRenamed, input),
  },
};

contextBridge.exposeInMainWorld('atelier', api);

// Test-mode flag for the renderer. When the E2E harness launches with a
// throwaway userData dir via ATELIER_USER_DATA_DIR + NODE_ENV=test, the
// renderer skips purely-cosmetic UX layers (the splash overlay, feature
// hints) so tests don't race against animations or fixed-z-index overlays.
//
// Bracket notation defeats Vite/esbuild's build-time substitution of
// `process.env.NODE_ENV` — the previous member-access form was being
// folded to a literal `false` at build time, which silently disabled the
// test-mode suppression in every packaged preload.
const __envProcess = process as {
  env: Record<string, string | undefined>;
  platform: string;
};
contextBridge.exposeInMainWorld('__atelierEnv__', {
  isTest:
    __envProcess.env['NODE_ENV'] === 'test' &&
    !!__envProcess.env['ATELIER_USER_DATA_DIR'],
  // Sandboxed preloads still get `process.platform` (probed on Electron).
  platform: __envProcess.platform,
});
