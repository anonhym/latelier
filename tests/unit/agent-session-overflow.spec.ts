import { describe, it, expect } from 'vitest';
import { ReadBuffer } from '@modelcontextprotocol/server';
import { MAX_MESSAGE_BYTES, READ_BUFFER_OVERFLOW_PREFIX } from '../../electron/agent/AgentSession';

describe('the SDK message AgentSession matches', () => {
  it('is still how ReadBuffer words an oversized message', () => {
    const buffer = new ReadBuffer({ maxBufferSize: MAX_MESSAGE_BYTES });
    let thrown: unknown;
    try {
      buffer.append(Buffer.alloc(MAX_MESSAGE_BYTES + 1));
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message.startsWith(READ_BUFFER_OVERFLOW_PREFIX)).toBe(true);
  });
});
