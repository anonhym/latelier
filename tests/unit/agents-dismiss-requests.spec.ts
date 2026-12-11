import { describe, it, expect } from 'vitest';
import { dismissFailureText } from '../../src/features/agents/dismissRequests';

describe('dismissFailureText', () => {
  it('says how many of how many could not be dismissed', () => {
    expect(dismissFailureText(2, 3)).toBe('Could not dismiss 2 of 3 requests');
    expect(dismissFailureText(3, 3)).toBe('Could not dismiss 3 of 3 requests');
  });

  it('uses the singular for one request', () => {
    expect(dismissFailureText(1, 1)).toBe('Could not dismiss 1 of 1 request');
  });
});
