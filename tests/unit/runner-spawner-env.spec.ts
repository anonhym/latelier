import { afterEach, describe, expect, it, vi } from 'vitest';
import { scrubbedRunnerEnv } from '../../electron/services/runner/spawner';

afterEach(() => vi.unstubAllEnvs());

const ALLOWED = ['PATH', 'SystemRoot', 'windir', 'TEMP', 'TMP', 'TMPDIR', 'HOME', 'USERPROFILE'];

describe('scrubbedRunnerEnv', () => {
  it('keeps the allowlisted variables and nothing else', () => {
    const allowed = Object.fromEntries(ALLOWED.map((key) => [key, `value of ${key}`]));
    expect(scrubbedRunnerEnv({ ...allowed, MONGODB_URI: 'mongodb://u:p@h', AWS_SECRET_ACCESS_KEY: 's' })).toStrictEqual(
      allowed,
    );
  });

  it('leaves out an allowlisted variable that is not set, and keeps an empty one', () => {
    expect(scrubbedRunnerEnv({ PATH: '', HOME: undefined })).toStrictEqual({ PATH: '' });
  });

  it('reads the app environment when given none', () => {
    vi.stubEnv('TMPDIR', '/stubbed');
    vi.stubEnv('ATELIER_TEST_SECRET', 's');
    const env = scrubbedRunnerEnv();
    expect(env.TMPDIR).toBe('/stubbed');
    expect(env).not.toHaveProperty('ATELIER_TEST_SECRET');
  });
});
