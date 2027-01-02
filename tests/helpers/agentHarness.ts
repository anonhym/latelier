import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { vi } from 'vitest';
import { MongoNetworkError, type MongoClient } from 'mongodb';
import type { AgentMessageBox } from '../../electron/agent/dialogCopy';
import type { BridgeHandle } from '../../electron/agent/bridgeInstall';
import type { Logger } from '../../electron/log';
import { AppStateRepo } from '../../electron/db/repositories/AppStateRepo';
import { AgentReadLogRepo } from '../../electron/db/repositories/AgentReadLogRepo';
import { AgentSessionRepo } from '../../electron/db/repositories/AgentSessionRepo';
import { AgentProposalRepo } from '../../electron/db/repositories/AgentProposalRepo';
import { AgentProposalService } from '../../electron/services/AgentProposalService';
import { AgentNoteProposalRepo } from '../../electron/db/repositories/AgentNoteProposalRepo';
import { AgentNoteProposalService } from '../../electron/services/AgentNoteProposalService';
import { AgentTokenRepo } from '../../electron/db/repositories/AgentTokenRepo';
import { ConnectionRepo, inputToRow } from '../../electron/db/repositories/ConnectionRepo';
import { NotesRepo } from '../../electron/db/repositories/NotesRepo';
import { NotesService } from '../../electron/services/NotesService';
import { ReferenceRulesRepo } from '../../electron/db/repositories/ReferenceRulesRepo';
import { ReferenceRulesService } from '../../electron/services/ReferenceRulesService';
import type { MongoPool } from '../../electron/mongo/MongoPool';
import { AppStateService } from '../../electron/services/AppStateService';
import { AgentAccessService, type AgentAccessPool } from '../../electron/services/AgentAccessService';
import { AGENT_ACCESS_KEY } from '../../electron/ipc/prefKeys';
import type { AgentAccessState, AgentCallSummary, AgentNoteProposalEvent, AgentProposalEvent, ConnectionInput, NotesChangedEvent } from '@shared/types';
import { createTempCipher, createTempDb, type TempDb } from './db';

/** The version the harness's service reports as the MCP server's. */
export const HARNESS_APP_VERSION = '7.8.9-test';

export type PoolStatus = 'connected' | 'connecting' | 'disconnected' | 'error';

/** What a harness hands a custom pool factory: the real repository and database the service uses. */
export interface PoolFactoryContext {
  tmp: TempDb;
  connRepo: ConnectionRepo;
}

export interface AgentHarnessOptions {
  /** Replaces the fake pool, e.g. with a real `MongoPool` over a memory server. */
  makePool?: (ctx: PoolFactoryContext) => AgentAccessPool;
  platform?: NodeJS.Platform;
  /** Wraps or replaces the session repository the service writes through, e.g. with one whose insert throws. */
  makeSessionRepo?: (real: AgentSessionRepo) => AgentSessionRepo;
  /** Runs on the fresh database before the service is built: what a previous run left behind. */
  beforeService?: (ctx: { tmp: TempDb; sessionRepo: AgentSessionRepo; readLogRepo: AgentReadLogRepo }) => void;
  /** The home directory the service shortens folders with. Default `/Users/spec`. */
  homedir?: string;
  /** The service's clock for Connection requests and copies. Default the real one. */
  now?: () => number;
  /** The Proposal service's clock. Default the real one. */
  proposalsNow?: () => number;
  /** The Note Proposal service's clock. Default the real one. */
  noteProposalsNow?: () => number;
}

/** A pool that only reports the statuses a test sets, and emits `status` like the real one. */
class FakePool extends EventEmitter implements AgentAccessPool {
  statuses = new Map<string, PoolStatus>();
  calls: string[] = [];

  status(id: string): { status: PoolStatus } {
    this.calls.push(id);
    return { status: this.statuses.get(id) ?? 'disconnected' };
  }

  openAgentClient(): Promise<MongoClient> {
    // What a driver says when nothing answers, so the gate reads it as an unreachable server.
    return Promise.reject(new MongoNetworkError('the fake pool opens no client'));
  }

  readClient(): Promise<MongoClient> {
    return Promise.reject(new Error('the fake pool opens no client'));
  }
}

/** A bridge installer that touches no disk. */
export class FakeBridge implements BridgeHandle {
  installedPath = '/fake/bin/latelier-agent-bridge';
  installed = false;
  /** How many times the service asked for a copy. */
  copies = 0;
  /** What the next copy does: set it to fail the next ensureCopy with this reason, as the real installer would. */
  failWith: string | null = null;
  private failure: string | null = null;
  failureReason(): string | null {
    return this.failure;
  }
  isInstalled(): boolean {
    return this.installed;
  }
  ensureCopy(): 'copied' | 'failed' {
    this.copies += 1;
    this.failure = this.failWith;
    if (this.failWith !== null) return 'failed';
    this.installed = true;
    return 'copied';
  }
  remove(): boolean {
    const was = this.installed;
    this.installed = false;
    return was;
  }
}

