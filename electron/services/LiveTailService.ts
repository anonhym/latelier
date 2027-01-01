import type { ChangeStream, ChangeStreamDocument, MongoClient } from 'mongodb';
import type { LiveBatch, LiveEnd, LiveStartInput } from '@shared/types';
import { AppError, ConflictError, SystemError, ValidationError } from '../errors.ts';
import type { Logger } from '../log.ts';
import { classifyMongoOpError } from '../mongo/errors.ts';
import { LiveBatcher, toLiveChange } from '../mongo/liveChange.ts';
import { livePipeline } from '../mongo/liveFilter.ts';
import type { MongoPool } from '../mongo/MongoPool.ts';
import { EXACT_BSON } from '../mongo/storedDocument.ts';

export const MAX_LIVE_STREAMS = 10;
/** How long the server holds a read open with nothing to report, and so how long a Stop can take. */
const AWAIT_MS = 500;

export interface LiveTailServiceOpts {
  pool: MongoPool;
  emit: (batch: LiveBatch) => void;
  log?: Logger;
}

interface Tail {
  connectionId: string;
  batcher: LiveBatcher;
  ctrl: AbortController;
  client?: MongoClient;
  stream?: ChangeStream;
  closing?: Promise<void>;
}

/**
 * The change streams behind the Live view (W21). Each runs on a client of its
 * own, and ends with its Stop, its Connection, its Collection or the window.
 */
export class LiveTailService {
  private readonly pool: MongoPool;
  private readonly emit: (batch: LiveBatch) => void;
  private readonly log?: Logger;
  private readonly tails = new Map<string, Tail>();

  constructor(opts: LiveTailServiceOpts) {
    this.pool = opts.pool;
    this.emit = opts.emit;
    this.log = opts.log;
    // Also what a lost connection emits (MongoPool.markConnectionLost).
    this.pool.on('status', (runtime: { id: string; status: string }) => {
      if (runtime.status !== 'disconnected') return;
      for (const [id, tail] of this.tails) {
        if (tail.connectionId === runtime.id) void this.end(id, { reason: 'disconnected' });
      }
    });
  }

  /** Settles once the server has accepted the stream, so nothing changed after it is missed. */
  async start(input: LiveStartInput): Promise<void> {
    const pipeline = livePipeline(input.filter);
    if (this.tails.has(input.streamId)) throw new ConflictError(`live tail ${input.streamId} is already running`);
    if (this.tails.size >= MAX_LIVE_STREAMS) {
      throw new ValidationError(`${MAX_LIVE_STREAMS} collections are already being watched. Stop one of them first.`);
    }
    const tail: Tail = {
      connectionId: input.connectionId,
      batcher: new LiveBatcher(input.streamId, this.emit),
      ctrl: new AbortController(),
    };
    this.tails.set(input.streamId, tail);
    try {
      await this.pool.readClient(input.connectionId);
      tail.client = await this.pool.openStreamClient(input.connectionId, tail.ctrl.signal);
      tail.stream = tail.client
        .db(input.dbName)
        .collection(input.collection)
        .watch(pipeline, { fullDocument: 'updateLookup', maxAwaitTimeMS: AWAIT_MS, ...EXACT_BSON });
      // The first read opens the stream, and reports a server that has none, but
      // then waits `AWAIT_MS` for a change. The first resume token comes as
      // soon as the stream is open.
      const stream = tail.stream;
      const first = stream.tryNext();
      const opened = new Promise<void>((resolve) => stream.once('resumeTokenChanged', () => resolve()));
      await Promise.race([opened, first]);
      void this.pump(input.streamId, tail, first);
    } catch (err) {
      const stopped = !this.tails.has(input.streamId);
      await this.end(input.streamId);
      await this.close(tail);
      if (stopped) throw new SystemError('DB_ERROR', 'The live tail was stopped before it started.');
      throw liveError(err);
    }
  }

  async stop(streamId: string): Promise<void> {
    await this.end(streamId);
  }

  /** For a window that reloads or an app that quits: nobody is left to read the feeds. */
  async stopAll(): Promise<void> {
    await Promise.all([...this.tails.keys()].map((id) => this.end(id)));
  }

  private async pump(streamId: string, tail: Tail, first: Promise<ChangeStreamDocument | null>): Promise<void> {
    let seq = 0;
    let end: LiveEnd | undefined;
    try {
      for (let event = (await first) ?? (await tail.stream!.next()); !end; event = await tail.stream!.next()) {
        const change = toLiveChange(event, seq + 1, new Date());
        if (change) {
          seq += 1;
          tail.batcher.push(change);
        } else if (event.operationType === 'rename') {
          end = { reason: 'renamed' };
        } else if (event.operationType === 'drop' || event.operationType === 'dropDatabase' || event.operationType === 'invalidate') {
          end = { reason: 'dropped' };
        }
        if (end) break;
      }
    } catch (err) {
      const e = liveError(err);
      end = e.code === 'NETWORK' ? { reason: 'disconnected' } : { reason: 'error', message: e.message };
      if (this.tails.has(streamId)) this.log?.warn('mongo', 'live tail ended', { connectionId: tail.connectionId, err: e.message });
    }
    await this.end(streamId, end);
  }

  /** Forgets the tail at once, so its slot and id are free, then closes it on the server. Idempotent. */
  private async end(streamId: string, end?: LiveEnd): Promise<void> {
    const tail = this.tails.get(streamId);
    if (!tail) return;
    this.tails.delete(streamId);
    tail.batcher.close(end);
    tail.ctrl.abort();
    await this.close(tail);
  }

  private async close(tail: Tail): Promise<void> {
    tail.closing ??= (async () => {
      // First: closing only the client would leave the cursor open on the server.
      try {
        await tail.stream?.close();
      } catch (err) {
        this.log?.warn('mongo', 'live tail stream close failed', { connectionId: tail.connectionId, err: String(err) });
      }
      try {
        await tail.client?.close();
      } catch (err) {
        this.log?.warn('mongo', 'live tail client close failed', { connectionId: tail.connectionId, err: String(err) });
      }
    })();
    await tail.closing;
  }
}

/** The driver's error, with the two the view explains in its own words named in `details.live`. */
function liveError(err: unknown): AppError {
  // A BSON Int32 here: unpromoted reads (EXACT_BSON) reach the server's error reply too.
  const code = Number((err as { code?: unknown } | null)?.code);
  const message = (err as { message?: string } | null)?.message ?? String(err);
  if (code === 40573) return new SystemError('MONGO_ERROR', message, { live: 'standalone' });
  if (code === 166) return new SystemError('MONGO_ERROR', message, { live: 'not-a-collection' });
  return classifyMongoOpError(err);
}
