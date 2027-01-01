// Shared runtime-free types. Populated incrementally as specs land.

export type AuthMech = 'default' | 'scram256' | 'scram1' | 'x509' | 'awsiam' | 'none';
export type ConnType = 'srv' | 'standard';
export type ReadPref =
  | 'primary'
  | 'primaryPreferred'
  | 'secondary'
  | 'secondaryPreferred'
  | 'nearest';
export type SshAuth = 'key' | 'password';

/**
 * Canonical connection — matches the `connections` row plus derived flags.
 * Phase C (C01) may extend this; for Step 5 only the subset used by the URI
 * builder is required.
 */
export interface Connection {
  id: string;
  name: string;
  color: string;
  connectionType: ConnType;
  host: string;
  port: number;
  defaultDb?: string;
  authMech: AuthMech;
  authUsername?: string;
  authDatabase?: string;
  tls: {
    enabled: boolean;
    verify: boolean;
    caPath?: string;
    clientCertPath?: string;
  };
  ssh?: {
    enabled: boolean;
    host?: string;
    port?: number;
    username?: string;
    authMethod?: SshAuth;
    privateKeyPath?: string;
  };
  advanced: {
    connectTimeoutMs: number;
    socketTimeoutMs: number;
    serverSelectionTimeoutMs: number;
    readPreference: ReadPref;
    maxPoolSize: number;
    directConnection: boolean;
    appName?: string;
  };
  hasPasswordStored: boolean;
  hasSshPasswordStored: boolean;
  hasSshPassphraseStored: boolean;
  /**
   * Blocks every MongoDB write reachable through this connection, enforced
   * in the main process (not just hidden in the UI) — see ADR 0005.
   */
  readOnly: boolean;
  /**
   * Whether Agents (X27) may reach this Connection while it is open. Only the
   * dedicated `agentAccess:set-shared` channel writes it; create and update
   * never carry it. Main always sets it; optional only so a hand-built
   * Connection in a fixture need not name it (absent reads as not shared).
   */
  shareWithAgents?: boolean;
  createdAt: string;
  updatedAt: string;
  lastUsedAt?: string;
}

/**
 * Input used for create/probe. Plaintext password (when present) is carried
 * across IPC; main persists it to SecretsVault and drops the plaintext reference.
 */
export interface ConnectionInput
  extends Omit<
    Connection,
    | 'id'
    | 'hasPasswordStored'
    | 'hasSshPasswordStored'
    | 'hasSshPassphraseStored'
    // Main-only: the general create/update path never carries the share flag.
    | 'shareWithAgents'
    | 'createdAt'
    | 'updatedAt'
    | 'lastUsedAt'
  > {
  password?: string;
  sshPassword?: string;
  sshPassphrase?: string;
}

// Connection Export / Import (C13). Plaintext secrets and the derived key never
// appear in any of these: main reads and writes the file itself.

/** A credential file the user must pick again after an import (§4.3). */
export type RepickFile = 'tlsCa' | 'tlsClientCert' | 'sshKey';

export type ExportSecretField = 'password' | 'sshPassword' | 'sshPassphrase';

export interface ConnectionExportInput {
  ids: string[];
  includeSecrets: boolean;
  /** Export Passphrase; required with `includeSecrets`. */
  passphrase?: string;
}

export type ConnectionExportResult =
  | { written: number; omittedSecrets: { name: string; field: ExportSecretField }[] }
  | { cancelled: true };

/** What the user typed for one line in the credentials step. */
export interface UriCredentials {
  index: number;
  /** Typed in the second step; `''` means the user cleared it: no authentication. */
  username?: string;
  password?: string;
}

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error';

export interface ConnectionRuntime {
  id: string;
  status: ConnectionStatus;
  errorCode?: ProbeErrorCode;
  errorMessage?: string;
  connectedAt?: string;
  serverVersion?: string;
  topology?: MongoTopology;
  /**
   * Why an open connection dropped by itself, until the next connect settles.
   * Apart from `errorMessage`: a drop renders as Dormant, not as a failed connect.
   */
  lostReason?: string;
}

export type MongoTopology = 'Single' | 'ReplicaSet' | 'Sharded' | 'Unknown';

export type ProbeErrorCode =
  | 'AUTH'
  | 'NETWORK'
  | 'TIMEOUT'
  | 'TLS'
  /**
   * TCP connected but the TLS handshake never completed. Distinct from
   * `TLS` (certificate-level verification failure) — this fires on the
   * classic "server doesn't speak TLS on this port" pattern.
   */
  | 'TLS_HANDSHAKE'
  | 'UNAUTHORIZED'
  /** The saved password exists but can't be decrypted on this install. */
  | 'SECRET_UNREADABLE'
  /**
   * macOS refused this app access to its keychain item (the user clicked
   * Deny); safeStorage stays unavailable until the app is restarted.
   */
  | 'KEYCHAIN_BLOCKED'
  | 'UNKNOWN';

export interface ProbeResult {
  ok: boolean;
  serverVersion?: string;
  topology?: MongoTopology;
  roundTripMs?: number;
  errorCode?: ProbeErrorCode;
  errorMessage?: string;
}

/**
 * Slim row used by the sidebar list. Avoids sending the entire Connection
 * (with TLS paths, advanced options, etc.) across IPC on every list call.
 */
export interface ConnectionSummary {
  id: string;
  name: string;
  color: string;
  host: string;
  port: number;
  connectionType: ConnType;
  lastUsedAt?: string;
  /** The database the connection opens on. Shell and script tabs fall back to it when nothing else names a database. */
  defaultDb?: string;
  status: 'unknown' | 'connected' | 'disconnected' | 'connecting' | 'error';
  serverVersion?: string;
  /** When the live client connected; absent while not connected. */
  connectedAt?: string;
  readOnly: boolean;
  /**
   * See `Connection.shareWithAgents`. Main always sends it; optional only so a
   * hand-built summary in a fixture need not name it.
   */
  shareWithAgents?: boolean;
  /** See `ConnectionRuntime.lostReason`. */
  lostReason?: string;
  /**
   * The Connection Family this Connection belongs to. Main always sends both
   * (`null` for none); they are optional only so a hand-built summary in a
   * fixture need not name them.
   */
  familyId?: string | null;
  familyName?: string | null;
}

/**
 * Patch shape for conn:update. Each field is optional; secret fields can be
 * supplied as a plaintext to replace, or via a `clear*` flag to remove.
 */
export type ConnectionUpdate = Partial<ConnectionInput> & {
  clearPassword?: boolean;
  clearSshPassword?: boolean;
  clearSshPassphrase?: boolean;
};

/**
 * Warnings produced by the URI parser that the UI surfaces as a non-blocking
 * toast (e.g., multi-host SRV list was truncated, or unsupported option was
 * dropped).
 */
export interface ParsedUriWarning {
  code: 'MULTI_HOST_TRUNCATED' | 'OPTION_DROPPED' | 'TLS_VERIFY_DISABLED' | 'PROXY_DROPPED';
  detail?: string;
}

export interface ParsedUri {
  input: Partial<ConnectionInput>;
  warnings: ParsedUriWarning[];
  /** tlsCAFile -> 'tlsCa', tlsCertificateKeyFile -> 'tlsClientCert'; never a path. */
  repick?: RepickFile[];
  /** The string set directConnection itself (any value). */
  directConnectionExplicit?: boolean;
}

// ─── Import wizard (C14) ────────────────────────────────────────────────────

// shared/ is types-only: the runtime target list lives in unknownJson.ts (main) and mapTargets.ts (renderer).
export type MapTarget =
  | 'name' | 'connectionString' | 'host' | 'port' | 'username'
  | 'password' | 'authDatabase' | 'defaultDb' | 'tls';

export type ImportSource = 'latelier' | 'compass' | 'uris' | 'unknown';

export type ReviewRow =
  | {
      index: number;
      ok: true;
      savedAs: string;
      /** The name the row asked for, when a clash renamed it to savedAs. */
      renamedFrom?: string;
      host: string;
      /** Absent on SRV. */
      port?: number;
      srv: boolean;
      authUsername?: string;
      /** A password exists, plaintext or sealed. */
      hasPassword: boolean;
      /** The password only exists sealed (needs the passphrase). */
      passwordSealed: boolean;
      /** Missing a username or a password (plaintext or sealed), so the review asks for both; never X.509 or AWS. */
      needsCredentials: boolean;
      /** Null on SRV. */
      directConnection: boolean | null;
      defaultTicked: boolean;
      repick: RepickFile[];
      warnings: string[];
      tls: boolean;
      defaultDb?: string;
      ssh: boolean;
    }
  | { index: number; ok: false; reason: string };

export interface Review {
  hasEncryptedSecrets: boolean;
  rows: ReviewRow[];
}

export interface MappingField {
  path: string;
  sample: string;
  masked: boolean;
  suggested?: MapTarget;
}

export interface MappingCollection {
  at: string;
  rows: number;
  fields: MappingField[];
  truncatedRows?: number;
  /** Field paths left out because two leaves of a row share them (C14 §5.2). */
  ambiguousFields?: number;
}

export type ImportOpenResult =
  | { cancelled: true }
  | { token: string; source: 'latelier' | 'compass'; review: Review }
  | {
      token: string;
      source: 'unknown';
      collections: MappingCollection[];
      /** Paths left out because two lists share them (C14 §5.1). */
      ambiguousCollections?: number;
    };

export interface ImportMapInput {
  token: string;
  at: string;
  mapping: Partial<Record<MapTarget, string>>;
}
export interface ImportMapResult {
  review: Review;
}

export interface ImportUrisInput {
  uris: string[];
}
export interface ImportUrisResult {
  token: string;
  review: Review;
}

export interface ImportCommitInput {
  token: string;
  indices: number[];
  passphrase?: string;
  withoutSecrets?: boolean;
  readOnly: boolean;
  credentials: { index: number; username?: string; password?: string }[];
  /** One per ticked non-SRV row. */
  directConnection: { index: number; value: boolean }[];
}

export interface ImportCommitResult {
  created: { index: number; id: string; name: string }[];
  renamed: { index: number; from: string; to: string }[];
  /** Validation/create failures. */
  skipped: { index: number; name: string; reason: string }[];
  repick: { name: string; files: RepickFile[] }[];
  secretsNotStored: { name: string; reason: string }[];
  /** e.g. Compass secret fields dropped after decryption. */
  warnings: { name: string; message: string }[];
}

// ─── Workspace tabs (W01) ───────────────────────────────────────────────────