export interface AgentHarness {
  tmp: TempDb;
  appState: AppStateService;
  tokenRepo: AgentTokenRepo;
  readLogRepo: AgentReadLogRepo;
  /** The real repository, whatever `makeSessionRepo` gave the service. */
  sessionRepo: AgentSessionRepo;
  connRepo: ConnectionRepo;
  svc: AgentAccessService;
  /** Every Agent Read Log row the service pushed to the renderer. */
  calls: AgentCallSummary[];
  pool: AgentAccessPool;
  log: Logger;
  /** Every state the service pushed to the renderer. */
  states: AgentAccessState[];
  /** Every message box the service showed, and the buttons the test script answers them with (default: button 0). */
  boxes: AgentMessageBox[];
  clipboard: string[];
  /** Makes every clipboard write fail. */
  clipboardFails: boolean;
  /** What the clipboard holds now: the last write, or what a test put there as the user. */
  clipboardText: string;
  /** How many times the service cleared the clipboard. */
  clipboardClears: number;
  /** Makes reading the clipboard fail. */
  clipboardReadFails: boolean;
  /** When set, a clipboard write waits for it before it returns. */
  clipboardHold: Promise<void> | null;
  /** When set, a message box waits for it before it is answered. */
  dialogHold: Promise<void> | null;
  /** The real Reference Rules the relation tools read, on the harness database. */
  refs: ReferenceRulesService;
  /** The real Proposals the X28 tools file, on the harness database. */
  /** The real Notes the Catalog tools read, on the harness database. */
  notes: NotesService;
  notesRepo: NotesRepo;
  proposals: AgentProposalService;
  proposalRepo: AgentProposalRepo;
  /** Every Proposal event the service pushed to the renderer. */
  proposalEvents: AgentProposalEvent[];
  /** The real Note Proposals `submit_notes` files, on the harness database. */
  noteProposals: AgentNoteProposalService;
  noteProposalRepo: AgentNoteProposalRepo;
  /** Every Note Proposal event the service pushed to the renderer. */
  noteProposalEvents: AgentNoteProposalEvent[];
  /** Every Notes event the Notes service pushed to the renderer. */
  notesEvents: NotesChangedEvent[];
  answers: number[];
  bridge: FakeBridge;
  /** Runs when a message box opens, before it is answered. */
  onBox: ((box: AgentMessageBox) => void) | null;
  /** Per-Connection status the fake pool reports; absent means disconnected. */
  statuses: Map<string, PoolStatus>;
  /** Every `status()` call, to prove an Agent call never asks for more than a status. */
  poolCalls: string[];
  addConnection: (
    id: string,
    name: string,
    opts?: { shared?: boolean; status?: PoolStatus; hostPort?: { host: string; port: number } },
  ) => void;
  enable: () => Promise<string>;
  disable: () => Promise<void>;
  /** The app links the card's button asked the app to follow. */
  openedLinks: string[];
  cleanup: () => Promise<void>;
}

function connectionInput(name: string, hostPort?: { host: string; port: number }): ConnectionInput {
  return {
    name,
    color: '#1A6835',
    connectionType: 'standard',
    readOnly: false,
    host: hostPort?.host ?? 'secret-host.internal',
    port: hostPort?.port ?? 27017,
    authMech: 'none',
    tls: { enabled: false, verify: true },
    advanced: {
      connectTimeoutMs: 10_000,
      socketTimeoutMs: 30_000,
      serverSelectionTimeoutMs: 30_000,
      readPreference: 'primary',
      maxPoolSize: 100,
      directConnection: false,
    },
  };
}

