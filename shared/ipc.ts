// IPC contract shared by main and renderer. Runtime-free.

import type {
  EffectiveNote,
  Note,
  NotesChangedEvent,
  NotesCopyResult,
  UnreviewedNotesList,
  NotesCopyToCollectionInput,
  NotesListInput,
  NotesOverrideInput,
  NotesSetInput,
  AgentProposal,
  AgentProposalCheck,
  AgentProposalEvent,
  AgentNoteProposal,
  AgentNoteProposalDecideInput,
  AgentNoteProposalDecideResult,
  AgentNoteProposalEvent,
  AgentNoteProposalsQuery,
  AgentProposalSavedFor,
  AgentQueryRequestSeed,
  AgentProposalsQuery,
  AgentAccessState,
  AgentCallFacets,
  AgentCallRow,
  AgentCallSummary,
  AgentCallsQuery,
  AgentClearSessionsInput,
  AgentClearSessionsResult,
  AgentCopyResult,
  AgentSessionDetail,
  AgentSessionReach,
  AgentSessionRow,
  AgentSessionsQuery,
  AgentTokenInfo,
  SnippetClient,
  PrivilegeResult,
  AggExplainInput,
  AggInput,
  AggResult,
  ReceivedAppLink,
  AggRunAndSaveInput,
  AggResultWire,
  AggSaveCounts,
  AggStagePreview,
  AggregationTabState,
  AuditEntry,
  AuditListInput,
  UndoResult,
  CollectionCreateInput,
  CollectionDropInput,
  CollectionModifyInput,
  CollectionRenameInput,
  CollectionTab,
  CollectionTabState,
  Connection,
  ConnectionExportInput,
  ConnectionExportResult,
  ConnectionInput,
  ImportCommitInput,
  ImportCommitResult,
  ImportMapInput,
  ImportMapResult,
  ImportOpenResult,
  ImportUrisResult,
  UpdateState,
  ConnectionRuntime,
  ConnectionSummary,
  ConnectionUpdate,
  CsvPreview,
  CurrentOpInput,
  CountInput,
  CurrentOpSummary,
  DataImportInput,
  DataImportProgressEvent,
  DatabaseDropInput,
  ExplainInput,
  FindInput,
  FindResult,
  FindResultWire,
  ImportReport,
  IndexCreateInput,
  IndexDropInput,
  IndexInfo,
  ParsedUri,
  PreviewInput,
  ProbeResult,
  ProfileLevel,
  ProfileStatus,
  QueryExportInput,
  QueryExportResult,
  RoleCreateInput,
  RoleDropInput,
  RoleInfo,
  RoleUpdateInput,
  UserCreateInput,
  UserDropInput,
  UserInfo,
  UserUpdateInput,
  RecentKind,
  RecentQuery,
  ValType,
  ConnectionFamily,
  EffectiveRowSummary,
  FamilyApplyInput,
  FamilyApplyPlan,
  FamilyApplyPlanInput,
  FamilyApplyResult,
  FamilyCreateInput,
  FamilyDeleteInput,
  FamilyExportInput,
  FamilyExportResult,
  FamilyOverrides,
  FamilyReadExportResult,
  FamilyRenameInput,
  FamilySettings,
  FamilySetMembershipInput,
  RefsOverrideInput,
  RowSummary,
  RowSummaryClearInput,
  RowSummaryGetInput,
  RowSummarySetInput,
  ReferenceAutodetectCandidate,
  ReferenceAutodetectInput,
  ReferenceResolveInput,
  ReferenceResolveResult,
  ReferenceRule,
  ReferenceRuleCreateInput,
  ReferenceRuleUpdateInput,
  SavedAggregationPayload,
  SavedFindPayload,
  SavedKind,
  SavedQuery,
  SavedQuerySummary,
  SavedScriptPayload,
  ScriptRunInput,
  ScriptRunResultWire,
  ScriptTab,
  ScriptTabState,
  ServerTab,
  ServerTabState,
  LiveBatch,
  LiveStartInput,
  ShellOutputEvent,
  ShellSessionInfo,
  ValidationAction,
  ValidationLevel,
  WorkspaceTab,
} from './types.ts';

/**
 * What `saved.create` takes. The payload matches its kind, as main's schema
 * requires, and there is no `description`: the service derives it from the
 * payload. A script belongs to its Connection, so it names no collection.
 */
export type SavedCreateInput =
  | (Pick<SavedQuerySummary, 'connectionId' | 'dbName' | 'collection' | 'name'> &
      ({ kind: 'find'; payload: SavedFindPayload } | { kind: 'aggregation'; payload: SavedAggregationPayload }))
  | (Pick<SavedQuerySummary, 'connectionId' | 'name'> & { kind: 'script'; payload: SavedScriptPayload });

/** A native menu item that opens a renderer dialog. */
export type MenuCommand = 'connections.export' | 'connections.import';

export type IpcErrorCode =
  | 'VALIDATION'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'UNAUTHORIZED'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'MONGO_ERROR'
  | 'DB_ERROR'
  | 'SECRETS_UNAVAILABLE'
  | 'SECRET_DECRYPT_FAILED'
  // Encrypted local columns: a cell that fails to open, a column key the keychain will not unwrap.
  | 'COLUMN_DECRYPT_FAILED'
  | 'COLUMN_KEY_UNREADABLE'
  | 'BAD_PASSPHRASE'
  | 'READ_ONLY'
  | 'AUDIT_NOT_REVERSIBLE'
  | 'AUDIT_UNDO_EXPIRED'
  | 'AUDIT_ALREADY_UNDONE'
  | 'AUDIT_TARGET_CHANGED'
  // Deliberately distinct from UNAUTHORIZED, which the renderer already reads
  // as "your MongoDB user lacks permission" in several places. This one means
  // the IPC message did not come from the app's own document, which is a very
  // different thing to tell someone. It is not an AppErrorCode: nothing throws
  // it, because it is decided before any handler runs.
  | 'UNTRUSTED_SENDER'
  | 'INTERNAL';

export interface IpcError {
  code: IpcErrorCode;
  message: string;
  details?: unknown;
}

export type Envelope<T> =
  | { ok: true; data: T }
  | { ok: false; error: IpcError };

export interface ServerInfo {
  version: string;
  uptimeSeconds: number;
  connectionsCurrent: number;
  connectionsAvailable: number;
  opcountersPerSec: number;
  latencyP99Ms?: number;
  cacheHitRate?: number;
  /**
   * Null when the `listDatabases` these three are derived from failed — a
   * role without the privilege, or its time bound firing. A server with no
   * databases genuinely reports 0, so the two cannot share a value. UI
   * renders null as "—", the same way it already does for `indexCount`.
   */
  databaseCount: number | null;
  dataSizeBytes: number | null;
  storageSizeBytes: number | null;
  indexCount: number | null;
  topology: 'Single' | 'ReplicaSet' | 'Sharded' | 'Unknown';
  /**
   * True when the MongoDB `serverStatus` admin command succeeded. When false,
   * the user's role lacks the required privilege (Atlas read-only, scoped
   * roles, etc.) and the uptime/connections/opcounters fields are placeholders
   * (0) rather than real values. UI should render them as "—".
   */
  serverStatsAvailable: boolean;
}

export interface DbInfo {
  name: string;
  /**
   * Absent when the size was never measured — `MetaService.listDatabases`
   * falls back to a names-only catalog read when the full one exceeds its
   * time bound, and that reply carries no sizes. Distinct from 0, which is a
   * database the server reported as occupying no space.
   */
  sizeOnDisk?: number;
  empty: boolean;
}