/** Sub-views shown inside a collection tab. */
export type CollectionView = 'documents' | 'aggregation' | 'structure' | 'live';

export type ResultViewMode = 'Tree' | 'JSON' | 'Table';
export type BuilderTab = 'Builder' | 'Saved' | 'Recent';

// ─── Query builder types (W04) ──────────────────────────────────────────────

/**
 * Operators with a value-shape-compatible encoder. Other operator strings
 * are allowed on `CondNode.op` (the user can type any op via autocomplete)
 * but are advisory-flagged as "doesn't apply" or "not encodable" outside
 * this set — see `filterTree.ts`'s `isCompilableOp` and printer (the live
 * encoder, post-W13) for the shape buckets, and `builder.ts`'s `FIELD_OPS`
 * for the per-valType applicability table.
 */
export type MqlOp =
  | '$eq' | '$ne' | '$gt' | '$gte' | '$lt' | '$lte'
  | '$in' | '$nin' | '$regex' | '$exists' | '$type' | '$all'
  | '$mod' | '$size' | '$bitsAllClear' | '$bitsAnySet' | '$bitsAllSet' | '$bitsAnyClear';

export type ValType =
  | 'string' | 'number' | 'long' | 'decimal' | 'boolean' | 'date' | 'null' | 'regex' | 'objectid' | 'array';

// ─── Filter tree nodes (W13 §1) ─────────────────────────────────────────────
//
// Here rather than in `filterTree.ts` because `CollectionTabState.filterDraft`
// persists a tree, and `shared/` cannot import from the renderer.
// `filterTree.ts` re-exports them.
//
// `disabled` switches a node off without deleting it: the printer treats a
// disabled node, and its whole subtree, as pending (W13 §3). `parseFilter`
// never sets it, so it exists only in a drawer's own tree and its draft.

export interface CondNode {
  kind: 'cond';
  field: string;
  op: string; // any $-prefixed op; print validates
  valType: ValType;
  value: string; // raw text, typed at print time
  /**
   * `$regex` only: the `$options` letters (a subset of `imsx`) sent beside the
   * pattern. Absent means none. Ignored for every other operator.
   */
  options?: string;
  disabled?: boolean;
}

export interface RawNode {
  kind: 'raw';
  /** One clause, verbatim. Printed byte-for-byte after a parse check. */
  json: string;
  disabled?: boolean;
}

export interface GroupNode {
  kind: 'group';
  logic: '$and' | '$or' | '$nor';
  children: FilterNode[];
  /** Never set on the root group: the drawer offers no control for it. */
  disabled?: boolean;
}

export type FilterNode = GroupNode | CondNode | RawNode;

/**
 * Sort/limit/projection knobs, each editable in exactly one place: sort and
 * limit in the query bar's advanced grid (W13 §7), projection in the Fields
 * control (W14 §4). `conditions`/`logic` retired by W13 — the
 * filter is `CollectionTabState.queryRaw` / `SavedFindPayload.queryRaw` text,
 * not a compiled condition list. See `legacyBuilder.ts` for the pre-W13
 * shape this superseded.
 */
export interface BuilderState {
  projection: string[];
  /**
   * W15 §9(b) — raw projection escape hatch. When set (non-blank) it
   * is sent to the driver verbatim and `projection` is ignored, exactly as
   * `queryRaw` overrides the structured filter. Optional and additive: a tab
   * persisted before this field existed has no key here and restores unchanged.
   */
  projectionRaw?: string;
  sort: string;
  limit: string;
  /**
   * W14 §9 find options, each the text the query bar's options row holds
   * (blank = unset), gated by `optionsProblem`. Optional and additive like
   * `projectionRaw`: a tab or saved row from before them restores unchanged.
   */
  collation?: string;
  hint?: string;
  maxTimeMS?: string;
  readPreference?: string;
  /**
   * Where the first page starts, as the Skip field holds it (blank = 0).
   * Optional and additive like the options above. The pager's page times
   * the page size is added to it.
   */
  skip?: string;
}

// ─── Query runner types (W03) ────────────────────────────────────────────────

export type ReadPreferenceMode =
  | 'primary'
  | 'primaryPreferred'
  | 'secondary'
  | 'secondaryPreferred'
  | 'nearest';

/**
 * The find options that decide which documents match (collation) or how the
 * server reads them (hint, readPreference), so every op that must see the
 * on-screen set — count, explain, export — carries them too (W14 §9).
 */
export interface FindMatchOptions {
  /** Canonical EJSON document, e.g. `{"locale":"en","strength":2}`. */
  collation?: string;
  /** An EJSON document is a key pattern; any other text is an index name. */
  hint?: string;
  readPreference?: ReadPreferenceMode;
}

export interface FindInput extends FindMatchOptions {
  connectionId: string;
  dbName: string;
  collection: string;
  filter: string;
  projection?: string;
  sort?: string;
  limit: number;
  skip: number;
  ejsonRelaxed?: boolean;
  cancelToken?: string;
  /** Lowers Query time limit (X01 §4) for this find; a larger value is clamped to it. */
  maxTimeMS?: number;
}

export interface FindResult {
  documents: unknown[];
  durationMs: number;
  hasMore: boolean;
}

/**
 * Wire shape returned by main. The `documentsJson` string is canonical EJSON
 * (already serialized) and gets parsed once in the preload before the result
 * is exposed to the renderer as `FindResult`. Avoids structured-cloning the
 * full document array across the contextBridge.
 */
export interface FindResultWire {
  documentsJson: string;
  durationMs: number;
  hasMore: boolean;
}

/** `query:count` input. No `maxTimeMS`: the count runs on its own probe
 *  timeout, and the channel's zod schema drops the field. */
export type CountInput = Omit<FindInput, 'limit' | 'skip' | 'projection' | 'sort' | 'cancelToken' | 'maxTimeMS'>;

export interface ExplainInput extends Omit<FindInput, 'limit' | 'skip' | 'cancelToken' | 'maxTimeMS'> {
  verbosity: 'queryPlanner' | 'executionStats' | 'allPlansExecution';
}

/** Verbosity union shared by find-explain and aggregation-explain callers. */
export type ExplainVerbosity = ExplainInput['verbosity'];

// ─── Export all matching (W03 / export-all) ──────────────────────────────────

export interface QueryExportColumn {
  header: string;
  path: string;
}

export interface QueryExportInput extends FindMatchOptions {
  connectionId: string;
  dbName: string;
  collection: string;
  filter: string;
  sort?: string;
  projection?: string;
  /** Builder's own `limit`, if set — capped server-side at the export hard cap. */
  limit?: number;
  /** Builder's own Skip, if set: the export starts where the table does, and `limit` counts from there. */
  skip?: number;
  format: 'json' | 'jsonl' | 'csv';
  relaxed?: boolean;
  /** Required when `format === 'csv'` — the Fields control's visible columns. */
  columns?: QueryExportColumn[];
  defaultName?: string;
}

export interface QueryExportResult {
  path: string | null;
  written: number;
  truncated: boolean;
}

// ─── Import (JSON / JSONL / CSV into an existing collection) ────────────────

export type ImportFormat = 'json' | 'jsonl' | 'csv';

/** What a CSV column's cells become; `skip` leaves the column out of every document. */
export type CsvColumnType = 'string' | 'number' | 'boolean' | 'date' | 'objectId' | 'skip';

export interface CsvColumnMapping {
  /** The file's header cell, checked against the file again at import. A dotted header nests. */
  header: string;
  type: CsvColumnType;
  /** An empty cell stores `null`; otherwise it leaves the field out. */
  emptyAsNull: boolean;
}

/** `data:previewCsv`: what the import dialog shows before a CSV import runs. */
export interface CsvPreview {
  /** Basename only. */
  fileName: string;
  headers: string[];
  /** The first data rows, as parsed; a ragged row stays ragged. */
  rows: string[][];
  /** One per header: the type every non-empty cell in the file converts to. */
  inferred: CsvColumnType[];
}

export interface DataImportInput {
  connectionId: string;
  dbName: string;
  collection: string;
  /** Absolute path the renderer got from `app.pickFile('data-import')`. */
  path: string;
  /** Renderer-generated UUID; lets `data:cancelImport` and progress events target this run. */
  cancelToken?: string;
  /** Required for a `.csv` file, refused for any other: one mapping per header, in file order. */
  csv?: { columns: CsvColumnMapping[] };
}

export interface ImportReport {
  /** Basename only — never the directory the file came from. */
  fileName: string;
  format: ImportFormat;
  inserted: number;
  failed: number;
  /**
   * The first failures. `at` is a 1-based line for JSONL, a 0-based array
   * index for JSON, and a 1-based spreadsheet row for CSV (the header is row 1).
   */
  errors: { at: number; message: string }[];
  /** More documents failed than `errors` lists. */
  errorsTruncated: boolean;
  /** Cancel was requested and the import stopped after its current batch. */
  cancelled: boolean;
  /** Present only when the import was recorded Reversible (≤10,000 landed), for Undo. */
  auditId?: string;
}

/** Pushed once per batch while `data:import` runs. */
export interface DataImportProgressEvent {
  cancelToken: string;
  processed: number;
  inserted: number;
  failed: number;
  bytesRead: number;
  totalBytes: number;
}

// ─── Result view types (W06) ─────────────────────────────────────────────────

export interface LastRunError {
  code: string;
  message: string;
  details?: unknown;
}

export interface LastRun {
  documents: unknown[];
  totalCount?: number;
  durationMs: number;
  ranAt: string;
  error?: LastRunError;
  /**
   * The `queryPlanner` explain of the query that produced `documents`, for the
   * result bar's plan badge. Renderer-memory only: `lastRun` is stripped from
   * every persisted tab write. Absent until the side-fired explain resolves,
   * and when it fails.
   */
  plan?: unknown;
}

// ─── Saved queries (W09) ─────────────────────────────────────────────────────

export type SavedKind = 'find' | 'aggregation' | 'script';

export interface SavedQuerySummary {
  id: string;
  connectionId: string;
  dbName: string;
  collection: string;
  kind: SavedKind;
  name: string;
  updatedAt: string;
  /** Derived from `payload.description` — read-only, populated by the service. */
  description?: string;
}

export interface SavedFindPayload {
  kind: 'find';
  builder: BuilderState;
  queryRaw: string;
  description?: string;
}

export interface SavedAggregationPayload {
  kind: 'aggregation';
  stages: Stage[];
  description?: string;
}