/** Real SQLite and a real socket server, with a fake pool that only reports statuses. */
export function createAgentHarness(options: AgentHarnessOptions = {}): AgentHarness {
  const tmp = createTempDb();
  const appState = new AppStateService(new AppStateRepo(tmp.db));
  const cipher = createTempCipher();
  const tokenRepo = new AgentTokenRepo(tmp.db);
  const readLogRepo = new AgentReadLogRepo(tmp.db, cipher);
  const sessionRepo = new AgentSessionRepo(tmp.db, cipher);
  options.beforeService?.({ tmp, sessionRepo, readLogRepo });
  const calls: AgentCallSummary[] = [];
  const connRepo = new ConnectionRepo(tmp.db);
  const fake = new FakePool();
  const statuses = fake.statuses;
  const poolCalls = fake.calls;
  const pool: AgentAccessPool = options.makePool?.({ tmp, connRepo }) ?? fake;
  const states: AgentAccessState[] = [];
  const boxes: AgentMessageBox[] = [];
  const openedLinks: string[] = [];
  const clipboard: string[] = [];
  const answers: number[] = [];
  const bridge = new FakeBridge();
  const log: Logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  // `effective` reads only SQLite: the pool is never reached, so none is given.
  const rulesRepo = new ReferenceRulesRepo(tmp.db);
  const refs = new ReferenceRulesService(rulesRepo, null as unknown as MongoPool);
  const notesRepo = new NotesRepo(tmp.db, cipher, log);
  const notesEvents: NotesChangedEvent[] = [];
  const notesSvc = new NotesService({ repo: notesRepo, emit: (event) => void notesEvents.push(event) });
  const proposalRepo = new AgentProposalRepo(tmp.db, cipher, log);
  const proposalEvents: AgentProposalEvent[] = [];
  const proposals = new AgentProposalService({
    repo: proposalRepo,
    refs,
    rulesRepo,
    connections: connRepo,
    pool,
    appState,
    log,
    emit: (event) => void proposalEvents.push(event),
    ...(options.proposalsNow ? { now: options.proposalsNow } : {}),
  });
  const noteProposalRepo = new AgentNoteProposalRepo(tmp.db, cipher, log);
  const noteProposalEvents: AgentNoteProposalEvent[] = [];
  const noteProposals = new AgentNoteProposalService({
    repo: noteProposalRepo,
    notes: notesSvc,
    notesRepo,
    tokenRepo,
    connections: connRepo,
    emit: (event) => void noteProposalEvents.push(event),
    ...(options.noteProposalsNow ? { now: options.noteProposalsNow } : {}),
  });
  const svc = new AgentAccessService({
    appVersion: HARNESS_APP_VERSION,
    appState,
    tokenRepo,
    readLogRepo,
    sessionRepo: options.makeSessionRepo?.(sessionRepo) ?? sessionRepo,
    connRepo,
    pool,
    userData: tmp.dir,
    log,
    bridge,
    platform: options.platform ?? 'darwin',
    homedir: options.homedir ?? '/Users/spec',
    dialogs: {
      // Button 0 (Cancel / Done) unless the test scripted another: a short script can never hang a spec.
      showMessageBox: async (box) => {
        boxes.push(box);
        harness.onBox?.(box);
        if (harness.dialogHold) await harness.dialogHold;
        return { response: answers.shift() ?? 0 };
      },
      writeClipboard: async (text) => {
        if (harness.clipboardHold) await harness.clipboardHold;
        if (harness.clipboardFails) throw new Error('clipboard unavailable');
        clipboard.push(text);
        harness.clipboardText = text;
      },
      readClipboard: async () => {
        if (harness.clipboardReadFails) throw new Error('clipboard unreadable');
        return harness.clipboardText;
      },
      clearClipboard: () => {
        harness.clipboardClears += 1;
        harness.clipboardText = '';
      },
    },
    refs,
    notes: notesSvc,
    proposals,
    noteProposals,
    openLink: (link) => void openedLinks.push(link),
    countUnreviewedNotes: (tokenId) => notesRepo.countUnreviewedByToken(tokenId),
    ...(options.now ? { now: options.now } : {}),
    emit: (state) => void states.push(state),
    emitCall: (row) => void calls.push(row),
  });
  svc.init();

  const harness: AgentHarness = {
    tmp,
    appState,
    tokenRepo,
    readLogRepo,
    sessionRepo,
    connRepo,
    svc,
    calls,
    pool,
    log,
    states,
    openedLinks,
    boxes,
    clipboard,
    clipboardFails: false,
    clipboardText: '',
    clipboardClears: 0,
    clipboardReadFails: false,
    clipboardHold: null,
    dialogHold: null,
    refs,
    notes: notesSvc,
    notesRepo,
    proposals,
    proposalRepo,
    proposalEvents,
    noteProposals,
    noteProposalRepo,
    noteProposalEvents,
    notesEvents,
    answers,
    bridge,
    onBox: null,
    statuses,
    poolCalls,
    addConnection(id, name, opts = {}) {
      connRepo.insert(inputToRow(id, connectionInput(name, opts.hostPort), new Date().toISOString()));
      if (opts.shared) connRepo.setShared(id, true);
      if (opts.status) statuses.set(id, opts.status);
    },
    async enable() {
      appState.set(AGENT_ACCESS_KEY, true);
      await svc.settled();
      const path = svc.socketPath;
      if (!path) throw new Error('the agent server did not start');
      return path;
    },
    async disable() {
      appState.set(AGENT_ACCESS_KEY, false);
      await svc.settled();
    },
    async cleanup() {
      await svc.stop();
      tmp.cleanup();
      fs.rmSync(tmp.dir, { recursive: true, force: true });
    },
  };
  return harness;
}