export interface CollectionInfo {
  name: string;
  type: 'collection' | 'view' | 'timeseries';
  /**
   * The three figures below are absent when the server did not report them
   * (a time-series `$collStats` has no count) or the read failed: absent is
   * not zero, and the UI shows a dash for it.
   */
  documentCount?: number;
  sizeBytes?: number;
  indexCount?: number;
  lastModified?: string;
  /**
   * The figures above were read earlier this session, not by this call: shown
   * as they were, until the database is opened or refreshed.
   */
  countsCached?: boolean;
  capped: boolean;
}

/** One collection's stats and `listCollections` options (W16 §13). */
export interface CollectionDetails {
  name: string;
  type: 'collection' | 'view' | 'timeseries';
  capped: boolean;
  /** Absent for a view. A figure the server did not report is absent, never 0. */
  stats?: {
    documentCount?: number;
    sizeBytes?: number;
    indexCount?: number;
    storageSizeBytes?: number;
    avgObjSizeBytes?: number;
    totalIndexSizeBytes?: number;
  };
  /** From listCollections `options`; the documents are EJSON canonical strings. */
  options: {
    viewOn?: string;
    pipeline?: string;
    validator?: string;
    validationLevel?: ValidationLevel;
    validationAction?: ValidationAction;
    /** A view's or collection's collation; EJSON canonical string. */
    collation?: string;
  };
}

/**
 * IpcApi — the typed surface exposed to the renderer via contextBridge.
 * Every method returns a resolved `T` (errors thrown as IpcError), never an
 * Envelope — the preload unwraps it.
 */
/**
 * Stages a `tabs.openAggregation` call seeds the Aggregation view with, in
 * exactly the shape main's zod schema accepts: `stages` required, nothing
 * else of `AggregationTabState`.
 */
export type AggregationSeed = Pick<AggregationTabState, 'stages'> &
  Partial<Pick<AggregationTabState, 'activeStageId' | 'dirty'>>;

export interface IpcApi {
  conn: {
    list: () => Promise<ConnectionSummary[]>;
    get: (id: string) => Promise<Connection>;
    /** The saved connection's URI, built in main without its password. */
    getUri: (id: string) => Promise<{ uri: string }>;
    create: (input: ConnectionInput) => Promise<Connection>;
    update: (id: string, patch: ConnectionUpdate) => Promise<Connection>;
    delete: (id: string) => Promise<{ id: string }>;
    touchUsed: (id: string) => Promise<{ id: string }>;
    parseUri: (uri: string) => Promise<ParsedUri>;
    test: (input: ConnectionInput) => Promise<ProbeResult>;
    /** Main shows the save dialog and writes the file; secrets never come back. */
    export: (input: ConnectionExportInput) => Promise<ConnectionExportResult>;
    /** C14 wizard: main shows the open dialog, detects the format and returns a token plus a review (or mapping candidates). */
    importOpen: () => Promise<ImportOpenResult>;
    importMap: (input: ImportMapInput) => Promise<ImportMapResult>;
    importUris: (uris: string[]) => Promise<ImportUrisResult>;
    importCommit: (input: ImportCommitInput) => Promise<ImportCommitResult>;
  };

  app: {
    pickFile: (purpose: PickFilePurpose) => Promise<{ path: string | null }>;
    openExternal: (url: string) => Promise<{ opened: boolean }>;
    /** The running app's version, OS (`process.platform`) and CPU architecture (`process.arch`). */
    getInfo: () => Promise<{ version: string; platform: string; arch: string }>;
    saveFile: (input: { defaultName?: string; content: string }) => Promise<{ path: string | null }>;
    /**
     * Build a JSON diagnostic bundle (recent logs + redacted connection
     * metadata + app/runtime versions) and prompt the user for a save
     * location. Returns the chosen path, or `null` on user cancel.
     */
    diagnosticBundle: () => Promise<{ path: string | null }>;
    /**
     * Reports how much unsaved work one source holds, replacing its last
     * report, so quitting can name it (F06). When the page reloads, crashes
     * or its window closes, main forgets the form's report and recounts dirty
     * pipelines from the saved tabs.
     */
    setUnsavedWork: (input: { source: UnsavedWorkSource; count: number }) => Promise<void>;
    /** Native File-menu commands pushed from main; returns the unsubscribe. */
    onMenuCommand: (cb: (command: MenuCommand) => void) => () => void;
    /**
     * Main is about to quit and asks the renderer to save its pending tab
     * edits first (F06 §4); returns the unsubscribe. The renderer answers with
     * `flushDone` once those saves have settled. A window close or a reload is
     * not asked about: the page saves on its own `pagehide`.
     */
    onFlushRequest: (cb: () => void) => () => void;
    /** The answer to a flush request: the pending tab edits have been sent. */
    flushDone: () => Promise<void>;
    /**
     * A `latelier://` link reached main (X32 §4); returns the unsubscribe. A
     * ping only: the link itself is taken with `takePendingLink`.
     */
    onOpenLink: (cb: () => void) => () => void;
    /**
     * The link main holds, parsed, or `null`; taking it clears it, so each
     * link lands once. The Workspace asks when it mounts and on each ping.
     */
    takePendingLink: () => Promise<ReceivedAppLink | null>;
    /**
     * Writes a renderer error to main's log file under the `renderer` tag
     * (F06 §8). Main caps how many lines it takes per minute and drops the
     * rest silently, still answering ok.
     */
    log: (input: RendererLogInput) => Promise<void>;
  };

  /** Auto-update: one state, two actions. See specs/X20-auto-update.md and X22. */
  updates: {
    getState: () => Promise<UpdateState>;
    /**
     * Looks for an update now and answers with the state once the check
     * settles. While a check or download runs, or while `ready` or `off`, it
     * answers the current state without starting anything and never throws.
     */
    check: () => Promise<UpdateState>;
    /**
     * Quits, installs the downloaded update and relaunches. Rejects unless
     * `ready`. Asks first when work is running; `restarting: false` means the
     * user cancelled, and main re-sends `ready` so Restart is offered again.
     */
    restart: () => Promise<{ restarting: boolean }>;
    /** Main pushes every state change; returns the unsubscribe. */
    onState: (cb: (state: UpdateState) => void) => () => void;
  };

