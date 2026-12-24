import { describe, expect, it, vi } from 'vitest';
import {
  isV2ShellCacheRequestPath,
  registerV2ShellCache,
  V2_BASE_PATH,
  V2_SERVICE_WORKER_URL,
} from './registerV2ShellCache';

describe('isV2ShellCacheRequestPath', () => {
  it.each([
    { pathname: '/v2/', expected: true },
    { pathname: '/v2/index.html', expected: true },
    { pathname: '/v2/assets/app.js', expected: true },
    { pathname: '/v2/projects/p/todo', expected: true },
    { pathname: '/', expected: false },
    { pathname: '/projects/p/todo', expected: false },
    { pathname: '/v2', expected: false },
    { pathname: '/v2api/x', expected: false },
    { pathname: '/v2/api/', expected: false },
    { pathname: '/v2/api/projects', expected: false },
    { pathname: '/v2/api', expected: false },
  ])('returns $expected for $pathname', ({ pathname, expected }) => {
    expect(isV2ShellCacheRequestPath(pathname)).toBe(expected);
  });
});

describe('registerV2ShellCache', () => {
  it('registers the V2 service worker with the V2 scope', async () => {
    const register = vi.fn().mockResolvedValue(undefined);
    const container = { register };

    const outcome = await registerV2ShellCache(container);

    expect(register).toHaveBeenCalledOnce();
    expect(register).toHaveBeenCalledWith(V2_SERVICE_WORKER_URL, {
      scope: V2_BASE_PATH,
    });
    expect(outcome).toEqual({ kind: 'registered', scope: V2_BASE_PATH });
  });

  it('returns unsupported without touching an absent service worker container', async () => {
    const outcome = await registerV2ShellCache(undefined);

    expect(outcome).toEqual({ kind: 'unsupported' });
  });

  it('carries the registration error object in a failed outcome', async () => {
    const error = new Error('registration failed');
    const register = vi.fn().mockRejectedValue(error);

    const outcome = await registerV2ShellCache({ register });

    expect(outcome).toEqual({ kind: 'failed', error });
  });

  it('uses only the register member of the service worker container', async () => {
    const register = vi.fn().mockResolvedValue(undefined);
    const container = new Proxy(
      { register },
      {
        get(target, property, receiver) {
          if (property !== 'register') {
            throw new Error(`unexpected access: ${String(property)}`);
          }
          return Reflect.get(target, property, receiver);
        },
      },
    );

    const outcome = await registerV2ShellCache(container);

    expect(outcome).toEqual({ kind: 'registered', scope: V2_BASE_PATH });
    expect(register).toHaveBeenCalledOnce();
  });
});