/** A Saved Script (W20 §1). It belongs to a Connection: its row's `dbName` and `collection` are empty. */
export interface SavedScriptPayload {
  kind: 'script';
  source: string;
  /** The Database field. Absent means the Connection's default database. */
  dbName?: string;
  /** The Timeout, in ms. Absent means 60_000. */
  maxTimeMs?: number;
  description?: string;
}

export type SavedPayload = SavedFindPayload | SavedAggregationPayload | SavedScriptPayload;

export interface SavedQuery extends SavedQuerySummary {
  payload: SavedPayload;
  createdAt: string;
}

// ─── Aggregation stages + runner (A02, A04, A06) ─────────────────────────────

export type StageOp =
  | '$match' | '$group' | '$sort' | '$project' | '$addFields'
  | '$limit' | '$skip' | '$count' | '$lookup' | '$unwind'
  | '$replaceRoot' | '$redact' | '$out' | '$merge'
  | '$set' | '$unset'
  | '$facet' | '$bucket' | '$sample' | '$graphLookup'
  | '$unionWith' | '$setWindowFields' | '$geoNear' | '$documents';

export interface Stage {
  id: number;
  op: StageOp | string;
  body: string;
  enabled: boolean;
  note?: string;
}

export interface PipelineState {
  stages: Stage[];
  activeStageId: number | null;
}

export interface AggInput {
  connectionId: string;
  dbName: string;
  collection: string;
  stages: Stage[];
  limit?: number;
  cancelToken?: string;
  allowWrite?: boolean;
}

export interface AggStagePreview {
  stageId: number;
  count?: number;
  sample: unknown[];
}

export interface AggResult {
  rows: unknown[];
  durationMs: number;
  totalCount?: number;
  stageCounts: Record<number, number>;
  stageSamples: Record<number, unknown[]>;
  hasMore: boolean;
}

/**
 * Wire shape for AggResult — see FindResultWire. Only `rows` is large enough
 * to benefit from string-on-wire; stageSamples are bounded to a few docs per
 * stage and stay as objects.
 */
export interface AggResultWire {
  rowsJson: string;
  durationMs: number;
  totalCount?: number;
  stageCounts: Record<number, number>;
  stageSamples: Record<number, unknown[]>;
  hasMore: boolean;
}

export interface PreviewInput {
  connectionId: string;
  dbName: string;
  collection: string;
  stages: Stage[];
  limit?: number;
}

export type AggSaveMode = '$out' | '$merge';

export interface AggMergeOptions {
  whenMatched?: 'replace' | 'keepExisting' | 'merge' | 'fail';
  whenNotMatched?: 'insert' | 'discard' | 'fail';
}

/**
 * What `agg:runAndSave` reports about the target on top of the usual result.
 * `$out` replaces the target, so its total after the run is exactly what was
 * written (`writtenCount`). `$merge` adds to and updates in place whatever the
 * target already holds, so a count of documents written cannot be derived from
 * totals; only the target's size around the run is known (`mergeCounts`).
 * Each is absent when its count could not be read.
 */
export interface AggSaveCounts {
  writtenCount?: number;
  mergeCounts?: { before: number; after: number };
}

export interface AggRunAndSaveInput extends AggInput {
  target: {
    dbName: string;
    collection: string;
    mode: AggSaveMode;
    merge?: AggMergeOptions;
  };
}

export interface AggExplainInput extends AggInput {
  verbosity: 'queryPlanner' | 'executionStats' | 'allPlansExecution';
}

// ─── Recent queries + preview fields (W10) ───────────────────────────────────

export type RecentKind = 'find' | 'aggregation';

export interface RecentQuery {
  id: string;
  connectionId: string;
  dbName: string;
  collection: string;
  kind: RecentKind;
  payload: SavedFindPayload | SavedAggregationPayload;
  ranAt: string;
  durationMs: number;
  resultCount?: number;
  errorCode?: string;
}

// ─── Audit log (X13) ─────────────────────────────────────────────────────────

/** Mirrors the `audit_log.op` CHECK constraint (migrations 012 and 016). */
export type AuditOp =
  | 'insertMany'
  | 'updateOne'
  | 'updateMany'
  | 'deleteOne'
  | 'deleteMany'
  | 'collectionDrop'
  | 'collectionRename'
  | 'collectionModify'
  | 'databaseDrop'
  | 'import';

export type AuditOutcome = 'ok' | 'error' | 'partial';

/**
 * What the audit modal renders — never a document body. `filter` is the EJSON
 * text the Operation was sent; counts are absent when the Operation failed
 * before the server reported them.
 */
export type AuditSummary =
  | { op: 'insertMany'; insertedCount?: number }
  | { op: 'updateOne' | 'updateMany'; filter: string; matchedCount?: number; modifiedCount?: number }
  | { op: 'deleteOne' | 'deleteMany'; filter: string; deletedCount?: number }
  | { op: 'collectionRename'; fromName: string; toName: string }
  | { op: 'collectionDrop' | 'databaseDrop' }
  /** Which groups of options were changed, never their values: a validator can embed sample literals. */
  | { op: 'collectionModify'; changed: Array<'validator' | 'validationLevel' | 'validationAction' | 'view'> }
  /** `format` is absent when the import failed before its file was read. `cancelled` is absent unless true. */
  | { op: 'import'; fileName: string; format?: ImportFormat; insertedCount?: number; failedCount?: number; cancelled?: boolean };

export interface AuditEntry {
  id: string;
  connectionId: string;
  dbName: string;
  /** Null only for `databaseDrop`. */
  collection: string | null;
  op: AuditOp;
  summary: AuditSummary;
  outcome: AuditOutcome;
  errorCode?: string;
  ranAt: string;
  durationMs: number;
  /**
   * Undo is still on offer: a Pre-image was captured, is still held, and has
   * not been used. False once the entry is undone or its Pre-image is swept.
   */
  reversible: boolean;
  undoneAt?: string;
}

export interface UndoResult {
  restored: number;
  skipped: number;
}

export interface AuditListInput {
  connectionId: string;
  dbName?: string;
  collection?: string;
  limit?: number;
  /** `ranAt` cursor: only entries strictly older are returned. */
  before?: string;
}

/**
 * A Table-view column addressed by a dotted path into each document rather
 * than a literal top-level key (T2.5, AC8). v1 is a plain accessor — no
 * expression evaluation. `label` defaults to `path` when unset.
 */
export interface ComputedColumn {
  id: string;
  path: string;
  label?: string;
}

/**
 * Table-view column show/hide/reorder/computed-column configuration (T2.5).
 * Persisted per-tab, like `columns` (widths) — not a per-collection
 * preference. All fields optional so existing persisted `state_json`
 * (written before this field existed) deserializes as "no config": all
 * derived columns visible, in their natural order.
 */
export interface TableColumnConfig {
  /** Explicit field order. Fields not listed append after these, in their
   * naturally-derived order (so schema drift never hides new fields). */
  order?: string[];
  /** Field names hidden from the header + body. */
  hidden?: string[];
  /** User-added dotted-path accessor columns, appended after derived ones. */
  computed?: ComputedColumn[];
}

/** A whole find query, as a tab holds it. */
export interface LastQuery {
  queryRaw: string;
  builder: BuilderState;
}

/**
 * Per-tab state for a collection tab. Persisted as JSON via `workspace_tabs`,
 * except the result-bearing fields (`lastRun`, `aggregation.lastRun`), which
 * are renderer-memory only: main strips them before every write because they
 * hold documents from the user's databases.
 *
 * The tab now hosts three sub-views (Documents / Aggregation / Schema). Fields
 * scoped to the Documents view stay at the top level for backwards-compat with
 * existing persisted state; Aggregation and Schema state are nested.
 */
export interface CollectionTabState {
  /** Which sub-view is visible. Defaults to 'documents'. */
  activeView?: CollectionView;
  view: ResultViewMode;
  builder: BuilderState;
  /** Canonical filter text (W13 §8) — required, defaults to `'{}'`. */
  queryRaw: string;
  /**
   * The filter drawer's own tree, kept with the `queryRaw` it was last
   * consistent with (W13 §5.7). It carries what the text cannot: switched-off
   * and still-blank rows, so they survive a tab switch. Used to seed the
   * drawer only while `queryRaw` still equals the recorded text and the tree
   * prints back to it. An outside edit to the text made while the drawer is
   * open clears it; one made with the drawer closed only leaves it unused
   * while the text differs. Optional, so
   * tabs persisted before it restore as if there were no draft.
   */
  filterDraft?: { root: GroupNode; queryRaw: string };
  page: number;
  pageSize: number;
  totalCount?: number;
  lastRunHasMore?: boolean;
  /**
   * `resultQueryKey` of the last query that reached the server. Differing from
   * the current one means the query was edited since, which sends the next
   * Run back to the first page (W07 §3). Absent until a tab's first run.
   */
  lastRunQueryKey?: string;
  /** The last query the server answered in this tab: what "Revert to last valid query" loads. */
  lastValidQuery?: LastQuery;
  /**
   * The tab's query was loaded from an Agent's call, by Open as query or a
   * History Load (X30 §5.2, §9), and the user has not run it since. Such a
   * tab never runs by itself: not on landing, not on a connect, and not as
   * the tab restored in front at launch. The user's first Run clears it.
   * Absent on tabs persisted before it, which restore as before.
   */
  agentSeeded?: boolean;
  /**
   * The tab was opened without a query, by a `latelier://` link (X32 §6) or
   * Open collection on an Agent surface (X30 §5.2), and the user has not run
   * it since. Held back from every automatic run as `agentSeeded` is, and
   * cleared by the first Run too, but it says nothing about an Agent: a link
   * need not come from one, so the strip shows no tag for it. Absent on tabs
   * persisted before it, which restore as before.
   */
  heldUnrun?: boolean;
  /** Never persisted — see the interface doc. Absent on a restored tab. */
  lastRun?: LastRun;
  columns?: Record<string, { width: number }>;
  expandedRows?: Record<string, boolean>;
  /** Table-view column show/hide/reorder/computed config (T2.5). */
  columnConfig?: TableColumnConfig;
  activeBuilderTab: BuilderTab;
  /**
   * W05 §9.2 "Keep options expanded": the query options show as the grid under
   * the Filter Bar row instead of as pills. Per tab, and off unless set.
   */
  optionsExpanded?: boolean;
  /**
   * How the JSON view writes a document: shell form (`ObjectId("…")`, the
   * default) or Canonical EJSON. Display only; copying has its own format.
   */
  jsonDisplay?: 'shell' | 'canonical';
  /** Persisted reference-drawer stack; restored when the user revisits this tab. */
  referenceDrawer?: PersistedDrawerState;
  /** Aggregation sub-view state. Lazily populated when the user opens it. */
  aggregation?: AggregationTabState;
  /** Schema sub-view state. Lazily populated when the user opens it. */
  schema?: SchemaTabState;
  /** Live sub-view choices (W21 §2). The feed itself is never persisted. */
  live?: LiveTabState;
}