  /**
   * Agent Access (X27). The renderer only asks: every state change is made by
   * a main-process dialog, and no method here takes or returns a token. A
   * token is only ever written to the clipboard, by main, after its own confirm.
   */
  agentAccess: {
    getState: () => Promise<AgentAccessState>;
    /** Main asks first; `enabled` is the value now in force, so a cancelled dialog comes back `false`. */
    requestEnable: () => Promise<{ enabled: boolean }>;
    disable: () => Promise<{ enabled: false }>;
    /**
     * Sharing runs main's privilege check and its dialog. `shared` is the
     * value now in force (a cancelled dialog, or a Connection that is not
     * open, leaves it as it was); `privilege` is what the check concluded.
     */
    setShared: (input: { connectionId: string; shared: boolean }) => Promise<{ shared: boolean; privilege?: PrivilegeResult }>;
    revokeToken: (input: { id: string }) => Promise<{ ok: true }>;
    /** Deletes the per-user copy of the Agent Bridge. Refused while Agent Access is on. */
    removeBridge: () => Promise<{ removed: boolean }>;
    /** Copies the bundled bridge to the per-user path again (Setup's Retry) and answers with the state, which says why if it could not. */
    installBridge: () => Promise<AgentAccessState>;
    /** Main pushes this when the user clicked an OS notification: show Agents Home. Returns the unsubscribe. */
    onFocusNeedsYou: (cb: () => void) => () => void;
    /** Main pushes the state on every change; returns the unsubscribe. */
    onState: (cb: (state: AgentAccessState) => void) => () => void;
    /**
     * Agent Read Log rows, newest first, keyset-paged on `(ts, id)` (X27 §16.5).
     * `request` is decrypted in main for this answer only. Everything that came
     * from an Agent or the data is untrusted text.
     */
    listCalls: (input: AgentCallsQuery) => Promise<AgentCallRow[]>;
    /** The Connections and tools the Agent Read Log holds, for the All activity filters (X27 §17.7). */
    listCallFacets: () => Promise<AgentCallFacets>;
    /**
     * Stored sessions, descending on the query's sort (`started`, `lastCall` or `calls`) with `id` breaking
     * ties, keyset-paged on `(key, id)`; the folder in display form only (X27 §17.7). A page can come back
     * short when a folder filter leaves rows out: page on until an empty one.
     */
    listSessions: (input: AgentSessionsQuery) => Promise<AgentSessionRow[]>;
    /** One session with its Agent's previous and next ones; null for an unknown id or an open row the app does not hold. */
    getSession: (input: { id: string }) => Promise<AgentSessionDetail | null>;
    /** The Connections a session named, newest first, with counts. */
    sessionReached: (input: { sessionId: string }) => Promise<AgentSessionReach[]>;
    /**
     * Deletes ended sessions and their Agent Read Log rows after main's own dialog, which says how many.
     * A cancelled dialog changes nothing. Never a live session or one backing an open Proposal.
     */
    clearSessions: (input: AgentClearSessionsInput) => Promise<AgentClearSessionsResult>;
    /** Ends one live session. Refused with NOT_FOUND when it is not live. */
    endSession: (input: { sessionId: string }) => Promise<{ ok: true }>;
    /** Main pushes each new Agent Read Log row, without its request; returns the unsubscribe. */
    onCall: (cb: (row: AgentCallSummary) => void) => () => void;
    /** Ends a Connection request; that session makes no new one for that Connection (X27 §16.6). */
    dismissRequest: (input: { sessionId: string; connectionId: string }) => Promise<{ ok: true }>;
    /**
     * Opens a Query request (X30 §20): it leaves Needs you, and the query comes back to fill an unrun tab. NOT_FOUND once it is no longer waiting.
     * With `keep` the query comes back and the request stays, so the renderer can fill the tab first and take the request only once that worked.
     */
    openQueryRequest: (input: { id: string; keep?: boolean }) => Promise<AgentQueryRequestSeed>;
    /** Declines a Query request: it goes, and that Agent cannot show the same query again until the app restarts. */
    declineQueryRequest: (input: { id: string }) => Promise<{ ok: true }>;
    /**
     * After main's confirm, creates an Agent Token and copies the client's
     * setup, which holds it, to the clipboard (X27 §16.8). Resolves once the
     * write has returned. The token never comes back.
     */
    connectClient: (input: { name: string; client: SnippetClient }) => Promise<AgentCopyResult>;
    /** Regenerates an Agent's token after main's confirm, ending its live sessions, and copies its setup. */
    copySetup: (input: { id: string; client: SnippetClient }) => Promise<AgentCopyResult>;
    /** Renames an Agent. Stored log and session rows keep the name they were written with. */
    renameToken: (input: { id: string; name: string }) => Promise<AgentTokenInfo>;
    /**
     * "Save Notes without asking" (X31 §6.1). Turning it on asks in main's own
     * dialog; `saveNotesUnreviewed` is the value now in force, so a cancelled
     * dialog comes back false with `cancelled`. Turning it off asks nothing.
     */
    setNoteTrust: (input: { tokenId: string; allow: boolean }) => Promise<{ saveNotesUnreviewed: boolean; cancelled?: true }>;
  };

  /**
   * Agent Proposals (X28). An Agent files a Reference Rule; only `accept`, on
   * the user's click, creates it, from the stored pair. Everything a Proposal
   * holds that came from an Agent (names, reasons) is untrusted text.
   */
  agentProposals: {
    /** Newest first, keyset-paged on `(createdAt, id)`; expiry and the obsolete rule are applied first. Reasons decrypted in main. */
    list: (input: AgentProposalsQuery) => Promise<AgentProposal[]>;
    /** Samples up to three source documents on the user's own client, only while the Connection is open; never connects it. */
    check: (input: { id: string }) => Promise<AgentProposalCheck>;
    /** Creates the rule for the Connection or its Family. Refused (CONFLICT) once the Proposal is not open or a rule covers its source field. */
    accept: (input: { id: string; savedFor: AgentProposalSavedFor }) => Promise<{ ruleId: string; savedFor: AgentProposalSavedFor }>;
    /** Not now: pending becomes later. */
    later: (input: { id: string }) => Promise<{ ok: true }>;
    /** later becomes pending. */
    reopen: (input: { id: string }) => Promise<{ ok: true }>;
    /** Never for this pair: declined, and the pair joins X26's Never list. */
    decline: (input: { id: string }) => Promise<{ ok: true }>;
    /** Main pushes each Proposal added or changed; returns the unsubscribe. */
    onChanged: (cb: (event: AgentProposalEvent) => void) => () => void;
  };

  /**
   * Note Proposals (X31 §5.5). An Agent proposes Notes; only `decide`, on the
   * user's click, writes them, from the stored lines. Every text and name a
   * Proposal holds came from an Agent: untrusted text.
   */
  agentNoteProposals: {
    /** Newest first; expiry and the obsolete rule are applied first. Line texts decrypted in main, each with the Note in effect now. */
    list: (input: AgentNoteProposalsQuery) => Promise<AgentNoteProposal[]>;
    /** Save ticked: the ticked lines become Notes for the Connection or its Family, the rest are declined. CONFLICT once not open. */
    decide: (input: AgentNoteProposalDecideInput) => Promise<AgentNoteProposalDecideResult>;
    /** Not now: pending becomes later. */
    later: (input: { id: string }) => Promise<{ ok: true }>;
    /** later becomes pending. */
    reopen: (input: { id: string }) => Promise<{ ok: true }>;
    /** Main pushes each Note Proposal added or changed; returns the unsubscribe. */
    onChanged: (cb: (event: AgentNoteProposalEvent) => void) => () => void;
  };

  /** Refuses any URL that does not start with https://www.mongodb.com/docs/. */
  docs: {
    openExternal: (input: { url: string }) => Promise<{ opened: true }>;
  };

  mongo: {
    connect: (id: string) => Promise<ConnectionRuntime>;
    disconnect: (id: string) => Promise<{ id: string }>;
    status: (id: string) => Promise<ConnectionRuntime>;
    ping: (id: string) => Promise<{ roundTripMs: number }>;
    serverInfo: (id: string) => Promise<ServerInfo>;
    onStatus: (cb: (runtime: ConnectionRuntime) => void) => () => void;
  };

  index: {
    list: (input: { connectionId: string; dbName: string; collection: string }) => Promise<IndexInfo[]>;
    create: (input: IndexCreateInput) => Promise<{ name: string }>;
    drop: (input: IndexDropInput) => Promise<{ dropped: true }>;
  };

  /** MongoDB has no separate "create database" primitive — creating a collection creates it too. */
  collection: {
    create: (input: CollectionCreateInput) => Promise<{ name: string }>;
    drop: (input: CollectionDropInput) => Promise<{ dropped: boolean }>;
    rename: (input: CollectionRenameInput) => Promise<{ name: string; auditId?: string }>;
    /** `collMod`: a collection's validation rules, or a view's source and pipeline. */
    modify: (input: CollectionModifyInput) => Promise<{ ok: true }>;
  };

  database: {
    drop: (input: DatabaseDropInput) => Promise<{ dropped: true }>;
  };

  user: {
    list: (input: { connectionId: string; dbName?: string }) => Promise<UserInfo[]>;
    get: (input: { connectionId: string; dbName: string; username: string }) => Promise<UserInfo>;
    create: (input: UserCreateInput) => Promise<{ ok: true }>;
    update: (input: UserUpdateInput) => Promise<{ ok: true }>;
    drop: (input: UserDropInput) => Promise<{ dropped: true }>;
  };

