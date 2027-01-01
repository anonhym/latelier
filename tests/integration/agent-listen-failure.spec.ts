import fs from 'node:fs';
import net from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createAgentHarness, type AgentHarness } from '../helpers/agentHarness';
import { AgentServer } from '../../electron/agent/AgentServer';
import { LISTEN_ERROR_ANSWERED } from '../../electron/agent/listenError';
import { endpointFile } from '../../electron/agent/endpoint';

describe('a failed listen is reported in the Agents state', () => {
  let h: AgentHarness;
  const others: net.Server[] = [];

  afterEach(async () => {
    vi.restoreAllMocks();
    for (const s of others.splice(0)) await new Promise<void>((resolve) => s.close(() => resolve()));
    await h?.cleanup();
  });

  it('says another program is listening when something already answers on the socket path', async () => {
    h = createAgentHarness();
    const path = await h.enable();
    await h.disable();
    expect(h.svc.getState().listenError).toBeNull();
    // Another program now holds the path.
    const other = net.createServer();
    others.push(other);
    await new Promise<void>((resolve) => other.listen(path, resolve));
    h.appState.set('agentAccess.enabled', true);
    await h.svc.settled();
    expect(h.svc.socketPath).toBeNull();
    expect(h.svc.getState()).toMatchObject({ enabled: true, socketPath: '', listenError: LISTEN_ERROR_ANSWERED });
    expect(h.states.at(-1)?.listenError).toBe(LISTEN_ERROR_ANSWERED);
  });

  /** Fails the next probe. Not with a `chmod` on the socket: root connects through any mode. */
  const denyNextProbe = () =>
    vi.spyOn(net, 'connect').mockImplementationOnce((() => {
      const probe = new net.Socket();
      process.nextTick(() => probe.emit('error', Object.assign(new Error('connect EACCES'), { code: 'EACCES' })));
      return probe;
    }) as typeof net.connect);

  it('reports a probe that fails with EACCES by its code, not as another listener', async () => {
    h = createAgentHarness();
    const path = await h.enable();
    await h.disable();
    const other = net.createServer();
    others.push(other);
    await new Promise<void>((resolve) => other.listen(path, resolve));
    const probe = denyNextProbe();
    h.appState.set('agentAccess.enabled', true);
    await h.svc.settled();
    expect(probe).toHaveBeenCalledWith(path);
    expect(h.svc.getState().listenError).toBe('permission was denied on the socket folder');
    expect(h.log.error).toHaveBeenCalledWith('agent', 'Agent server could not listen', { errCode: 'EACCES', errName: 'Error' });
  });

  it('removes a stale endpoint file when the probe fails on its own, and keeps it when another copy answers', async () => {
    h = createAgentHarness();
    const path = await h.enable();
    await h.disable();
    const file = endpointFile(h.tmp.dir);
    const other = net.createServer();
    others.push(other);
    await new Promise<void>((resolve) => other.listen(path, resolve));

    // Another copy owns the socket: its endpoint file is not ours to remove.
    fs.writeFileSync(file, `${path}\n`);
    h.appState.set('agentAccess.enabled', true);
    await h.svc.settled();
    expect(h.svc.getState().listenError).toBe(LISTEN_ERROR_ANSWERED);
    expect(fs.existsSync(file)).toBe(true);

    // The probe failed for a reason of its own: nothing is known to serve the name the file holds.
    h.appState.set('agentAccess.enabled', false);
    await h.svc.settled();
    fs.writeFileSync(file, `${path}\n`);
    denyNextProbe();
    h.appState.set('agentAccess.enabled', true);
    await h.svc.settled();
    expect(h.svc.getState().listenError).toBe('permission was denied on the socket folder');
    expect(fs.existsSync(file)).toBe(false);
  });

  it.each([
    ['EADDRINUSE', 'the socket path is in use'],
    ['EACCES', 'permission was denied on the socket folder'],
    ['EPERM', 'permission was denied on the socket folder'],
    ['EIO', 'an unexpected error (see the log)'],
  ])('maps a thrown %s, logs only its code, and clears it when the switch goes off or a start succeeds', async (code, reason) => {
    h = createAgentHarness();
    const start = vi.spyOn(AgentServer.prototype, 'start').mockRejectedValueOnce(Object.assign(new Error('listen failed /secret/path'), { code }));
    await h.enable().catch(() => undefined);
    expect(h.svc.getState()).toMatchObject({ enabled: true, listenError: reason });
    expect(h.log.error).toHaveBeenCalledWith('agent', 'Agent server could not listen', { errCode: code, errName: 'Error' });
    expect(JSON.stringify(vi.mocked(h.log.error).mock.calls)).not.toContain('/secret/path');

    await h.disable();
    expect(h.svc.getState().listenError).toBeNull();

    start.mockRestore();
    h.appState.set('agentAccess.enabled', true);
    await h.svc.settled();
    expect(h.svc.socketPath).not.toBeNull();
    expect(h.svc.getState().listenError).toBeNull();
    expect(fs.existsSync(h.svc.socketPath!)).toBe(true);
  });

  it('clears the failure when a later start succeeds with the switch still on', async () => {
    h = createAgentHarness();
    vi.spyOn(AgentServer.prototype, 'start').mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'EADDRINUSE' }));
    await h.enable().catch(() => undefined);
    expect(h.svc.getState().listenError).toBe('the socket path is in use');
    h.appState.set('agentAccess.enabled', false);
    await h.svc.settled();
    h.appState.set('agentAccess.enabled', true);
    await h.svc.settled();
    expect(h.svc.getState()).toMatchObject({ listenError: null });
    expect(h.svc.socketPath).not.toBeNull();
  });
});
