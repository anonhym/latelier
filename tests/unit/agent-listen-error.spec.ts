import { describe, expect, it } from 'vitest';
import { LISTEN_ERROR_ANSWERED, listenErrorReason } from '../../electron/agent/listenError';

describe('listenErrorReason', () => {
  it.each([
    ['EADDRINUSE', 'the socket path is in use'],
    ['EACCES', 'permission was denied on the socket folder'],
    ['EPERM', 'permission was denied on the socket folder'],
    ['ENOSPC', 'an unexpected error (see the log)'],
    [undefined, 'an unexpected error (see the log)'],
  ])('maps %s', (code, reason) => {
    expect(listenErrorReason(code)).toBe(reason);
  });

  it('names another listener when something already answers on the socket', () => {
    expect(LISTEN_ERROR_ANSWERED).toBe("another copy of L'Atelier or another program is already listening on the Agent socket");
  });
});