  role: {
    list: (input: { connectionId: string; dbName: string }) => Promise<RoleInfo[]>;
    create: (input: RoleCreateInput) => Promise<{ ok: true }>;
    update: (input: RoleUpdateInput) => Promise<{ ok: true }>;
    drop: (input: RoleDropInput) => Promise<{ dropped: true }>;
  };

  /** Monitor tab (C06 §9): running ops, killOp and the database profiler. */
  admin: {
    currentOp: (input: CurrentOpInput) => Promise<{ ops: CurrentOpSummary[] }>;
    killOp: (input: { connectionId: string; opid: string }) => Promise<{ ok: true }>;
    profileStatus: (input: { connectionId: string; dbName: string }) => Promise<ProfileStatus>;
    setProfileLevel: (input: {
      connectionId: string;
      dbName: string;
      level: ProfileLevel;
      slowms?: number;
    }) => Promise<{ ok: true }>;
    /** Latest `system.profile` rows, newest first, as canonical EJSON documents. */
    profileTail: (input: {
      connectionId: string;
      dbName: string;
      limit?: number;
    }) => Promise<{ docs: unknown[] }>;
  };

  meta: {
    listDatabases: (input: { connectionId: string; includeSystem?: boolean }) => Promise<DbInfo[]>;
    listCollections: (input: {
      connectionId: string;
      dbName: string;
      /** Default true. False skips the per-collection storage stats; see `CollectionInfo.countsCached`. */
      includeStats?: boolean;
    }) => Promise<CollectionInfo[]>;
    collectionDetails: (input: {
      connectionId: string;
      dbName: string;
      collection: string;
    }) => Promise<CollectionDetails>;
    /** Blended sample (recent by _id + random $sample) for autocomplete inference; caller treats a miss as empty. */
    sampleSchema: (input: {
      connectionId: string;
      dbName: string;
      collection: string;
      size?: number;
    }) => Promise<{ docs: unknown[] }>;
  };

  prefs: {
    get: <T>(key: string) => Promise<T | null>;
    set: <T>(key: string, value: T) => Promise<T>;
    getTheme: () => Promise<'light' | 'dark' | 'system'>;
    setTheme: (mode: 'light' | 'dark' | 'system') => Promise<void>;
    onThemeChanged: (cb: (mode: 'light' | 'dark' | 'system') => void) => () => void;
  };

  secrets: {
    /**
     * Enabling makes main show its own warning dialog first; the result is the
     * value now in force, so a cancelled enable comes back `{ enabled: false }`.
     */
    setPlaintextFallback: (enabled: boolean) => Promise<{ enabled: boolean }>;
    /**
     * Whether the key that encrypts saved queries, history, the audit log and
     * tab state is wrapped by the OS keychain. False means it is stored
     * unprotected beside the data, so that data is obfuscated, not protected.
     */
    status: () => Promise<{ columnKeyProtected: boolean }>;
  };

  query: {
    find: (input: FindInput) => Promise<FindResult>;
    count: (input: CountInput) => Promise<{ count: number }>;
    findOne: (input: Pick<FindInput, 'connectionId' | 'dbName' | 'collection' | 'filter' | 'projection' | 'sort'>) => Promise<{ document: unknown | null; durationMs: number }>;
    explain: (input: ExplainInput) => Promise<{ plan: unknown; verbosity: string }>;
    cancel: (input: { token: string }) => Promise<void>;
    /** Export every matching document (up to a hard cap) straight to a file the user picks. */
    export: (input: QueryExportInput) => Promise<QueryExportResult>;
  };

  doc: {
    insert: (input: { connectionId: string; dbName: string; collection: string; docJson: string }) => Promise<{ insertedId: unknown }>;
    insertMany: (input: { connectionId: string; dbName: string; collection: string; docsJson: string }) => Promise<{ insertedCount: number; insertedIds: unknown[] }>;
    // `auditId` is present only when the write was recorded Reversible: it is
    // the entry to hand `audit.undo`, so its presence is what offers Undo.
    updateOne: (input: { connectionId: string; dbName: string; collection: string; filterJson: string; updateJson: string }) => Promise<{ matchedCount: number; modifiedCount: number; auditId?: string }>;
    deleteOne: (input: { connectionId: string; dbName: string; collection: string; filterJson: string }) => Promise<{ deletedCount: number; auditId?: string }>;
    confirmDeleteMany: (input: { connectionId: string; dbName: string; collection: string; filterJson: string }) => Promise<{ count: number; confirmToken: string }>;
    deleteMany: (input: { connectionId: string; dbName: string; collection: string; filterJson: string; confirmToken: string }) => Promise<{ deletedCount: number; auditId?: string }>;
    confirmUpdateMany: (input: { connectionId: string; dbName: string; collection: string; filterJson: string; updateJson: string }) => Promise<{ count: number; confirmToken: string }>;
    updateMany: (input: { connectionId: string; dbName: string; collection: string; filterJson: string; updateJson: string; confirmToken: string }) => Promise<{ matchedCount: number; modifiedCount: number; auditId?: string }>;
  };

  saved: {
    list: (input: { connectionId?: string; dbName?: string; collection?: string; kind?: SavedKind }) => Promise<SavedQuerySummary[]>;
    get: (input: { id: string }) => Promise<SavedQuery>;
    create: (input: SavedCreateInput) => Promise<SavedQuery>;
    update: (input: { id: string; patch: Partial<Pick<SavedQuery, 'name' | 'payload'>> }) => Promise<SavedQuery>;
    delete: (input: { id: string }) => Promise<void>;
    duplicate: (input: { id: string; newName: string }) => Promise<SavedQuery>;
  };

  /**
   * Bulk data in and out of a collection. `import` takes the path the
   * renderer got back from `app.pickFile('data-import')`. Main remembers
   * every path that dialog returned and refuses any other, so the renderer
   * can hand back a file the user picked but never name one; it then
   * re-validates the path (absolute, allowed extension, a regular file)
   * before reading. It opens no dialog of its own, so a cancelled pick never
   * reaches this audited channel and records no row.
   */
  data: {
    import: (input: DataImportInput) => Promise<ImportReport>;
    /**
     * Reads a `.csv` file the renderer got from `app.pickFile('data-import')`
     * — refused unless that dialog returned it, then re-validated as for
     * `import` — and returns its header, first rows
     * and an inferred type per column, for the dialog's mapping step.
     */
    previewCsv: (input: { path: string }) => Promise<CsvPreview>;
    /** Sets a flag `ImportService` checks between batches; the current batch still lands. */
    cancelImport: (input: { token: string }) => Promise<void>;
    onImportProgress: (cb: (evt: DataImportProgressEvent) => void) => () => void;
  };

  /** The Audit Log: newest first, never carrying a Pre-image. */
  audit: {
    list: (input: AuditListInput) => Promise<AuditEntry[]>;
    /** Puts back what a Reversible entry changed; records no entry of its own. */
    undo: (input: { entryId: string }) => Promise<UndoResult>;
  };

  recent: {
    list: (input: { connectionId?: string; dbName?: string; collection?: string; kind?: RecentKind; limit?: number }) => Promise<RecentQuery[]>;
    get: (input: { id: string }) => Promise<RecentQuery>;
    /** `id` deletes one row; `dbName`/`kind` scope a clear; empty input clears all. */
    clear: (input: {
      id?: string;
      connectionId?: string;
      dbName?: string;
      collection?: string;
      kind?: RecentKind;
    }) => Promise<{ deleted: number }>;
    /** Past values typed into the builder for this `(conn, db, coll, field)`; fails open to `{ values: [] }`. */
    valuesForField: (input: {
      connectionId: string;
      dbName: string;
      collection: string;
      field: string;
      limit?: number;
    }) => Promise<{ values: Array<{ value: string; valType: ValType; frequency: number; lastUsedAt: string }> }>;
    /** Fire-and-forget after a successful find — records the values a run's builder conditions actually carried. */
    recordFieldValues: (input: {
      connectionId: string;
      dbName: string;
      collection: string;
      entries: Array<{ field: string; value: string; valType: ValType; op: string }>;
    }) => Promise<{ recorded: number }>;
    /** Settings' "Clear value history" — wipes every `recent_field_values` row. */
    clearFieldValues: () => Promise<{ deleted: number }>;
  };

