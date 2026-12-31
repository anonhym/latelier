import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { IPC_CHANNELS } from '@shared/ipc';
import { createRouter } from '../../electron/ipc/router';
import { zodValidator } from '../../electron/ipc/validators';
import { invokeEvent, testSenderCheck } from '../helpers/ipcSender';

/**
 * Quitting closes the database behind the Audit log, so it first waits for the
 * writes still running to be recorded (#1105).
 */
describe('auditedCallsSettled', () => {
  const input = z.object({ connectionId: z.string(), dbName: z.string(), collection: z.string(), filterJson: z.string(), updateJson: z.string() });
  const payload = { connectionId: 'c1', dbName: 'shop', collection: 'orders', filterJson: '{}', updateJson: '{}' };

  function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (err: Error) => void;
    const promise = new Promise<T>((ok, fail) => {
      resolve = ok;
      reject = fail;
    });
    return { promise, resolve, reject };
  }

  function setup() {
    const handlers = new Map<string, (evt: unknown, raw: unknown) => Promise<unknown>>();
    const record = vi.fn(() => null);
    const router = createRouter({ handle: (c, fn) => void handlers.set(c, fn as never) }, testSenderCheck, undefined, { record });
    const running = deferred<{ matchedCount: number; modifiedCount: number }>();
    router.register(IPC_CHANNELS.docUpdateOne, zodValidator(input), () => running.promise);
    router.register(IPC_CHANNELS.docsOpenExternal, zodValidator(z.object({ url: z.string() })), () => new Promise<never>(() => {}));
    const undone = vi.fn();
    const finishUndo = deferred<void>();
    router.register(IPC_CHANNELS.auditUndo, zodValidator(z.object({ entryId: z.string() })), async () => {
      await finishUndo.promise;
      undone();
      return { restored: 1, skipped: 0 };
    });
    const call = (channel: string, raw: unknown) => handlers.get(channel)!(invokeEvent, raw);
    return { router, record, running, call, undone, finishUndo };
  }

  it('waits for a write in flight to be recorded', async () => {
    const { router, record, running, call } = setup();
    void call(IPC_CHANNELS.docUpdateOne, payload);
    const recordedBy = router.auditedCallsSettled().then(() => record.mock.calls.length);
    await new Promise((r) => setTimeout(r, 10));
    expect(record).not.toHaveBeenCalled();
    running.resolve({ matchedCount: 1, modifiedCount: 1 });
    expect(await recordedBy).toBe(1);
  });

  it('waits for one cut off by the disconnect too', async () => {
    const { router, record, running, call } = setup();
    void call(IPC_CHANNELS.docUpdateOne, payload);
    running.reject(new Error('client was closed'));
    await router.auditedCallsSettled();
    expect(record).toHaveBeenCalledTimes(1);
  });

  // It leaves no entry of its own, but marks the one it reversed (#1120).
  it('waits for an Undo in flight', async () => {
    const { router, call, undone, finishUndo } = setup();
    void call(IPC_CHANNELS.auditUndo, { entryId: 'e1' });
    const undoneBy = router.auditedCallsSettled().then(() => undone.mock.calls.length);
    await new Promise((r) => setTimeout(r, 10));
    finishUndo.resolve();
    expect(await undoneBy).toBe(1);
  });

  it('does not wait for a call the Audit log never records, or for one already answered', async () => {
    const { router, running, call } = setup();
    void call(IPC_CHANNELS.docsOpenExternal, { url: 'x' });
    running.resolve({ matchedCount: 0, modifiedCount: 0 });
    await call(IPC_CHANNELS.docUpdateOne, payload);
    const given = new Promise((r) => setTimeout(r, 200, 'still waiting'));
    expect(await Promise.race([router.auditedCallsSettled().then(() => 'settled'), given])).toBe('settled');
  });
});
