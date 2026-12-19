import {
  resolveQueuedWriteMethods,
  routeQueuedWriteTokenKey,
} from './consoleRateLimitWriteRouting';

describe('routeQueuedWriteTokenKey', () => {
  it('routes realistic queued-write token keys', () => {
    const cases: Array<{
      tokenKey: string;
      expected: ReturnType<typeof routeQueuedWriteTokenKey>;
    }> = [
      {
        tokenKey: 'https://github.com/acme/portal/issues/178',
        expected: { kind: 'repository', owner: 'acme', repo: 'portal' },
      },
      {
        tokenKey: 'https://github.com/acme/portal/pull/31',
        expected: { kind: 'repository', owner: 'acme', repo: 'portal' },
      },
      {
        tokenKey: 'https://github.com/orgs/acme/projects/18',
        expected: { kind: 'project' },
      },
      {
        tokenKey: 'https://github.com/projects/18',
        expected: null,
      },
      { tokenKey: 'not-a-github-url', expected: null },
    ];

    expect(
      cases.map(({ tokenKey }) => routeQueuedWriteTokenKey(tokenKey)),
    ).toEqual(cases.map(({ expected }) => expected));
  });
});

describe('resolveQueuedWriteMethods', () => {
  it('binds methods, finds prototype methods, skips missing names, and rejects synchronous throws', async () => {
    class Target {
      value = 'target';

      read(suffix: string): string {
        return `${this.value}:${suffix}`;
      }

      fail(): never {
        throw new Error('synchronous failure');
      }
    }
    const target = new Target();
    const methods = resolveQueuedWriteMethods(target, [
      'read',
      'missing',
      'fail',
    ]);

    expect(Object.keys(methods)).toEqual(['read', 'fail']);
    await expect(methods.read('value')).resolves.toBe('target:value');
    await expect(methods.fail()).rejects.toThrow('synchronous failure');
  });
});