  agg: {
    run: (input: AggInput) => Promise<AggResult>;
    previewUpToStage: (input: PreviewInput) => Promise<AggStagePreview>;
    cancel: (input: { token: string }) => Promise<void>;
    runAndSave: (input: AggRunAndSaveInput) => Promise<AggResult & AggSaveCounts>;
    explain: (input: AggExplainInput) => Promise<{ plan: unknown; verbosity: string; writeStageOmitted: boolean }>;
  };

  refs: {
    /**
     * A connection's own rules, or one collection's: `dbName` and `collection` come together.
     * With `effective: true`, what the connection actually uses: its own rules plus its
     * Family's shared ones it does not override; every row is then an `EffectiveReferenceRule`
     * (`origin`, `sharedRuleId`), which the return type cannot say without breaking every mock.
     */
    list: (input: RefsListInput) => Promise<ReferenceRule[]>;
    get: (input: { id: string }) => Promise<ReferenceRule>;
    create: (input: ReferenceRuleCreateInput) => Promise<ReferenceRule>;
    update: (input: { id: string; patch: ReferenceRuleUpdateInput }) => Promise<ReferenceRule>;
    delete: (input: { id: string }) => Promise<void>;
    resolve: (input: ReferenceResolveInput) => Promise<ReferenceResolveResult>;
    autodetect: (input: ReferenceAutodetectInput) => Promise<ReferenceAutodetectCandidate[]>;
    /** Replace a shared rule on one connection, or switch it off there (`patch: { enabled: false }`). */
    override: (input: RefsOverrideInput) => Promise<ReferenceRule>;
    /** Delete a connection's Override so the shared rule takes over again. */
    resetToShared: (input: { id: string }) => Promise<void>;
  };

  /**
   * Notes (X31): short plain texts on a Database, a Collection or a field, owned
   * by a Connection or its Family. Text is plain text everywhere and stored sealed.
   */
  notes: {
    /** Effective Notes, text decrypted. Hidden Overrides are included with `hidden: true` so Structure can offer Reset; every other reader drops them. */
    list: (input: NotesListInput) => Promise<EffectiveNote[]>;
    /** Creates or replaces the owner's Note for that target. VALIDATION with `details: NoteValueDetails` when the value scan finds something and `allowDetected` is not set. */
    set: (input: NotesSetInput) => Promise<Note>;
    /** Replace a shared Note on one connection, or hide it there (`patch: { hidden: true }`). */
    override: (input: NotesOverrideInput) => Promise<Note>;
    /** Delete a connection's Override so the shared Note takes over again. */
    resetToShared: (input: { id: string }) => Promise<void>;
    delete: (input: { id: string }) => Promise<void>;
    /** Keep: the Note stops being marked Unreviewed; the Agent stays its author. `updatedAt` is the one the user was shown: CONFLICT (`reason: 'changed'`) when the Note was replaced since, and nothing is marked. */
    review: (input: { id: string; updatedAt: string }) => Promise<Note>;
    /** Owner-level rows (not per connection), text decrypted; every Agent's when `tokenId` is omitted. `unreadable` counts, per Agent, the ones stored but not openable. */
    listUnreviewed: (input: { tokenId?: string }) => Promise<UnreviewedNotesList>;
    deleteUnreviewed: (input: { tokenId: string; count: number }) => Promise<{ deleted: number }>;
    /** After a rename: copy the old collection's visible Notes to the new name, skipping a target that already has one. */
    copyToCollection: (input: NotesCopyToCollectionInput) => Promise<NotesCopyResult>;
    /** Main pushes a hint to list again after any Note changes; it never carries text. Returns the unsubscribe. */
    onChanged: (cb: (event: NotesChangedEvent) => void) => () => void;
  };

  /** Connection Families (X23): named sets of connections that share reference rules and row summaries. */
  families: {
    list: () => Promise<ConnectionFamily[]>;
    create: (input: FamilyCreateInput) => Promise<ConnectionFamily>;
    rename: (input: FamilyRenameInput) => Promise<ConnectionFamily>;
    /** Join a family, or leave the current one with `familyId: null`. Returns every family. */
    setMembership: (input: FamilySetMembershipInput) => Promise<ConnectionFamily[]>;
    delete: (input: FamilyDeleteInput) => Promise<void>;
    /** For each shared setting of a family, the members that override it; settings nobody overrides are left out. */
    overrides: (input: { id: string }) => Promise<FamilyOverrides>;
    /** The shared Reference Rules and Row Summaries a Family owns, for its view. */
    settings: (input: { id: string }) => Promise<FamilySettings>;
    /** Family Export (X24): write a Family's shared settings to a file main asks the user to name. */
    export: (input: FamilyExportInput) => Promise<FamilyExportResult>;
    /** Pick a Family Export file; main validates it and holds it under a token. */
    readExport: () => Promise<FamilyReadExportResult>;
    planApply: (input: FamilyApplyPlanInput) => Promise<FamilyApplyPlan>;
    apply: (input: FamilyApplyInput) => Promise<FamilyApplyResult>;
  };

  /** The fields a collapsed Tree row shows, saved per collection (X23). */
  rowSummary: {
    get: (input: RowSummaryGetInput) => Promise<EffectiveRowSummary | null>;
    set: (input: RowSummarySetInput) => Promise<RowSummary>;
    clear: (input: RowSummaryClearInput) => Promise<void>;
  };

  /** A Node REPL in a child process; main runs its database calls over a client opened for the session. No external mongosh. */
  mshell: {
    start: (input: { connectionId: string; dbName?: string }) => Promise<ShellSessionInfo>;
    write: (input: { sessionId: string; data: string }) => Promise<void>;
    stop: (input: { sessionId: string }) => Promise<void>;
    list: () => Promise<ShellSessionInfo[]>;
    onOutput: (cb: (evt: ShellOutputEvent) => void) => () => void;
  };

  /** Live tail (W21): one change stream per `streamId`, its changes pushed in batches. */
  live: {
    /** Settles once the server has accepted the stream. */
    start: (input: LiveStartInput) => Promise<void>;
    stop: (input: { streamId: string }) => Promise<void>;
    onEvent: (cb: (batch: LiveBatch) => void) => () => void;
  };

  /** Multi-statement JS buffer, structured result — same execution model as `mshell`. */
  script: {
    run: (input: ScriptRunInput) => Promise<ScriptRunResultWire>;
    cancel: (input: { token: string }) => Promise<void>;
  };

  tabs: {
    list: () => Promise<WorkspaceTab[]>;
    openCollection: (input: {
      connectionId: string;
      dbName: string;
      collection: string;
      reuseExisting?: boolean;
      initialState?: Partial<CollectionTabState>;
    }) => Promise<CollectionTab>;
    openAggregation: (input: {
      connectionId: string;
      dbName: string;
      collection: string;
      savedId?: string;
      name?: string;
      initialState?: AggregationSeed;
    }) => Promise<CollectionTab>;
    openDefault: (input: {
      connectionId: string;
      dbName?: string;
      collection?: string;
    }) => Promise<WorkspaceTab>;
    /** With a `savedId`, main loads that Saved Script, or focuses the tab already linked to it (W20 §4). */
    openScript: (input: {
      connectionId: string;
      savedId?: string;
      initialState?: Partial<ScriptTabState>;
    }) => Promise<ScriptTab>;
    openServer: (input: { connectionId: string }) => Promise<ServerTab>;
    update: (
      id: string,
      patch: { state: Partial<CollectionTabState> | Partial<ScriptTabState> | Partial<ServerTabState> },
    ) => Promise<WorkspaceTab>;
    close: (id: string) => Promise<{ newActiveId: string | null }>;
    setActive: (id: string) => Promise<{ id: string }>;
    reorder: (orderedIds: string[]) => Promise<{ ok: true }>;
    setPinned: (input: { id: string; pinned: boolean }) => Promise<WorkspaceTab>;
    /** Re-points a matching open tab at a collection's new name after `collection:rename`. */
    collectionRenamed: (input: {
      connectionId: string;
      dbName: string;
      oldCollection: string;
      newCollection: string;
    }) => Promise<{ retargeted: boolean; closed: boolean }>;
  };
}

