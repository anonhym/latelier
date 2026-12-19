import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import type { AgentSessionEndReason } from '@shared/types';
import { NotFoundError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { ensurePrivateDir, writePrivateFile } from '../utils/privateFs.ts';
import { AgentSession, type AgentSessionSnapshot, type AgentSessionStore } from './AgentSession.ts';
import { cleanFolder } from './folderDisplay.ts';
import type { AgentSessionIdentity } from './AgentGate.ts';
import type { AgentToolRunner } from './AgentToolRunner.ts';
import type { AgentTool } from './tools.ts';
import { ensureOwnedPrivateDir } from './ownedDir.ts';
import { agentDir, endpointFile, resolveEndpoint, type ResolvedEndpoint } from './endpoint.ts';
import { readHandshake, refuse } from './handshake.ts';
import { hashToken, matchHash } from './token.ts';

export interface AgentServerDeps {
  userData: string;
  /** `app.getVersion()`: this layer never imports `electron`. */
  appVersion: string;
  runner: AgentToolRunner;
  tools: readonly AgentTool[];
  tokens: {
    list(): Array<{ id: string; name: string; token_hash: string }>;
  };
  log: Pick<Logger, 'debug' | 'info' | 'warn' | 'error'>;
  /** Where each counted session's row is written and closed (X27 §16.2). */
  sessions: AgentSessionStore;
  /** Whether Agent Access is on: a session the runner ends after its token check failed ended for this reason or because its token went away. */
  accessOn: () => boolean;
  now?: () => Date;
  platform?: NodeJS.Platform;
  tmpdir?: string;
  uid?: string | number;
  /** Defaults to `$XDG_RUNTIME_DIR`. */
  xdgRuntimeDir?: string | null;
}

/** How long a stop waits for running calls to send their answer before the sockets close. */
export const ACCESS_OFF_DRAIN_MS = 3_000;
/** The same at quit, where the app is waiting to exit. */
export const APP_QUIT_DRAIN_MS = 500;

/** How long a stop waits for sockets to finish closing before it destroys what is left: a client that never reads must not keep Agent Access from turning off. */
export const CLOSE_GRACE_MS = 2_000;
/** The same at quit, so this step stays well inside main's teardown race. */
export const APP_QUIT_GRACE_MS = 500;
/** After every socket was destroyed, how long the listener's own close may still take. */
const FINAL_CLOSE_MS = 500;

/** The app is quitting: a wait that has a quit budget uses it from this moment if that ends sooner. */
export interface QuitCut {
  signal: Promise<void>;
}

async function raceTimeout(done: Promise<void>, ms: number, quit?: { cut: QuitCut; ms: number }): Promise<'closed' | 'expired'> {
  const timers: NodeJS.Timeout[] = [];
  const expired = new Promise<'expired'>((resolve) => {
    const arm = (after: number): void => {
      const timer = setTimeout(() => resolve('expired'), after);
      timer.unref();
      timers.push(timer);
    };
    arm(ms);
    if (quit) void quit.cut.signal.then(() => arm(quit.ms));
  });
  const outcome = await Promise.race([done.then(() => 'closed' as const), expired]);
  for (const timer of timers) clearTimeout(timer);
  return outcome;
}

/** A counted session opened, or a counted session closed (its `endReason` is set). */
export interface AgentSessionEvent {
  kind: 'opened' | 'closed';
  session: AgentSession;
}

/**
 * The socket server in main (X27 §4). It authenticates each connection with
 * the handshake, then hands the socket to an `AgentSession`. It owns the
 * socket file and the endpoint file the bridge reads.
 */
export class AgentServer {
  private deps: AgentServerDeps;
  private listener: net.Server | null = null;
  private endpoint: ResolvedEndpoint | null = null;
  private sessions = new Set<AgentSession>();
  private pending = new Set<net.Socket>();
  /** Every accepted socket until it closes, whether or not its session is still tracked. */
  private sockets = new Set<net.Socket>();
  private onSessionsChanged: ((event: AgentSessionEvent) => void) | null = null;
  /** The app is quitting: no new call starts, and a stop already running is cut to the quit budgets. */
  private quitting = false;
  private cutStop: () => void = () => undefined;
  private readonly quitCut: QuitCut = { signal: new Promise<void>((resolve) => (this.cutStop = resolve)) };

  constructor(deps: AgentServerDeps) {
    this.deps = deps;
  }

  /** The path or pipe name the server listens on; null while it is not listening. */
  get socketPath(): string | null {
    return this.listener ? (this.endpoint?.path ?? null) : null;
  }

  /** Sessions past a discovery probe: what presence shows as connected clients (X29 §2). */
  get sessionCount(): number {
    let count = 0;
    for (const session of this.sessions) if (session.isActive) count += 1;
    return count;
  }

  /**
   * Called the instant the app starts to quit. From here every call is refused
   * unread (it still has its Read Log row), and a stop that is already running
   * for Agent Access going off waits only the quit budgets from now on.
   */
  beginQuit(): void {
    this.quitting = true;
    for (const session of this.sessions) session.refuseNewCalls();
    this.cutStop();
  }

  /** Called when a session is counted (its row written) and when a counted session closes. */
  setSessionsListener(fn: ((event: AgentSessionEvent) => void) | null): void {
    this.onSessionsChanged = fn;
  }

  /** The counted, live sessions, oldest first. */
  liveSessions(): AgentSessionSnapshot[] {
    const out: AgentSessionSnapshot[] = [];
    for (const session of this.sessions) {
      const snapshot = session.snapshot();
      if (snapshot) out.push(snapshot);
    }
    return out;
  }

  /** Ends one live session at the user's request. */
  endSession(sessionId: string): void {
    for (const session of this.sessions) {
      if (session.isActive && session.identity.sessionId === sessionId) {
        session.close('user-ended');
        return;
      }
    }
    throw new NotFoundError(`agent session ${sessionId} is not live`);
  }

  /**
   * Starts listening. Returns false, after logging, when something already
   * answers on the socket: a second instance must not take it over.
   */
  async start(): Promise<boolean> {
    if (this.listener) return true;
    const platform = this.deps.platform ?? process.platform;
    const endpointPath = endpointFile(this.deps.userData);
    const endpoint = resolveEndpoint({
      platform,
      userData: this.deps.userData,
      tmpdir: this.deps.tmpdir ?? os.tmpdir(),
      uid: this.deps.uid ?? process.getuid?.() ?? 'user',
      xdgRuntimeDir: this.deps.xdgRuntimeDir === undefined ? process.env.XDG_RUNTIME_DIR : this.deps.xdgRuntimeDir,
      randomHex: (n) => randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n),
    });
    // The 0700 agent/ directory is the real access control on Unix; the
    // socket's own mode below is a second line.
    ensurePrivateDir(agentDir(this.deps.userData));
    if (endpoint.dir !== null) {
      // The fallback lives where another user may have planted the name: it must be ours, a real directory, 0700.
      if (endpoint.fallback) ensureOwnedPrivateDir(endpoint.dir, process.getuid?.() ?? -1);
      else ensurePrivateDir(endpoint.dir);
    }
    if (endpoint.kind === 'unix') {
      const probed = await this.clearStaleSocket(endpoint.path);
      if (probed === 'answered') {
        this.deps.log.warn('agent', 'another process answers on the Agent socket; not starting');
        return false;
      }
      // The probe failed for a reason of its own (permissions, say): not "someone is listening".
      if (probed !== 'free') {
        // Only an answered socket keeps the endpoint file: it names the other copy's server. A probe that failed on its own leaves a name nothing is known to serve.
        fs.rmSync(endpointPath, { force: true });
        throw Object.assign(new Error('could not probe the Agent socket'), { code: probed.errCode });
      }
    }

    // A file left by a run that crashed names an endpoint nothing serves. On Windows another local process could create that pipe name and be handed the token by a bridge that read the file, so it goes before anything listens, not when the new name is written.
    fs.rmSync(endpointPath, { force: true });

    const listener = net.createServer((socket) => void this.accept(socket));
    listener.on('error', (err) => this.deps.log.error('agent', 'listener error', { errName: err.name }));
    try {
      await new Promise<void>((resolve, reject) => {
        listener.once('error', reject);
        listener.listen(endpoint.path, () => {
          listener.off('error', reject);
          resolve();
        });
      });
      if (endpoint.kind === 'unix') fs.chmodSync(endpoint.path, 0o600);
      await writePrivateFile(endpointPath, `${endpoint.path}\n`);
    } catch (err) {
      // The bridge reads this file to find the endpoint: never leave one that
      // names a pipe or socket nothing serves.
      if (listener.listening) await new Promise<void>((resolve) => listener.close(() => resolve()));
      if (endpoint.kind === 'unix') fs.rmSync(endpoint.path, { force: true });
      fs.rmSync(endpointPath, { force: true });
      throw err;
    }
    this.listener = listener;
    this.endpoint = endpoint;
    this.deps.log.info('agent', 'agent server listening', { fallbackPath: endpoint.fallback });
    return true;
  }

  /**
   * Stops listening, lets running calls send their answer (a call cut off by
   * the stop is answered `ACCESS_OFF` or `CANCELLED`, and that answer must
   * reach the client), then closes every session gracefully, recording why,
   * and removes the socket and endpoint files.
   */
  async stop(reason: AgentSessionEndReason): Promise<void> {
    const listener = this.listener;
    const endpoint = this.endpoint;
    this.listener = null;
    this.endpoint = null;
    // `close` reports only once every connection is gone, so it is awaited last.
    const listenerClosed = listener ? new Promise<void>((resolve) => listener.close(() => resolve())) : null;
    for (const socket of this.pending) socket.destroy();
    const sessions = [...this.sessions];
    const quitting = reason === 'app-quit';
    const budget = quitting ? APP_QUIT_DRAIN_MS : ACCESS_OFF_DRAIN_MS;
    await Promise.all(
      sessions.map((session) => session.drain(budget, quitting, { signal: this.quitCut.signal, budgetMs: APP_QUIT_DRAIN_MS })),
    );
    for (const session of sessions) session.close(reason);
    if (listenerClosed) {
      const grace = quitting ? APP_QUIT_GRACE_MS : CLOSE_GRACE_MS;
      if ((await raceTimeout(listenerClosed, grace, { cut: this.quitCut, ms: APP_QUIT_GRACE_MS })) === 'expired') {
        this.deps.log.warn('agent', 'Agent sockets did not close in time; destroyed');
        // A session closed earlier is no longer tracked, but its socket may still be open.
        for (const session of sessions) session.destroy(reason);
        for (const socket of this.sockets) socket.destroy();
        if ((await raceTimeout(listenerClosed, FINAL_CLOSE_MS)) === 'expired') {
          this.deps.log.error('agent', 'Agent listener did not report closed after its sockets were destroyed');
        }
      }
    }
    if (endpoint?.kind === 'unix') fs.rmSync(endpoint.path, { force: true });
    fs.rmSync(endpointFile(this.deps.userData), { force: true });
  }

  /** Ends every live session that authenticated with this token (revoked or regenerated). */
  closeSessionsForToken(tokenId: string): void {
    for (const session of [...this.sessions]) {
      if (session.identity.tokenId === tokenId) session.close('token-revoked');
    }
  }

  /** The Agent was renamed: its live sessions write the new name from their next call on. */
  renameToken(tokenId: string, name: string): void {
    for (const session of this.sessions) {
      if (session.identity.tokenId === tokenId) session.identity.tokenName = name;
    }
  }

  private async accept(socket: net.Socket): Promise<void> {
    // A reset must never become an uncaught exception, here or inside the session.
    socket.on('error', () => socket.destroy());
    this.pending.add(socket);
    this.sockets.add(socket);
    socket.once('close', () => this.sockets.delete(socket));
    const outcome = await readHandshake(socket);
    this.pending.delete(socket);
    if (!outcome.ok) {
      // A peer that went quiet or hung up is routine (a probe, a bridge that was killed); a line that cannot be read or is not for this app is not.
      if (outcome.reason === 'timeout' || outcome.reason === 'closed-before-handshake') {
        this.deps.log.debug('agent', 'handshake not completed', { reason: outcome.reason });
      } else {
        this.deps.log.warn('agent', 'handshake refused', { reason: outcome.reason });
      }
      refuse(socket, outcome.refusal);
      return;
    }
    const tokenHash = hashToken(outcome.token);
    const row = matchHash(tokenHash, this.deps.tokens.list());
    if (!row) {
      this.deps.log.warn('agent', 'handshake refused', { reason: 'unknown-token' });
      refuse(socket, 'refused');
      return;
    }
    const identity: AgentSessionIdentity = {
      sessionId: randomUUID(),
      tokenId: row.id,
      tokenHash,
      tokenName: row.name,
      clientName: null,
      clientVersion: null,
    };
    // Display-only and reported, not proven: cleaned here, never logged.
    const folder = outcome.folder === null ? null : cleanFolder(outcome.folder);
    const session = new AgentSession({
      socket,
      appVersion: this.deps.appVersion,
      identity,
      runner: this.deps.runner,
      tools: this.deps.tools,
      log: this.deps.log,
      store: this.deps.sessions,
      folder: folder === '' ? null : folder,
      refusedReason: () => (this.deps.accessOn() ? 'token-revoked' : 'access-off'),
      ...(this.deps.now ? { now: this.deps.now } : {}),
      onActive: (s) => {
        // Not under the key `token`: the logger redacts any value filed under that name, so the Agent's name would never show.
        this.deps.log.info('agent', 'session opened', { agentName: row.name });
        this.onSessionsChanged?.({ kind: 'opened', session: s });
      },
      onClosed: (s) => {
        if (this.sessions.delete(s) && s.isActive) this.onSessionsChanged?.({ kind: 'closed', session: s });
      },
    });
    // Counted in presence only once it is active: a client's discovery probe opens and closes a session of its own.
    this.sessions.add(session);
    if (this.quitting) session.refuseNewCalls();
    try {
      await session.start();
    } catch (err) {
      this.deps.log.error('agent', 'session failed to start', { errName: err instanceof Error ? err.name : typeof err });
      session.destroy('unknown');
    }
  }

  /** `free`: absent, or a leftover nothing answers on (which is then removed). `answered`: something listens. Else the probe's own error code. */
  private clearStaleSocket(socketPath: string): Promise<'free' | 'answered' | { errCode: string | undefined }> {
    if (!fs.existsSync(socketPath)) return Promise.resolve('free');
    return new Promise((resolve) => {
      const probe = net.connect(socketPath);
      probe.once('connect', () => {
        probe.destroy();
        resolve('answered');
      });
      probe.once('error', (err: NodeJS.ErrnoException) => {
        if (err.code === 'ECONNREFUSED' || err.code === 'ENOENT') {
          fs.rmSync(socketPath, { force: true });
          resolve('free');
        } else {
          this.deps.log.warn('agent', 'could not probe the Agent socket', { errCode: err.code });
          resolve({ errCode: err.code });
        }
      });
    });
  }
}