/**
 * Per-tab state for an aggregation tab.
 */
export interface AggregationLastRun {
  rows: unknown[];
  durationMs: number;
  ranAt: string;
  stageCounts: Record<number, number>;
  stageSamples: Record<number, unknown[]>;
  hasMore?: boolean;
  error?: LastRunError;
  /** `pipelineSigs(...).byStage` of the run, so a later edit can mark its counts and samples stale. Renderer-only, like the run itself. */
  stageSigs?: Record<number, string>;
  /** `pipelineSigs(...).pipeline` of the run, for the Output row's staleness. */
  pipelineSig?: string;
}

export interface AggregationTabState {
  name?: string;
  savedId?: string;
  stages: Stage[];
  /** The card the preview shows; also the one expanded card unless `multiOpen`. */
  activeStageId: number | null;
  /** Several stage cards may be expanded at once. Absent means the single-open accordion. */
  multiOpen?: boolean;
  /** The expanded cards while `multiOpen`. */
  openStageIds?: number[];
  outputHeight: number;
  outputView: ResultViewMode;
  /** Never persisted (rows and stage samples are user documents). */
  lastRun?: AggregationLastRun;
  dirty?: boolean;
  /**
   * The pipeline came from an Agent's call, by Open as query (X30 §5.2), and
   * the user has not run it since; the tab strip tags it. Kept apart from
   * `CollectionTabState.agentSeeded`, which holds the find's auto-run back:
   * a seeded pipeline must not hold back the tab's own find. The pipeline's
   * first Run clears it.
   */
  agentSeeded?: boolean;
}

/**
 * Per-tab state for the Schema sub-view (sample-based field-type summary).
 * `entries` is rebuilt from a sample of recent documents on open / refresh.
 */
export interface SchemaSampleEntry {
  /** Dotted field path. Top-level fields have no dots. */
  path: string;
  /**
   * Every way the sample spelled `path`, as field names from the root. Present
   * only when one of those names holds a dot of its own (`["a.b"]`), which
   * `path` alone cannot tell from nesting (`["a", "b"]`).
   */
  segmentations?: string[][];
  /** Frequency in [0, 1] across the sampled documents. */
  frequency: number;
  /** BSON-shaped type histogram (counts), e.g. { string: 8, null: 2 }. */
  types: Record<string, number>;
  /**
   * Distinct scalar values seen on this path in the sample. A count, never the
   * values: `entries` is persisted with the tab. Absent when no scalar was seen.
   */
  distinct?: number;
  /**
   * Min, max and average over the sample's `number`/`long`/`decimal`
   * occurrences of this path. Absent when none was finite. Dropped before
   * persisting for a secret-named path.
   */
  numeric?: { min: number; max: number; avg: number };
}

export interface SchemaTabState {
  /** The selector's size, which the next `meta:sampleSchema` will request. */
  sampleSize: number;
  /** Distinct documents used to build `entries` (may be < sampledOf). */
  sampledCount?: number;
  /** The size `entries` was requested at. Absent on a sample persisted before it was recorded. */
  sampledOf?: number;
  entries?: SchemaSampleEntry[];
  ranAt?: string;
  durationMs?: number;
  errorMessage?: string;
}

/** A Saved Script's name and content as a tab last read or wrote them (W20 §3.1). */
export type StoredScript = Pick<SavedScriptPayload, 'source' | 'dbName' | 'maxTimeMs'> & { name: string };

/**
 * Per-tab state for a script tab (W12). `source` is the editor buffer;
 * `lastResult` / `lastError` are renderer-memory only: main strips them before
 * every `state_json` write, so the run output does not survive a relaunch.
 */
export interface ScriptTabState {
  /** Tab title shown in the strip. Defaulted on creation, user-renamable. */
  title: string;
  /** Editor buffer. UTF-8. */
  source: string;
  /** Default db for the `db` proxy at run time. Blank means the
   *  connection's default database, else `test`. Scripts can also call
   *  `use("...")` themselves. */
  dbName?: string;
  /** Hard ceiling, ms. Toolbar knob: 15_000 / 60_000 / 300_000 /
   *  86_400_000 ("no limit"). Defaults to 60_000. */
  maxTimeMs?: number;
  /** The Saved Script this tab is linked to (W20). */
  savedId?: string;
  /** What that Saved Script holds; the tab has unsaved changes while it differs. Set with `savedId`. */
  stored?: StoredScript;
  /** Most recent successful run. Mutually exclusive with lastError. Never persisted. */
  lastResult?: ScriptRunResultWire;
  /** Most recent failed run. Mutually exclusive with lastResult. Never persisted. */
  lastError?: { code: string; message: string };
  /** Editor / result split height, px. */
  resultPanelHeight?: number;
  /** Persisted view mode for array-of-docs results. Tree/JSON/Table. */
  resultView?: ResultViewMode;
  /** Persisted column widths for the Table view of array results. */
  resultColumns?: Record<string, { width: number }>;
  /** Persisted row-expansion state for the Tree view of array results. */
  resultExpandedRows?: Record<string, boolean>;
}

interface WorkspaceTabBase {
  id: string;
  connectionId: string;
  position: number;
  isActive: boolean;
  openedAt: string;
  pinned: boolean;
}

export interface CollectionTab extends WorkspaceTabBase {
  kind: 'collection';
  dbName: string;
  collection: string;
  state: CollectionTabState;
}

export interface ScriptTab extends WorkspaceTabBase {
  kind: 'script';
  /** Empty string for script tabs — the SQL columns are required, but
   *  scripts don't bind to a db/collection at the row level. The active
   *  db lives in `state.dbName`. */
  dbName: string;
  collection: string;
  state: ScriptTabState;
}

export type ServerSection = 'overview' | 'monitor' | 'collections' | 'users' | 'roles';

export interface ServerTabState {
  section: ServerSection;
}

/** One per Connection (C05 §11). `dbName` / `collection` are empty, as for a script tab. */
export interface ServerTab extends WorkspaceTabBase {
  kind: 'server';
  dbName: string;
  collection: string;
  state: ServerTabState;
}

export type WorkspaceTab = CollectionTab | ScriptTab | ServerTab;

// ─── Script tab IPC (W12) ───────────────────────────────────────────────────

export interface ScriptRunInput {
  connectionId: string;
  /** Blank or absent means the connection's default database, else `test`. */
  dbName?: string;
  source: string;
  /** Renderer-supplied UUID; used by `script:cancel`. */
  cancelToken?: string;
  /** Hard ceiling so a runaway script can't pin the main process. */
  maxTimeMs?: number;
  /** EJSON canonical (false) vs relaxed (true). Default false to match
   *  the rest of the app. */
  ejsonRelaxed?: boolean;
}

export interface ScriptRunResultWire {
  /** EJSON-encoded last-expression value. May be a JSON array, object,
   *  or scalar. `null` when the script produced no value. */
  valueJson: string | null;
  /** Concatenated `print()` / `printjson()` output, capped at 64 KB. */
  printBuffer: string;
  durationMs: number;
}

// ─── Document references (X05) ───────────────────────────────────────────────

/**
 * A rule says: when the renderer encounters `sourceField` inside a document
 * from `sourceDb.sourceCollection`, treat its value as a pointer to
 * `targetDb.targetCollection.targetField` and offer to load the referenced
 * document on demand. Purely a UI affordance — the underlying data is never
 * joined or mutated.
 */