// Channel name registry.
/**
 * The preference behind the OS notification for a request while the window is in the background (X30 §8.1).
 * One definition for main, which reads it, and the renderer, which writes it.
 */
export const NOTIFY_OUTSIDE_WINDOW_KEY = 'agents.notifyOutsideWindow';

/**
 * The `bridgeError` of a build that does not ship the Agent Bridge. Retrying copies nothing new, so Setup does
 * not offer it; main writes this exact text and the renderer compares against it.
 */
export const BRIDGE_NOT_BUNDLED_REASON = "this build of L'Atelier does not include it";

export const IPC_CHANNELS = {
  // Connection CRUD -----------------------------------------
  connList:      'conn:list',
  connGet:       'conn:get',
  connGetUri:    'conn:getUri',
  connCreate:    'conn:create',    // SECRET_INPUT
  connUpdate:    'conn:update',    // SECRET_INPUT
  connDelete:    'conn:delete',
  connTouchUsed: 'conn:touchUsed',
  connParseUri:  'conn:parseUri',  // SECRET_INPUT
  connTest:      'conn:test',      // SECRET_INPUT
  connExport:        'conn:export',        // SECRET_INPUT
  connImportOpen:     'conn:importOpen',
  connImportMap:      'conn:importMap',
  connImportUris:     'conn:importUris',     // SECRET_INPUT
  connImportCommit:   'conn:importCommit',   // SECRET_INPUT

  // App-level utilities -----------------------------------------
  appMenuCommandEvent: 'app:menu-command-event',
  appPickFile:     'app:pickFile',
  appOpenExternal: 'app:openExternal',
  appGetInfo: 'app:getInfo',
  appSaveFile:     'app:saveFile',
  appDiagnosticBundle: 'app:diagnosticBundle',
  appSetUnsavedWork: 'app:setUnsavedWork',
  appFlushRequestEvent: 'app:flush-request-event',
  appFlushDone: 'app:flushDone',
  appLog: 'app:log',
  appOpenLinkEvent: 'app:open-link-event',
  appTakePendingLink: 'app:takePendingLink',

  // Auto-update -----------------------------------------
  updatesGetState:   'updates:getState',
  updatesCheck:      'updates:check',
  updatesRestart:    'updates:restart',
  updatesStateEvent: 'updates:state-event',

  // Agent Access (X27, main-confirmed) --------------------------
  agentAccessGetState:        'agentAccess:get-state',
  agentAccessRequestEnable:   'agentAccess:request-enable',
  agentAccessDisable:         'agentAccess:disable',
  agentAccessSetShared:       'agentAccess:set-shared',
  agentAccessRevokeToken:     'agentAccess:revoke-token',
  agentAccessRemoveBridge:    'agentAccess:remove-bridge',
  agentAccessInstallBridge:   'agentAccess:install-bridge',
  agentAccessStateEvent:      'agentAccess:state-event',
  agentAccessCallEvent:       'agentAccess:call-event',
  agentAccessFocusNeedsYouEvent: 'agentAccess:focus-needs-you-event',
  agentAccessListCalls:       'agentAccess:list-calls',
  agentAccessListCallFacets:  'agentAccess:list-call-facets',
  agentAccessListSessions:    'agentAccess:list-sessions',
  agentAccessGetSession:      'agentAccess:get-session',
  agentAccessSessionReached:  'agentAccess:session-reached',
  agentAccessClearSessions:   'agentAccess:clear-sessions',
  agentAccessEndSession:      'agentAccess:end-session',
  agentAccessDismissRequest:  'agentAccess:dismiss-request',
  agentAccessOpenQueryRequest:    'agentAccess:open-query-request',
  agentAccessDeclineQueryRequest: 'agentAccess:decline-query-request',
  agentAccessConnectClient:   'agentAccess:connect-client',
  agentAccessCopySetup:       'agentAccess:copy-setup',
  agentAccessRenameToken:     'agentAccess:rename-token',
  agentAccessSetNoteTrust:    'agentAccess:set-note-trust',
  agentProposalsList:         'agentProposals:list',
  agentProposalsCheck:        'agentProposals:check',
  agentProposalsAccept:       'agentProposals:accept',
  agentProposalsLater:        'agentProposals:later',
  agentProposalsReopen:       'agentProposals:reopen',
  agentProposalsDecline:      'agentProposals:decline',
  agentProposalsChangedEvent: 'agentProposals:changed-event',
  agentNoteProposalsList:         'agentNoteProposals:list',
  agentNoteProposalsDecide:       'agentNoteProposals:decide',
  agentNoteProposalsLater:        'agentNoteProposals:later',
  agentNoteProposalsReopen:       'agentNoteProposals:reopen',
  agentNoteProposalsChangedEvent: 'agentNoteProposals:changed-event',

  // Docs-restricted external opener -----------------------------------------
  docsOpenExternal:  'docs:openExternal',

  // Mongo lifecycle -----------------------------------------
  mongoConnect:     'mongo:connect',
  mongoDisconnect:  'mongo:disconnect',
  mongoStatus:      'mongo:status',
  mongoPing:        'mongo:ping',
  mongoServerInfo:  'mongo:serverInfo',
  mongoStatusEvent: 'mongo:status-event',

  // Meta -----------------------------------------
  metaListDatabases:   'meta:listDatabases',
  metaListCollections: 'meta:listCollections',
  metaSampleSchema:    'meta:sampleSchema',
  metaCollectionDetails: 'meta:collectionDetails',

  // Indexes -----------------------------------------
  indexList:   'index:list',
  indexCreate: 'index:create',
  indexDrop:   'index:drop',

  // Collection / database admin -----------------------------
  collectionCreate: 'collection:create',
  collectionDrop:   'collection:drop',
  collectionRename: 'collection:rename',
  collectionModify: 'collection:modify',
  databaseDrop:     'database:drop',

  // Users -----------------------------------------
  userList:   'user:list',
  userGet:    'user:get',
  userCreate: 'user:create', // SECRET_INPUT
  userUpdate: 'user:update', // SECRET_INPUT
  userDrop:   'user:drop',
  roleList:   'role:list',
  roleCreate: 'role:create',
  roleUpdate: 'role:update',
  roleDrop:   'role:drop',

  // Monitor (C06 §9) -------------------------------------
  adminCurrentOp:       'admin:currentOp',
  adminKillOp:          'admin:killOp',
  adminProfileStatus:   'admin:profileStatus',
  adminSetProfileLevel: 'admin:setProfileLevel',
  adminProfileTail:     'admin:profileTail',

  // App state preferences ----------------------------------------
  prefsGet: 'prefs:get',
  prefsSet: 'prefs:set',
  prefsGetTheme:  'prefs:getTheme',
  prefsSetTheme:  'prefs:setTheme',
  prefsThemeEvent: 'prefs:theme-event',

  // Secrets settings (main-confirmed) -----------------------------
  secretsSetPlaintextFallback: 'secrets:set-plaintext-fallback',
  secretsStatus: 'secrets:status',

  // Query runner -----------------------------------------
  queryFind:             'query:find',
  queryCount:            'query:count',
  queryFindOne:          'query:findOne',
  queryExplain:          'query:explain',
  queryCancel:           'query:cancel',
  queryExport:           'query:export',

  // Document write ops -----------------------------------------
  docInsert:             'doc:insert',
  docInsertMany:         'doc:insertMany',
  docUpdateOne:          'doc:updateOne',
  docDeleteOne:          'doc:deleteOne',
  docConfirmDeleteMany:  'doc:confirmDeleteMany',
  docDeleteMany:         'doc:deleteMany',
  docConfirmUpdateMany:  'doc:confirmUpdateMany',
  docUpdateMany:         'doc:updateMany',

  // Saved queries -----------------------------------------
  savedList:      'saved:list',
  savedGet:       'saved:get',
  savedCreate:    'saved:create',
  savedUpdate:    'saved:update',
  savedDelete:    'saved:delete',
  savedDuplicate: 'saved:duplicate',

  // Recent queries -----------------------------------------
  recentList:  'recent:list',
  recentGet:   'recent:get',
  recentClear: 'recent:clear',
  recentValuesForField:   'recent:valuesForField',
  recentRecordFieldValues: 'recent:recordFieldValues',
  recentClearFieldValues:  'recent:clearFieldValues',

  // Bulk data -----------------------------------------
  dataImport: 'data:import',
  dataPreviewCsv: 'data:previewCsv',
  dataCancelImport: 'data:cancelImport',
  dataImportProgressEvent: 'data:import-progress-event',

  // Audit log -----------------------------------------
  auditList: 'audit:list',
  auditUndo: 'audit:undo',

  // Aggregation runner -----------------------------------------
  aggRun:             'agg:run',
  aggPreviewUpToStage: 'agg:previewUpToStage',
  aggCancel:          'agg:cancel',
  aggRunAndSave:      'agg:runAndSave',
  aggExplain:         'agg:explain',

  // Document references -----------------------------------------
  refsList:       'refs:list',
  refsGet:        'refs:get',
  refsCreate:     'refs:create',
  refsUpdate:     'refs:update',
  refsDelete:     'refs:delete',
  refsResolve:    'refs:resolve',
  refsAutodetect: 'refs:autodetect',
  refsOverride:      'refs:override',
  refsResetToShared: 'refs:resetToShared',

  notesList:             'notes:list',
  notesSet:              'notes:set',
  notesOverride:         'notes:override',
  notesResetToShared:    'notes:resetToShared',
  notesDelete:           'notes:delete',
  notesReview:           'notes:review',
  notesListUnreviewed:   'notes:listUnreviewed',
  notesDeleteUnreviewed: 'notes:deleteUnreviewed',
  notesCopyToCollection: 'notes:copyToCollection',
  notesChangedEvent:     'notes:changed-event',

  // Connection Families ---------------------------------------
  familiesList:          'families:list',
  familiesCreate:        'families:create',
  familiesRename:        'families:rename',
  familiesSetMembership: 'families:setMembership',
  familiesDelete:        'families:delete',
  familiesOverrides:     'families:overrides',
  familiesSettings:      'families:settings',
  familiesExport:        'families:export',
  familiesReadExport:    'families:readExport',
  familiesPlanApply:     'families:planApply',
  familiesApply:         'families:apply',
  rowSummaryGet:         'rowSummary:get',
  rowSummarySet:         'rowSummary:set',
  rowSummaryClear:       'rowSummary:clear',

  // Mongo shell pane -----------------------------------------
  mshellStart:       'mshell:start',
  mshellWrite:       'mshell:write',
  mshellStop:        'mshell:stop',
  mshellList:        'mshell:list',
  mshellOutputEvent: 'mshell:output-event',

  // Live tail (W21) -----------------------------------------
  liveStart: 'live:start',
  liveStop:  'live:stop',
  liveEvent: 'live:changes-event',

  // Script editor -----------------------------------------
  scriptRun:    'script:run',
  scriptCancel: 'script:cancel',

  // Workspace tabs -----------------------------------------
  tabsList:            'tabs:list',
  tabsOpenCollection:  'tabs:openCollection',
  tabsOpenAggregation: 'tabs:openAggregation',
  tabsOpenDefault:     'tabs:openDefault',
  tabsOpenScript:      'tabs:openScript',
  tabsOpenServer:      'tabs:openServer',
  tabsUpdate:          'tabs:update',
  tabsClose:           'tabs:close',
  tabsSetActive:       'tabs:setActive',
  tabsReorder:         'tabs:reorder',
  tabsSetPinned:       'tabs:setPinned',
  tabsCollectionRenamed: 'tabs:collectionRenamed',
} as const;

