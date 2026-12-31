import { describe, it, expect } from 'vitest';
import { queryBounds } from '../../electron/mongo/timeouts';

describe('queryBounds', () => {
  it('waits on the socket 5 s past the limit when the Connection would give up sooner', () => {
    expect(queryBounds(120_000, 30_000)).toEqual({ maxTimeMS: 120_000, socketTimeoutMS: 125_000 });
  });

  it('still adds the 5 s when the Connection and the limit are equal', () => {
    expect(queryBounds(30_000, 30_000)).toEqual({ maxTimeMS: 30_000, socketTimeoutMS: 35_000 });
  });

  it('keeps a Connection socket timeout that is already longer', () => {
    expect(queryBounds(30_000, 600_000)).toEqual({ maxTimeMS: 30_000, socketTimeoutMS: 600_000 });
  });

  it('keeps 0, which the driver reads as no socket timeout at all', () => {
    expect(queryBounds(30_000, 0)).toEqual({ maxTimeMS: 30_000, socketTimeoutMS: 0 });
  });
});