export interface ReferenceRule {
  id: string;
  /** Who the rule belongs to: one Connection, or a Connection Family it shares across its members. */
  owner: SettingOwner;
  sourceDb: string;
  sourceCollection: string;
  /** Dotted field path on the source document (e.g. `contact_id`, `items.productId`). */
  sourceField: string;
  targetDb: string;
  targetCollection: string;
  /** Target field to match against (default `_id`). */
  targetField: string;
  /** Fields to fetch from the target doc. Empty = fetch the whole document. */
  projection: string[];
  /** Optional title template — `{name}` / `{email}` placeholders expand against the resolved doc. */
  displayTemplate?: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ReferenceRuleCreateInput {
  owner: SettingOwner;
  sourceDb: string;
  sourceCollection: string;
  sourceField: string;
  targetDb: string;
  targetCollection: string;
  targetField?: string;
  projection?: string[];
  displayTemplate?: string;
  enabled?: boolean;
}

export type ReferenceRuleUpdateInput = Partial<
  Pick<
    ReferenceRule,
    | 'targetDb'
    | 'targetCollection'
    | 'targetField'
    | 'projection'
    | 'displayTemplate'
    | 'enabled'
  >
>;

// ─── Connection Families (X23) ───────────────────────────────────────────────

export interface ConnectionFamily {
  id: string;
  /** Unique (case-insensitive), trimmed, 1-80 characters. */
  name: string;
  /** Connection ids, sorted by Connection name via `localeCompare`. */
  memberIds: string[];
  createdAt: string;
  updatedAt: string;
}

/** Who a stored setting belongs to. Exactly one. */
export type SettingOwner = { connectionId: string } | { familyId: string };

/** How a rule or Row Summary reached the Connection that is reading it. */
export type SettingOrigin = 'local' | 'shared' | 'override';

/** Who wrote a Note: the user, or an Agent (X31 §2). */
export type NoteAuthorKind = 'user' | 'agent';
/** What the value scan can find in Note text (X31 §3). */
export type NoteValueKind = 'email' | 'objectId' | 'uuid' | 'digits';

/** A Note as stored. `collection` and `field` are '' for "not this level"; `text` is '' on a hidden Override. */
export interface Note {
  id: string;
  owner: SettingOwner;
  dbName: string;
  collection: string;
  field: string;
  text: string;
  hidden: boolean;
  reviewed: boolean;
  authorKind: NoteAuthorKind;
  authorTokenId: string | null;
  authorName: string | null;
  createdAt: string;
  updatedAt: string;
}

/** How many of an Agent's Unreviewed Notes are stored but cannot be opened. They are deleted with the rest. */
export interface UnreadableUnreviewed {
  tokenId: string;
  count: number;
}

/** Unreviewed Notes whose text opens, and the ones that do not, per Agent. */
export interface UnreviewedNotesList {
  notes: Note[];
  unreadable: UnreadableUnreviewed[];
}

/** A Note as a Connection sees it once its own Notes and its Family's are resolved. */
export interface EffectiveNote extends Note {
  origin: SettingOrigin;
  /** On an `override`, the shared Note it replaces. */
  sharedNoteId?: string;
}

export interface NotesListInput {
  connectionId: string;
  dbName?: string;
  collection?: string;
}
export interface NotesSetInput {
  owner: SettingOwner;
  dbName: string;
  collection?: string;
  field?: string;
  text: string;
  /** The user saw the value warning and chose Save anyway. */
  allowDetected?: boolean;
}
export type NotesOverridePatch = { text: string; allowDetected?: boolean } | { hidden: true };
export interface NotesOverrideInput {
  connectionId: string;
  sharedNoteId: string;
  patch: NotesOverridePatch;
}
export interface NotesCopyToCollectionInput {
  connectionId: string;
  dbName: string;
  from: string;
  to: string;
}
export interface NotesCopyResult {
  copied: number;
  skipped: number;
}
/** `notes:changed-event`: a hint to list again, never the text. */
export interface NotesChangedEvent {
  connectionId?: string;
  familyId?: string;
}
/** `details` of the VALIDATION a value-scan hit raises on `notes:set` and `notes:override`. */
export interface NoteValueDetails {
  kinds: NoteValueKind[];
}

/** What a Connection actually uses once its own rules and its Family's are resolved. */
export interface EffectiveReferenceRule extends ReferenceRule {
  origin: SettingOrigin;
  /** On an `override`, the shared rule it replaces. */
  sharedRuleId?: string;
}

/** The fields a collapsed Tree row shows, saved per Collection. */
export interface RowSummary {
  id: string;
  owner: SettingOwner;
  dbName: string;
  collection: string;
  /** Dotted paths, 1-4 entries, no duplicates, never `_id`. */
  fields: string[];
  updatedAt: string;
}

export interface EffectiveRowSummary extends RowSummary {
  origin: SettingOrigin;
  /** On an `override`, the shared Row Summary it replaces. */
  sharedId?: string;
}

export interface FamilyCreateInput {
  name: string;
  memberIds?: string[];
}

export interface FamilyRenameInput {
  id: string;
  name: string;
}

export interface FamilySetMembershipInput {
  connectionIds: string[];
  /** The Family to join, or `null` to leave the current one. */
  familyId: string | null;
  /** Copy the shared settings a leaving Connection has no Override for onto it as local ones. */
  keepAsLocal?: boolean;
}

export interface FamilyDeleteInput {
  id: string;
  /** Copy the shared settings onto every member as local ones before they go. */
  keepAsLocal: boolean;
}

/** The members whose own row replaces one shared setting. */
export interface FamilyRuleOverride {
  ruleId: string;
  connectionIds: string[];
}

export interface FamilyRowSummaryOverride {
  summaryId: string;
  connectionIds: string[];
}

export interface FamilyNoteOverride {
  noteId: string;
  /** Members holding their own row for the Note's target, a hidden Override included. */
  connectionIds: string[];
}

export interface FamilyOverrides {
  rules: FamilyRuleOverride[];
  rowSummaries: FamilyRowSummaryOverride[];
  notes: FamilyNoteOverride[];
}

/** What a Family itself owns: the shared Reference Rules, Row Summaries and Notes, whoever overrides them. */
export interface FamilySettings {
  rules: ReferenceRule[];
  rowSummaries: RowSummary[];
  notes: Note[];
}

// ─── Family Export (X24) ─────────────────────────────────────────────────────

export type FamilyExportItemKind = 'rule' | 'rowSummary' | 'note';

/** One shared setting as the Apply flow shows it. `key` is its natural key and what a resolution is filed under. */
export interface FamilyExportItem {
  key: string;
  kind: FamilyExportItemKind;
  dbName: string;
  collection: string;
  /** The source field, on a rule. */
  field?: string;
  /** What the setting does, in words: the target and projection of a rule, the fields of a Row Summary. */
  detail: string;
}

export interface FamilyExportInput {
  familyId: string;
}

export type FamilyExportResult =
  | { saved: false }
  | { saved: true; path: string; ruleCount: number; rowSummaryCount: number; noteCount: number };

export type FamilyReadExportResult =
  | { cancelled: true }
  | { cancelled?: undefined; token: string; familyName: string; ruleCount: number; rowSummaryCount: number; noteCount: number };

/** Where an Apply lands: any existing Family, or a new one made with this name. */
export type FamilyApplyTarget = { familyId: string } | { newName: string };

export interface FamilyApplyPlanInput {
  token: string;
  target: FamilyApplyTarget;
}

export interface FamilyApplyConflict {
  key: string;
  current: FamilyExportItem;
  incoming: FamilyExportItem;
}

export interface FamilyApplyPlan {
  added: FamilyExportItem[];
  unchanged: FamilyExportItem[];
  conflicts: FamilyApplyConflict[];
}

export type FamilyApplyChoice = 'keep' | 'take';

export interface FamilyApplyInput {
  token: string;
  target: FamilyApplyTarget;
  /** One choice per conflict of the plan, filed under the conflict's `key`. */
  resolutions: Record<string, FamilyApplyChoice>;
}

/** A member whose own row hides a setting this Apply added or replaced. */
export interface FamilyApplyOverriddenBy {
  connectionId: string;
  keys: string[];
  items: FamilyExportItem[];
}

export interface FamilyApplyResult {
  familyId: string;
  added: number;
  replaced: number;
  kept: number;
  unchanged: number;
  /** Notes written by this Apply, and how many of those look like they hold a value (an email, an id). */
  notesAdded: number;
  notesFlagged: number;
  overriddenBy: FamilyApplyOverriddenBy[];
}

export interface RefsOverrideInput {
  connectionId: string;
  sharedRuleId: string;
  /** Applied on top of the shared rule; `{ enabled: false }` switches it off on this Connection only. */
  patch: ReferenceRuleUpdateInput;
}

export interface RowSummaryGetInput {
  connectionId: string;
  dbName: string;
  collection: string;
}

export interface RowSummarySetInput {
  owner: SettingOwner;
  dbName: string;
  collection: string;
  fields: string[];
}

export interface RowSummaryClearInput {
  owner: SettingOwner;
  dbName: string;
  collection: string;
}

export interface ReferenceResolveInput {
  ruleId: string;
  /**
   * The Connection to read the target through. Required for a rule a Family
   * owns, since the rule alone names no server; for a Connection-owned rule it
   * may be left out and defaults to the owner.
   */
  connectionId?: string;
  /** EJSON canonical string of the field's value (ObjectId, string, etc.). */
  valueEjson: string;
}

export interface ReferenceResolveResult {
  ruleId: string;
  found: boolean;
  /**
   * EJSON-encoded matched docs (already projected). Empty when no match.
   *
   * For scalar source values this is a 0- or 1-element array. For array
   * source values (e.g. `item_ids: [ObjectId, ObjectId, …]`) the resolver
   * runs `$in` against the target field and returns every match in the
   * source array's order; source values that match nothing are silently
   * dropped. A document the server matched that pairs with no source value
   * (the server compares numbers across types, a key does not) follows the
   * ordered ones, so a match is never lost.
   */
  documents: unknown[];
  durationMs: number;
}

export interface ReferenceAutodetectInput {
  connectionId: string;
  dbName: string;
  collection: string;
  /** Optional sample docs the caller already has on hand (lastRun). */
  sampleDocs?: unknown[];
}

export interface ReferenceAutodetectCandidate {
  sourceField: string;
  targetDb: string;
  targetCollection: string;
  targetField: string;
  /** True when a rule already exists for this source field. */
  alreadyConfigured: boolean;
}

/**
 * Persisted shape of a single drawer frame. The rule is snapshotted so the
 * drawer can render its breadcrumb / projection without an extra IPC fetch
 * on tab rehydrate; the value is stored as canonical EJSON for portability.
 */
export interface PersistedReferenceFrame {
  id: string;
  rule: ReferenceRule;
  valueEjson: string;
  label: string;
  /** The Connection the frame was opened on; a frame saved without one belongs to its tab's. */
  connectionId?: string;
}

export interface PersistedDrawerState {
  stack: PersistedReferenceFrame[];
}

export type FeatureHintId =
  | 'run.execute'
  | 'refs.configure'
  | 'tabs.pin'
  | 'saved.create'
  | 'palette.discover'
  | 'suggestions.keyboard'
  | 'startup.restore'
  | 'monitor.live'
  | 'monitor.profiler'
  | 'indexes.usage'
  | 'find.options'
  | 'agents.share'
  | 'aggregation.preview';

export interface FeatureHintDismissalState {
  dismissedIds: FeatureHintId[];
  resetAt?: string;
}

// ─── First steps (X06 §9) ────────────────────────────────────────────────────

export type FirstStepId =
  | 'open-collection'
  | 'run-query'
  | 'preview-stage'
  | 'follow-reference'
  | 'find-action';

/** Never holds the name of a Connection, Database or Collection. */
export interface FirstStepsState {
  done: FirstStepId[];
  collapsed: boolean;
  hidden: boolean;
}

// ─── Indexes (C09) ───────────────────────────────────────────────────────────

/** Sort direction or specialised index type for a single keyed field. */
export type IndexFieldDirection =
  | 1
  | -1
  | 'text'
  | 'hashed'
  | '2d'
  | '2dsphere'
  | 'geoHaystack';

export interface IndexInfo {
  /** Server-assigned name (`_id_`, `name_1_age_-1`, or user-given). */
  name: string;
  /** Insertion-ordered field → direction array; preserves compound key order. */
  key: Array<{ field: string; direction: IndexFieldDirection }>;
  /** True for the implicit `{ _id: 1 }` index (cannot be dropped). */
  isIdIndex: boolean;
  unique: boolean;
  sparse: boolean;
  hidden: boolean;
  /** TTL in seconds — present iff this is a TTL index. */
  expireAfterSeconds?: number;
  /** EJSON-canonical string of `partialFilterExpression`, when set. */
  partialFilterExpression?: string;
  /** EJSON-canonical string of `collation`, when set. */
  collation?: string;
  /** Index version (driver field `v`). */
  version: number;
  /** Best-effort byte size from `$collStats.indexSizes`. Absent on fallback. */
  sizeBytes?: number;
  /** Best-effort access stats from `$indexStats`. Absent if unauthorized. */
  usage?: {
    ops: number;
    since: string;
  };
}

export interface IndexCreateInput {
  connectionId: string;
  dbName: string;
  collection: string;
  /** Insertion order is preserved → drives compound key order on the server. */
  fields: Array<{ field: string; direction: IndexFieldDirection }>;
  options: {
    name?: string;
    unique?: boolean;
    sparse?: boolean;
    expireAfterSeconds?: number;
    /** EJSON canonical string. */
    partialFilterExpression?: string;
    /** EJSON canonical string. */
    collation?: string;
  };
}

export interface IndexDropInput {
  connectionId: string;
  dbName: string;
  collection: string;
  name: string;
}

// ─── Collection / database admin (T1.1) ──────────────────────────────────────

export type ValidationLevel = 'off' | 'strict' | 'moderate';
/** `errorAndLog` is newer than MongoDB 8.0: 8.0.5 refuses it in `collMod` as an invalid enum value. */
export type ValidationAction = 'error' | 'warn' | 'errorAndLog';

export interface CollectionCreateOptions {
  capped?: boolean;
  /** Bytes; required by the driver when `capped` is true. */
  size?: number;
  /** Max document count for a capped collection. */
  max?: number;
  timeseries?: {
    timeField: string;
    metaField?: string;
    granularity?: 'seconds' | 'minutes' | 'hours';
  };
  /** Seconds after which time-series documents expire. */
  expireAfterSeconds?: number;
  /** EJSON canonical string. */
  collation?: string;
  /** EJSON canonical string — `{ $jsonSchema: {...} }` or a query-style validator. */
  validator?: string;
  validationLevel?: ValidationLevel;
  validationAction?: ValidationAction;
  /** Makes a view on this collection of the same database; `pipeline` needs it. */
  viewOn?: string;
  /** EJSON canonical array of stages; write stages are refused. */
  pipeline?: string;
  /** Clustered collection keyed on `_id` (MongoDB 5.3+); excludes capped, timeseries and views. */
  clustered?: boolean;
  /** Optional name of the clustered index. */
  clusteredIndexName?: string;
}

export interface CollectionCreateInput {
  connectionId: string;
  dbName: string;
  collection: string;
  options: CollectionCreateOptions;
}

/**
 * `collMod` on an existing collection: either its validation rules or, for a
 * view, its definition (`viewOn` and `pipeline` together), never both at once.
 */
export interface CollectionModifyOptions {
  /** EJSON canonical document; `'{}'` clears the rules. */
  validator?: string;
  validationLevel?: ValidationLevel;
  validationAction?: ValidationAction;
  viewOn?: string;
  /** EJSON canonical array of stages. */
  pipeline?: string;
}

export interface CollectionModifyInput {
  connectionId: string;
  dbName: string;
  collection: string;
  options: CollectionModifyOptions;
}

export interface CollectionDropInput {
  connectionId: string;
  dbName: string;
  collection: string;
}

export interface CollectionRenameInput {
  connectionId: string;
  dbName: string;
  /** Current collection name. */
  collection: string;
  /** New name — same database only. */
  newName: string;
}

export interface DatabaseDropInput {
  connectionId: string;
  dbName: string;
}

// ─── Users (C10) ─────────────────────────────────────────────────────────────

export type AuthMechanism =
  | 'SCRAM-SHA-1'
  | 'SCRAM-SHA-256'
  | 'MONGODB-X509'
  | 'PLAIN'
  | 'GSSAPI'
  | 'MONGODB-AWS'
  | 'MONGODB-OIDC';

export interface UserRoleRef {
  role: string;
  db: string;
}

export interface UserInfo {
  /** Storage db (where the user record lives). */
  db: string;
  username: string;
  /** Mechanism list as configured on the user. */
  mechanisms: AuthMechanism[];
  roles: UserRoleRef[];
  /** EJSON canonical string of `customData`, when set. */
  customData?: string;
  /** True when the user is configured only for non-password mechanisms. */
  external: boolean;
}

export interface RoleInfo {
  role: string;
  db: string;
  isBuiltin: boolean;
  /** Direct parents only — what `createRole`/`updateRole` take as `roles`. */
  roles: UserRoleRef[];
  /** Transitive closure of `roles`; display only, never sent back on save. */
  inheritedRoles: UserRoleRef[];
  /** EJSON canonical array of the role's own (non-inherited) privileges. */
  privileges?: string;
}

export interface RoleCreateInput {
  connectionId: string;
  dbName: string;
  role: string;
  /** EJSON canonical array of privilege documents; may be `[]`. */
  privileges: string;
  /** Inherited roles; may be empty. */
  roles: UserRoleRef[];
}

export interface RoleUpdateInput {
  connectionId: string;
  dbName: string;
  role: string;
  patch: {
    /** EJSON canonical array. Replaces the privilege list if present. */
    privileges?: string;
    /** Replaces the inherited-role list if present. */
    roles?: UserRoleRef[];
  };
}

export interface RoleDropInput {
  connectionId: string;
  dbName: string;
  role: string;
}

export interface UserCreateInput {
  connectionId: string;
  /** Auth db — where the user record lives. */
  dbName: string;
  username: string;
  /**
   * Plaintext password. Encrypted in transport by Electron contextBridge.
   * NEVER persisted by L'Atelier; passed straight to MongoDB and then dropped.
   */
  password: string;
  roles: UserRoleRef[];
  /** Defaults to ['SCRAM-SHA-256'] when omitted. */
  mechanisms?: AuthMechanism[];
  /** EJSON canonical string. */
  customData?: string;
}

export interface UserUpdateInput {
  connectionId: string;
  dbName: string;
  username: string;
  patch: {
    /** Replaces the role array if present. */
    roles?: UserRoleRef[];
    /** Plaintext — same caveat as create. Omit to leave unchanged. */
    password?: string;
    /** EJSON canonical string. Omit to leave unchanged. */
    customData?: string;
    /** Replaces the mechanism list. */
    mechanisms?: AuthMechanism[];
  };
}

export interface UserDropInput {
  connectionId: string;
  dbName: string;
  username: string;
}

// ─── Monitor tab (C06 §9) ────────────────────────────────────────────────────

/** One row of `$currentOp`, trimmed to what the Monitor table shows. */
export interface CurrentOpSummary {
  /**
   * `String()` of the server's opid: a number on mongod, `"shard:id"` on mongos.
   * Absent on a row the server gives no opid; such a row cannot be killed.
   */
  opid?: string;
  op: string;
  ns?: string;
  secsRunning?: number;
  client?: string;
  desc?: string;
  planSummary?: string;
  /**
   * Canonical EJSON of the op's command, secret-named fields masked. Past 2000
   * code points it is cut and ends in "… (truncated)", so it is not always valid JSON.
   */
  command: string;
}

export interface CurrentOpInput {
  connectionId: string;
  activeOnly?: boolean;
  minSecsRunning?: number;
}

export type ProfileLevel = 0 | 1 | 2;

export interface ProfileStatus {
  level: ProfileLevel;
  slowms: number;
}

// ─── Mongo shell pane (W11) ──────────────────────────────────────────────────

export interface ShellSessionInfo {
  sessionId: string;
  connectionId: string;
  dbName?: string;
  startedAt: string;
}

/**
 * `prompt` carries no data: the REPL is ready for another line, so one
 * previously written line has finished (its result, if any, was already sent).
 */
export type ShellOutputKind = 'stdout' | 'stderr' | 'prompt' | 'exit';

export interface ShellOutputEvent {
  sessionId: string;
  kind: ShellOutputKind;
  /** Present for stdout/stderr. Plain text (CSI-stripped). */
  data?: string;
  /** Present only when kind === 'exit'. */
  exitCode?: number | null;
  /** Present only when kind === 'exit' and the process was signalled. */
  signal?: string | null;
}

// ─── Live tail (W21) ─────────────────────────────────────────────────────────

export type LiveOp = 'insert' | 'update' | 'replace' | 'delete';

export interface LiveTabState {
  /** The filter box's text, in Shell Syntax. Blank is no filter. */
  filter: string;
  /** Kinds the feed leaves out. */
  hidden: LiveOp[];
}

export interface LiveChange {
  /** 1, 2, 3… within its stream. */
  seq: number;
  op: LiveOp;
  /** The server's wall clock (MongoDB 6.0 and later), else when main received it. ISO-8601. */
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
  /** Over the per-change limit, so its document and values were left out. */
  tooLarge?: true;
}

export interface LiveStartInput {
  /** Renderer-generated UUID, so a batch or a Stop that crosses the answer still finds its feed. */
  streamId: string;
  connectionId: string;
  dbName: string;
  collection: string;
  /** Canonical EJSON query document on the changed document; blank or `{}` is none. */
  filter: string;
}

export interface LiveEnd {
  reason: 'disconnected' | 'dropped' | 'renamed' | 'error';
  message?: string;
}

/** One batch of a stream's changes, pushed at most every 100 ms. */
export interface LiveBatch {
  streamId: string;
  changes: LiveChange[];
  /** Changes dropped since the last batch because they came faster than they can be shown. */
  skipped: number;
  /** In the last batch of a stream the user did not stop. */
  end?: LiveEnd;
}

/**
 * What the renderer may know about auto-update (X22 §1). `ready` is sticky: no
 * later check, timer or error moves the state away from it. `failed` comes only
 * from a check the user started; a background failure is a log line.
 */
export type UpdateState =
  | { status: 'off'; reason: 'development' | 'linux' }
  | { status: 'idle' }
  | { status: 'checking'; lastCheckedAt: string | null }
  | { status: 'up-to-date'; lastCheckedAt: string }
  | { status: 'downloading'; version: string; percent: number; lastCheckedAt: string }
  | {
      status: 'ready';
      version: string;
      highlights: string[];
      changeCount: number | null;
      releaseUrl: string;
      lastCheckedAt: string;
      /** When the download finished (ISO-8601). */
      downloadedAt: string;
    }
  | { status: 'failed'; message: string; lastCheckedAt: string | null };

// ─── Agent Access (X27) ──────────────────────────────────────────────────────

/** A named Agent Token as the renderer sees it: never the token or its hash. */
export interface AgentTokenInfo {
  id: string;
  name: string;
  createdAt: string;
  lastUsedAt?: string;
  /** Stored sessions of this Agent, live and ended (X27 §17.7). */
  sessionCount: number;
  /** Of those, the ended ones with no call. */
  emptySessionCount: number;
  /** "Save Notes without asking" (X31 §6.1): set only after main's own dialog. */
  saveNotesUnreviewed: boolean;
  /** The Unreviewed Notes this Agent saved that are still in place. */
  unreviewedNoteCount: number;
}

/**
 * What a share-time `connectionStatus` check concluded about the database
 * user. `no-auth` and `failed` never read as a pass.
 */
export interface PrivilegeResult {
  kind: 'read-only' | 'beyond-read' | 'no-auth' | 'failed';
  roles: string[];
  errorCode?: string;
}

/** Why an Agent session ended (X27 §16.2). */
export type AgentSessionEndReason = 'client-closed' | 'user-ended' | 'token-revoked' | 'access-off' | 'app-quit' | 'unknown';

/**
 * A live Agent session, as the renderer sees it. Names, client info and the
 * folder came from the Agent's side: text only, never markup or a link.
 */
export interface AgentSessionInfo {
  id: string;
  tokenId: string;
  tokenName: string;
  clientName: string | null;
  clientVersion: string | null;
  /** The bridge's working folder in display form (home as `~`), or null when it reported none. Reported, not proven. */
  folder: string | null;
  startedAt: string;
  /** Agent Read Log rows this session wrote, refusals included; a paused call's asking round is not one. */
  callCount: number;
  /** Rows whose outcome is a refusal (X27 §17.5): a policy decision, not a fault. */
  refusedCount: number;
  /** Rows whose outcome is a runtime failure (X27 §17.5): `TIMEOUT`, `DB_ERROR` and the rest. */
  failedCount: number;
  lastCallAt: string | null;
}

/** A stored session, live or ended, from `agentAccess:list-sessions`. */
export interface AgentSessionRow {
  id: string;
  tokenId: string | null;
  tokenName: string | null;
  clientName: string | null;
  clientVersion: string | null;
  /** Display form, as in `AgentSessionInfo`. */
  folder: string | null;
  startedAt: string;
  endedAt: string | null;
  endReason: AgentSessionEndReason | null;
  callCount: number;
  refusedCount: number;
  failedCount: number;
  lastCallAt: string | null;
}

/**
 * One Agent Read Log row without its request: what `agentAccess:call-event`
 * pushes for each new row. `outcome` is `ok`, `INPUT_REQUIRED` or an Agent
 * error code. Database, collection, tool and client names are untrusted text.
 */
export interface AgentCallSummary {
  id: string;
  sessionId: string | null;
  ts: string;
  tokenId: string | null;
  tokenName: string | null;
  clientName: string | null;
  clientVersion: string | null;
  connectionId: string | null;
  connectionName: string | null;
  database: string | null;
  collection: string | null;
  tool: string;
  docCount: number;
  bytes: number;
  durationMs: number;
  outcome: string;
  /** The server's numeric code on a `DB_ERROR` row, else null; rows written before X27 §17.3 have none. */
  serverCode: number | null;
  /** The server's validated code name on a `DB_ERROR` row, else null. Untrusted text. */
  codeName: string | null;
  truncated: boolean;
  /**
   * Which limits cut the answer: `limit` (the row cap), `bytes` (the size cap) or both. Null when it was not cut,
   * and on a row written before the reason was stored, where `truncated` alone says it was cut (X27 §11.1).
   */
  appliedLimits: Array<'limit' | 'bytes'> | null;
}

/** A row from `agentAccess:list-calls`: the summary plus the request, decrypted in main for that call only. */
export interface AgentCallRow extends AgentCallSummary {
  /**
   * The exact error text the Agent received, opened in main for this answer
   * only; null on an `ok` or `INPUT_REQUIRED` row and on one written before
   * X27 §17.3. It can hold field names the Agent typed: untrusted text.
   */
  errorMessage: string | null;
  /** The tool arguments as the Agent sent them, JSON text; null when none were stored. Untrusted. */
  request: string | null;
  /** The request was over the size cap and `request` holds only its start. */
  requestTruncated: boolean;
  /**
   * What a `submit_notes` call did per item (X31 §7), opened in main for this
   * answer only; null on every other tool's row, on a refused call and on a
   * `summary` read. Field paths are the Agent's text: untrusted.
   */
  resultSummary: AgentNoteSubmitSummary | null;
}

/**
 * Outcomes that are a policy decision (X27 §17.5). With `AgentFailedCode`
 * they cover every `AgentErrorCode`; main and the renderer each hold a Record
 * over both, so a code added to one list and not classified fails the type check.
 */
export type AgentRefusedCode =
  | 'NOT_SHARED'
  | 'NOT_OPEN'
  | 'ACCESS_OFF'
  | 'NAMESPACE_DENIED'
  | 'STAGE_NOT_ALLOWED'
  | 'JS_NOT_ALLOWED'
  | 'INVALID_INPUT'
  | 'PROPOSAL_DECLINED'
  | 'ALREADY_CONFIGURED'
  | 'PROPOSAL_LIMIT'
  | 'NOTE_HAS_VALUE'
  | 'QUERY_DECLINED'
  | 'QUERY_LIMIT';

/** Outcomes that are a runtime fault (X27 §17.5). An outcome a later version adds that is not listed as refused is failed. */
export type AgentFailedCode = 'TIMEOUT' | 'DB_ERROR' | 'UNREACHABLE' | 'INTERNAL' | 'BUSY' | 'CANCELLED';

/** `refused` and `failed` partition every outcome but `ok` and `INPUT_REQUIRED` (X27 §17.5). */
export type AgentCallOutcomeFilter = 'all' | 'ok' | 'refused' | 'failed';

export interface AgentCallsQuery {
  /**
   * `summary` opens no sealed column: `request` and `errorMessage` come back
   * null and `requestTruncated` false (X27 §17.7). Default `full`.
   */
  fields?: 'full' | 'summary';
  sessionId?: string;
  tokenId?: string;
  connectionId?: string;
  database?: string;
  collection?: string;
  tool?: string;
  outcome: AgentCallOutcomeFilter;
  /** An ISO time: only rows at or after it (X27 §17.7). */
  since?: string;
  /** The last row of the previous page. */
  before?: { ts: string; id: string };
  /** 1 to 200. */
  limit: number;
}

/**
 * What `agentAccess:list-call-facets` answers (X27 §17.7): every Connection,
 * tool and Agent in the Agent Read Log, so a filter can offer a Connection
 * deleted since and an Agent revoked since.
 */
export interface AgentCallFacets {
  /** At most 500, each with the name on its newest row: null when that row held none. Untrusted text. */
  connections: Array<{ id: string; name: string | null }>;
  /** At most 64. Untrusted text. */
  tools: string[];
  /**
   * At most 500: every Agent with a call in the log, newest first, with the name on its newest row.
   * `revoked` is true when no Agent Token has that id any more, so a revoked Agent's calls can still be isolated.
   * Untrusted text.
   */
  agents: Array<{ id: string; name: string | null; revoked: boolean }>;
}

/** How `agentAccess:list-sessions` orders: all descending, `id` descending breaking ties (X27 §17.7). */
export type AgentSessionSort = 'started' | 'lastCall' | 'calls';

export interface AgentSessionsQuery {
  tokenId?: string;
  includeEnded: boolean;
  /** Default `started`. */
  sort?: AgentSessionSort;
  /** Leaves out ended sessions with no call; a live session always shows. */
  hideEmpty?: boolean;
  /** Only sessions with a refusal or a failure. */
  hasProblems?: boolean;
  /** Matched case-insensitively against the folder's display form; 1 to 256 characters. */
  folder?: string;
  /**
   * The last row of the previous page. `key` is its `startedAt`, its
   * `lastCallAt ?? startedAt` or its `callCount`, by `sort`.
   */
  before?: { key: string | number; id: string };
  /** 1 to 200. */
  limit: number;
}

/** `agentAccess:get-session`: one session and the ids of its Agent's neighbours by start time (X27 §17.7). */
export interface AgentSessionDetail {
  session: AgentSessionRow;
  /** The Agent's previous session by start time that has a call or is live, or null. */
  olderId: string | null;
  /** The next one, or null. */
  newerId: string | null;
}

/** One Connection a session named, from `agentAccess:session-reached` (X27 §17.7). */
export interface AgentSessionReach {
  connectionId: string;
  /** From the Connection's newest row in this session. Untrusted text. */
  connectionName: string | null;
  calls: number;
  refused: number;
  failed: number;
  lastAt: string;
  /** The outcome code of the newest refused or failed row, or null. */
  lastProblem: string | null;
}

/** `agentAccess:clear-sessions` (X27 §17.7). `days` (1 to 90) is required with `olderThan` and refused otherwise. */
export interface AgentClearSessionsInput {
  scope: 'empty' | 'ended' | 'olderThan';
  days?: number;
  tokenId?: string;
}

/** What was deleted, or a cancelled dialog. */
export type AgentClearSessionsResult = { sessions: number; calls: number } | { cancelled: true };

/**
 * A Connection request (X27 §16.6): an Agent asked for a shared Connection
 * that is not open. One per (session, Connection), in main's memory only.
 * Token, client, folder, database, collection and tool came from the Agent's
 * side: text only, never markup or a link.
 */
export interface AgentConnectionRequest {
  sessionId: string;
  tokenName: string | null;
  clientName: string | null;
  /** The session's folder in display form, or null. Reported by the bridge, not proven. */
  folder: string | null;
  connectionId: string;
  connectionName: string;
  firstAt: string;
  lastAt: string;
  /** Calls on the pair; a paused call that ends refused counts once. */
  count: number;
  lastTool: string;
  database: string | null;
  collection: string | null;
  /** `waiting`: the last call is paused in the Agent's host until the user opens it (X29 §4). `refused`: it was refused NOT_OPEN. */
  lastOutcome: 'refused' | 'waiting';
}

/** What a Query request opens as: a find in its collection's tab, or a pipeline in an Aggregation tab. */
export type AgentQueryKind = 'find' | 'aggregate';

/**
 * A Query request (X30 §20, X28 §4.4): an Agent asked the user to look at a
 * query in a pre-filled, unrun tab. In main's memory only, per session. Token,
 * client, folder, database, collection and reason came from the Agent's side:
 * text only, never markup or a link.
 */
export interface AgentQueryRequest {
  id: string;
  sessionId: string;
  tokenName: string | null;
  clientName: string | null;
  /** The session's folder in display form, or null. Reported by the bridge, not proven. */
  folder: string | null;
  connectionId: string;
  connectionName: string;
  database: string;
  collection: string;
  kind: AgentQueryKind;
  /** The Agent's own words, or null when it gave none. */
  reason: string | null;
  createdAt: string;
}

/** What Open on a Query request answers: the target and the query parts as the Agent sent them, as JSON text. */
export interface AgentQueryRequestSeed {
  kind: AgentQueryKind;
  connectionId: string;
  database: string;
  collection: string;
  /** For a find, its `filter`, `projection`, `sort`, `limit` and `skip` when sent; for an aggregate, its `pipeline`. */
  request: string;
}

/** The MCP clients a setup can be copied for (X27 §16.8). */
export type SnippetClient = 'claude-code-cli' | 'claude-code' | 'claude-desktop' | 'cursor';

/** What copying a setup answers: the token it holds and when the clipboard write returned, or a cancelled confirm. Never the token. */
export type AgentCopyResult = { tokenId: string; copiedAt: string } | { cancelled: true };

export interface AgentAccessState {
  enabled: boolean;
  /** The socket or pipe path, for troubleshooting; empty while the server is not listening. */
  socketPath: string;
  /**
   * Why Agent Access is on but nothing is listening, as a short phrase for
   * "could not start listening: {reason}"; null when it listens or the switch is off.
   */
  listenError: string | null;
  /** Tool calls logged since the app started, refusals included. */
  sessionReadCount: number;
  /** Live Agent sessions; always `sessions.length`. */
  sessionCount: number;
  /** The live sessions, past their discovery probe. */
  sessions: AgentSessionInfo[];
  tokens: AgentTokenInfo[];
  bridgeInstalled: boolean;
  /**
   * Why the bridge copy is missing, as a short phrase from main's fixed list (X30 §7); null when it is installed,
   * and before main has tried. Never a path or an OS message.
   */
  bridgeError: string | null;
  bridgePath: string;
  /** The `claude mcp add` command for this bridge, with a placeholder where the token goes. Never holds a token. */
  claudeCodeCommand: string;
  /** Each client's setup with `YOUR_TOKEN` where the token goes. Never holds a token. */
  snippetTemplates: Record<SnippetClient, string>;
  /**
   * Per Agent, the MCP server name its setup registers (`latelier` for the
   * oldest, `latelier-<slug>` for the others) and its setup with the
   * placeholder. Never holds a token.
   */
  agentSetups: Record<string, { serverName: string; templates: Record<SnippetClient, string> }>;
  /**
   * The setup of an Agent not yet created: `latelier` while no live Agent holds
   * it, else `latelier-AGENT_NAME`, standing for the name derived from the name typed.
   */
  newAgentSetup: { serverName: string; templates: Record<SnippetClient, string> };
  platformCaveat: 'windows-pipe' | null;
  /** Last privilege result per Connection id, this app run only; display only, never consulted before sharing. */
  privilege: Record<string, PrivilegeResult>;
  /** Shared Connections an Agent asked for while they were closed, newest first (X27 §16.6). */
  connectionRequests: AgentConnectionRequest[];
  /** Queries Agents asked the user to look at, oldest first (X30 §20). Without the query itself. */
  queryRequests: AgentQueryRequest[];
}

// ─── Agent Proposals (X28) ───────────────────────────────────────────────────

/** Where a Proposal is in its life (X28 §3). `pending` and `later` are open; the rest are decided. */
export type AgentProposalStatus = 'pending' | 'later' | 'accepted' | 'declined' | 'expired' | 'obsolete';

/** Who an accepted Proposal's rule was saved for. */
export type AgentProposalSavedFor = 'connection' | 'family';

/**
 * One Agent that proposed a pair. Every text here came from the Agent's side
 * (its token and client names, its reason): text only, never markup or a link.
 */
export interface AgentProposalBacker {
  tokenId: string;
  /** The token's name when this Agent proposed it. */
  tokenName: string | null;
  sessionId: string | null;
  clientName: string | null;
  /** The Agent's own words, decrypted in main for display; null when the cell cannot be opened. */
  reason: string | null;
  createdAt: string;
}

/**
 * A Proposal for a Reference Rule (X28). Database, collection and field names
 * came from an Agent: untrusted text. `pairKey` is X26's `pairKey` for the
 * pair, the key the Never list and the discovery strip use.
 */
export interface AgentProposal {
  id: string;
  kind: 'reference_rule';
  status: AgentProposalStatus;
  connectionId: string;
  /** The Connection's name when the Proposal was filed. */
  connectionName: string;
  sourceDb: string;
  sourceCollection: string;
  sourceField: string;
  targetDb: string;
  targetCollection: string;
  targetField: string;
  pairKey: string;
  createdAt: string;
  decidedAt: string | null;
  expiresAt: string;
  /** Set once accepted: the rule it created. */
  ruleId: string | null;
  savedFor: AgentProposalSavedFor | null;
  /** First backer first. */
  backers: AgentProposalBacker[];
}

export interface AgentProposalsQuery {
  /** `open`: pending or later. `decided`: everything else. Absent: both. */
  status?: 'open' | 'decided';
  connectionId?: string;
  /** Proposals any backer filed in this session. */
  sessionId?: string;
  /** The last row of the previous page; newest first on `(createdAt, id)`. */
  before?: { createdAt: string; id: string };
  limit: number;
}

/**
 * The check a user runs on an opened Proposal (X28 §5). `not-open`: the
 * Connection is not open, so nothing was read and nothing was connected.
 * `sampled`: up to three source documents that have the field were read, and
 * `resolved` of them found a target document. `closed`: the Proposal is no
 * longer open (it expired, became obsolete, or was decided), so there is
 * nothing to check and nothing was read.
 */
export type AgentProposalCheck =
  | { kind: 'not-open'; connectionName: string }
  | { kind: 'closed'; status: Exclude<AgentProposalStatus, 'pending' | 'later'> }
  | {
      kind: 'sampled';
      sampled: number;
      resolved: number;
      sourceCollection: string;
      sourceField: string;
      targetCollection: string;
      targetField: string;
    };

/** What `agentProposals:changed-event` pushes: a Proposal was added or changed status. The renderer lists again. */
export interface AgentProposalEvent {
  id: string;
  status: AgentProposalStatus;
}

// ─── Note Proposals (X31 §5.4, §5.5) ─────────────────────────────────────────

/** What `submit_notes` answered for one item. */
export type AgentNoteSubmitStatus = 'saved' | 'waiting for the user' | 'unchanged';

/** What one `submit_notes` call did, stored sealed on its Agent Read Log row. `field` is '' for the Collection's or Database's Note. */
export interface AgentNoteSubmitSummary {
  items: Array<{ field: string; status: AgentNoteSubmitStatus }>;
  proposalId: string | null;
}

/** Where a Note Proposal is in its life. `pending` and `later` are open. */
export type AgentNoteProposalStatus = 'pending' | 'later' | 'decided' | 'expired';
export type AgentNoteLineStatus = 'pending' | 'accepted' | 'declined' | 'obsolete';

/** One proposed Note. `field` is '' for the Note on the Collection, or on the Database. Text and field came from an Agent: untrusted. */
export interface AgentNoteProposalLine {
  id: string;
  field: string;
  /** The Agent's text, opened in main for this answer; null when the cell cannot be opened. */
  text: string | null;
  status: AgentNoteLineStatus;
  noteId: string | null;
  /** The effective Note on this Connection now, for "Now" beside "Proposed"; null when there is none. Hidden Notes read as null. */
  current: { text: string; origin: SettingOrigin; reviewed: boolean } | null;
  /**
   * The Family's own Note on this target, shown beside `current` when they
   * differ: set only when the Connection holds its own row for the target
   * (its own Note, an Override, or a hidden Note) and the Family holds a
   * readable Note there. Saving for the Family replaces this text, not
   * `current`. null otherwise.
   */
  familyCurrent: { text: string; reviewed: boolean } | null;
  /** Who this line is best saved for: `connection` when the Connection is in no Family or holds its own row for the target. */
  suggestedSavedFor: AgentProposalSavedFor;
}

/**
 * A set of Notes one Agent proposed for one Database or Collection (X31 §5.5).
 * Names came from an Agent: untrusted text. `collection` is '' for a
 * Database's Notes.
 */
export interface AgentNoteProposal {
  id: string;
  status: AgentNoteProposalStatus;
  connectionId: string;
  /** The Connection's name when the Proposal was filed. */
  connectionName: string;
  dbName: string;
  collection: string;
  tokenId: string;
  tokenName: string | null;
  sessionId: string | null;
  clientName: string | null;
  createdAt: string;
  updatedAt: string;
  decidedAt: string | null;
  expiresAt: string;
  /** The Connection's Family id now; null when it is in none. */
  familyId: string | null;
  /** The default for Save ticked: `family` only when the Connection is in a Family and every pending line suggests it. */
  suggestedSavedFor: AgentProposalSavedFor;
  lines: AgentNoteProposalLine[];
}

export interface AgentNoteProposalsQuery {
  /** `open`: pending or later. `decided`: decided or expired. Absent or `all`: both. */
  status?: 'open' | 'decided' | 'all';
  sessionId?: string;
  tokenId?: string;
}

/** Save ticked: the lines whose field is in `acceptFields` are saved for `savedFor`, every other pending line is declined. */
export interface AgentNoteProposalDecideInput {
  id: string;
  /** The Proposal's `updatedAt` as the user was shown it: a decide on a Proposal changed since answers CONFLICT and writes nothing. */
  updatedAt: string;
  acceptFields: string[];
  savedFor: AgentProposalSavedFor;
}

export interface AgentNoteProposalDecideResult {
  accepted: number;
  declined: number;
}

/** What `agentNoteProposals:changed-event` pushes: a Note Proposal was added, changed or moved. The renderer lists again. */
export interface AgentNoteProposalEvent {
  id: string;
  status: AgentNoteProposalStatus;
}

/**
 * A place a `latelier://` link points at (X32 §2). Ids are the app's own
 * UUIDs; a collection is named by its database and collection names.
 */
export type AppLink =
  | { kind: 'connection'; connectionId: string }
  | { kind: 'collection'; connectionId: string; database: string; collection: string }
  | { kind: 'proposal'; proposalId: string }
  | { kind: 'session'; sessionId: string }
  | { kind: 'call'; callId: string };

/** A link that names no target this app has, or that broke a parsing rule (X32 §3). */
export interface InvalidAppLink {
  kind: 'invalid';
}

/** What main hands the renderer for one link it received. */
export type ReceivedAppLink = AppLink | InvalidAppLink;