// Wire signatures of the invoke channels -----------------------------------
//
// What each channel carries across IPC: the payload preload sends (`in`) and
// the data the handler resolves (`out`). `router.register` and preload's
// `call` are both typed against this map, so a handler, a preload binding and
// `IpcApi` that disagree fail to compile instead of drifting apart.

/** Every channel string; push events end in `-event` and are sent, not invoked. */
type ChannelName = (typeof IPC_CHANNELS)[keyof typeof IPC_CHANNELS];
export type InvokeChannel = Exclude<ChannelName, `${string}-event`>;

type ApiFn<N extends keyof IpcApi, M extends keyof IpcApi[N]> =
  Extract<IpcApi[N][M], (...args: never[]) => unknown>;
type ApiArg<N extends keyof IpcApi, M extends keyof IpcApi[N], I extends number = 0> =
  Parameters<ApiFn<N, M>>[I];
type ApiOut<N extends keyof IpcApi, M extends keyof IpcApi[N]> =
  Awaited<ReturnType<ApiFn<N, M>>>;

// Most bindings pass the method's single argument straight through as
// `ns:method`, so their signature is read off `IpcApi`.
type ApiEntry = {
  [N in keyof IpcApi & string]: {
    [M in keyof IpcApi[N] & string]: IpcApi[N][M] extends (...args: infer A) => infer R
      ? { channel: `${N}:${M}`; in: A extends [] ? undefined : A[0]; out: Awaited<R> }
      : never;
  }[keyof IpcApi[N] & string];
}[keyof IpcApi & string];
type PassThroughSig = {
  [E in ApiEntry as E['channel'] extends InvokeChannel ? E['channel'] : never]: { in: E['in']; out: E['out'] };
};

/** What preload sends for a method that takes no argument but posts `{}`. */
type EmptyObject = Record<string, never>;

/** `refs:list` input: a connection's rules, or one collection's (`dbName` and `collection` come together). */
type RefsListInput =
  | { connectionId: string; effective?: boolean }
  | { connectionId: string; dbName: string; collection: string; effective?: boolean };

