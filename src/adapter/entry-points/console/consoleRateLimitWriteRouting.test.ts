import {
  createQueuedWriteTargetResolver,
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

describe('createQueuedWriteTargetResolver', () => {
  it('resolves repository and project targets with their configured methods', () => {
    const repositoryTarget = {
      repositoryMethod: jest.fn(),
      projectMethod: jest.fn(),
    };
    const projectTarget = {
      projectMethod: jest.fn(),
      repositoryMethod: jest.fn(),
    };
    const resolveProjectTarget = jest.fn(() => projectTarget);
    const resolveRepositoryTarget = jest.fn(() => repositoryTarget);
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget,
      resolveRepositoryTarget,
      projectMethodNames: ['projectMethod'],
      repositoryMethodNames: ['repositoryMethod'],
    });

    const cases = [
      {
        tokenKey: 'https://github.com/acme/portal/issues/178',
        expectedMethods: ['repositoryMethod'],
      },
      {
        tokenKey: 'https://github.com/orgs/acme/projects/18',
        expectedMethods: ['projectMethod'],
      },
    ];

    expect(
      cases.map(({ tokenKey }) => Object.keys(resolveTarget(tokenKey) ?? {})),
    ).toEqual(cases.map(({ expectedMethods }) => expectedMethods));
    expect(resolveRepositoryTarget).toHaveBeenCalledWith('acme', 'portal');
    expect(resolveProjectTarget).toHaveBeenCalledWith(
      'https://github.com/orgs/acme/projects/18',
    );
  });

  it('returns undefined for unroutable keys without calling a resolver', () => {
    const resolveProjectTarget = jest.fn(() => ({}));
    const resolveRepositoryTarget = jest.fn(() => ({}));
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget,
      resolveRepositoryTarget,
      projectMethodNames: [],
      repositoryMethodNames: [],
    });

    const cases = ['https://github.com/projects/18', 'not-a-github-url'];

    expect(cases.map((tokenKey) => resolveTarget(tokenKey))).toEqual([
      undefined,
      undefined,
    ]);
    expect(resolveProjectTarget).not.toHaveBeenCalled();
    expect(resolveRepositoryTarget).not.toHaveBeenCalled();
  });

  it('returns undefined when a repository target cannot be resolved', () => {
    const resolveRepositoryTarget = jest.fn(() => undefined);
    const resolveTarget = createQueuedWriteTargetResolver({
      resolveProjectTarget: jest.fn(() => ({})),
      resolveRepositoryTarget,
      projectMethodNames: [],
      repositoryMethodNames: ['repositoryMethod'],
    });

    expect(
      resolveTarget('https://github.com/acme/portal/issues/178'),
    ).toBeUndefined();
    expect(resolveRepositoryTarget).toHaveBeenCalledWith('acme', 'portal');
  });
});