// Bindings preload adapts: positional arguments wrapped into an object, `{}`
// sent for a method that takes nothing, a channel named apart from its
// method, or a result parsed from a wire form.
interface AdaptedSig {
  'families:list':           { in: EmptyObject; out: ApiOut<'families', 'list'> };
  'families:readExport':     { in: EmptyObject; out: ApiOut<'families', 'readExport'> };
  'conn:importOpen':         { in: EmptyObject; out: ApiOut<'conn', 'importOpen'> };
  'app:diagnosticBundle':    { in: EmptyObject; out: ApiOut<'app', 'diagnosticBundle'> };
  'app:getInfo':             { in: EmptyObject; out: ApiOut<'app', 'getInfo'> };
  'app:flushDone':           { in: EmptyObject; out: ApiOut<'app', 'flushDone'> };
  'app:takePendingLink':     { in: EmptyObject; out: ApiOut<'app', 'takePendingLink'> };
  'updates:getState':        { in: EmptyObject; out: ApiOut<'updates', 'getState'> };
  'updates:check':           { in: EmptyObject; out: ApiOut<'updates', 'check'> };
  'updates:restart':         { in: EmptyObject; out: ApiOut<'updates', 'restart'> };
  'recent:clearFieldValues': { in: EmptyObject; out: ApiOut<'recent', 'clearFieldValues'> };
  'conn:get':        { in: { id: ApiArg<'conn', 'get'> }; out: ApiOut<'conn', 'get'> };
  'conn:getUri':     { in: { id: ApiArg<'conn', 'getUri'> }; out: ApiOut<'conn', 'getUri'> };
  'conn:update':     { in: { id: ApiArg<'conn', 'update'>; patch: ApiArg<'conn', 'update', 1> }; out: ApiOut<'conn', 'update'> };
  'conn:delete':     { in: { id: ApiArg<'conn', 'delete'> }; out: ApiOut<'conn', 'delete'> };
  'conn:touchUsed':  { in: { id: ApiArg<'conn', 'touchUsed'> }; out: ApiOut<'conn', 'touchUsed'> };
  'conn:parseUri':   { in: { uri: ApiArg<'conn', 'parseUri'> }; out: ApiOut<'conn', 'parseUri'> };
  'conn:importUris': { in: { uris: ApiArg<'conn', 'importUris'> }; out: ApiOut<'conn', 'importUris'> };
  'mongo:connect':    { in: { id: ApiArg<'mongo', 'connect'> }; out: ApiOut<'mongo', 'connect'> };
  'mongo:disconnect': { in: { id: ApiArg<'mongo', 'disconnect'> }; out: ApiOut<'mongo', 'disconnect'> };
  'mongo:status':     { in: { id: ApiArg<'mongo', 'status'> }; out: ApiOut<'mongo', 'status'> };
  'mongo:ping':       { in: { id: ApiArg<'mongo', 'ping'> }; out: ApiOut<'mongo', 'ping'> };
  'mongo:serverInfo': { in: { id: ApiArg<'mongo', 'serverInfo'> }; out: ApiOut<'mongo', 'serverInfo'> };
  'prefs:get':      { in: { key: string }; out: unknown };
  'prefs:set':      { in: { key: string; value: unknown }; out: unknown };
  'prefs:setTheme': { in: { mode: ApiArg<'prefs', 'setTheme'> }; out: ApiOut<'prefs', 'setTheme'> };
  'secrets:set-plaintext-fallback': {
    in: { enabled: ApiArg<'secrets', 'setPlaintextFallback'> };
    out: ApiOut<'secrets', 'setPlaintextFallback'>;
  };
  // Kebab-case channel names, as the spec names them, over camelCase methods.
  'agentAccess:get-state':        { in: EmptyObject; out: ApiOut<'agentAccess', 'getState'> };
  'agentAccess:request-enable':   { in: EmptyObject; out: ApiOut<'agentAccess', 'requestEnable'> };
  'agentAccess:disable':          { in: EmptyObject; out: ApiOut<'agentAccess', 'disable'> };
  'agentAccess:set-shared':       { in: ApiArg<'agentAccess', 'setShared'>; out: ApiOut<'agentAccess', 'setShared'> };
  'agentAccess:revoke-token':     { in: ApiArg<'agentAccess', 'revokeToken'>; out: ApiOut<'agentAccess', 'revokeToken'> };
  'agentAccess:remove-bridge':    { in: EmptyObject; out: ApiOut<'agentAccess', 'removeBridge'> };
  'agentAccess:install-bridge':   { in: EmptyObject; out: ApiOut<'agentAccess', 'installBridge'> };
  'agentAccess:list-calls':       { in: ApiArg<'agentAccess', 'listCalls'>; out: ApiOut<'agentAccess', 'listCalls'> };
  'agentAccess:list-call-facets': { in: EmptyObject; out: ApiOut<'agentAccess', 'listCallFacets'> };
  'agentAccess:list-sessions':    { in: ApiArg<'agentAccess', 'listSessions'>; out: ApiOut<'agentAccess', 'listSessions'> };
  'agentAccess:get-session':      { in: ApiArg<'agentAccess', 'getSession'>; out: ApiOut<'agentAccess', 'getSession'> };
  'agentAccess:session-reached':  { in: ApiArg<'agentAccess', 'sessionReached'>; out: ApiOut<'agentAccess', 'sessionReached'> };
  'agentAccess:clear-sessions':   { in: ApiArg<'agentAccess', 'clearSessions'>; out: ApiOut<'agentAccess', 'clearSessions'> };
  'agentAccess:end-session':      { in: ApiArg<'agentAccess', 'endSession'>; out: ApiOut<'agentAccess', 'endSession'> };
  'agentAccess:dismiss-request':  { in: ApiArg<'agentAccess', 'dismissRequest'>; out: ApiOut<'agentAccess', 'dismissRequest'> };
  'agentAccess:open-query-request':    { in: ApiArg<'agentAccess', 'openQueryRequest'>; out: ApiOut<'agentAccess', 'openQueryRequest'> };
  'agentAccess:decline-query-request': { in: ApiArg<'agentAccess', 'declineQueryRequest'>; out: ApiOut<'agentAccess', 'declineQueryRequest'> };
  'agentAccess:connect-client':   { in: ApiArg<'agentAccess', 'connectClient'>; out: ApiOut<'agentAccess', 'connectClient'> };
  'agentAccess:copy-setup':       { in: ApiArg<'agentAccess', 'copySetup'>; out: ApiOut<'agentAccess', 'copySetup'> };
  'agentAccess:rename-token':     { in: ApiArg<'agentAccess', 'renameToken'>; out: ApiOut<'agentAccess', 'renameToken'> };
  'agentAccess:set-note-trust':   { in: ApiArg<'agentAccess', 'setNoteTrust'>; out: ApiOut<'agentAccess', 'setNoteTrust'> };
  'query:find':     { in: ApiArg<'query', 'find'>; out: FindResultWire };
  'agg:run':        { in: ApiArg<'agg', 'run'>; out: AggResultWire };
  'agg:runAndSave': { in: ApiArg<'agg', 'runAndSave'>; out: AggResultWire & AggSaveCounts };
  'tabs:update':    { in: { id: ApiArg<'tabs', 'update'>; patch: ApiArg<'tabs', 'update', 1> }; out: ApiOut<'tabs', 'update'> };
  'tabs:close':     { in: { id: ApiArg<'tabs', 'close'> }; out: ApiOut<'tabs', 'close'> };
  'tabs:setActive': { in: { id: ApiArg<'tabs', 'setActive'> }; out: ApiOut<'tabs', 'setActive'> };
  'tabs:reorder':   { in: { orderedIds: ApiArg<'tabs', 'reorder'> }; out: ApiOut<'tabs', 'reorder'> };
}

export type ChannelSig = Omit<PassThroughSig, keyof AdaptedSig> & AdaptedSig;
export type ChannelIn<C extends InvokeChannel> = ChannelSig[C]['in'];
export type ChannelOut<C extends InvokeChannel> = ChannelSig[C]['out'];

// The map is total over the invoke channels and names nothing else: a new
// channel with no IpcApi method, or a method renamed away from its channel,
// stops compiling here until it gets an AdaptedSig entry.
type Equal<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Assert<T extends true> = T;
export type ChannelSigIsTotal = Assert<Equal<keyof ChannelSig, InvokeChannel>>;

/** Allowed purposes for app:pickFile — restricts the file dialog filter. */
export type PickFilePurpose = 'tls-ca' | 'tls-client-cert' | 'ssh-key' | 'data-import';

/** Who reports unsaved work for the quit question: the connection form, or the workspace's dirty pipelines. */
export type UnsavedWorkSource = 'connectionForm' | 'pipelines';

/** Where a renderer log line came from: a global handler, the error boundary, or a component's own catch. */
export type RendererLogSource = 'window.error' | 'unhandledrejection' | 'errorBoundary' | 'component';

/** One renderer line for `app:log`. Main refuses a message over 2000 or a stack over 8000 characters. */
export interface RendererLogInput {
  level: 'warn' | 'error';
  message: string;
  source: RendererLogSource;
  stack?: string;
}
