import type { Issue } from '../../../domain/entities/Issue';
import {
  createConsoleStatusChangeProcessor,
  type ConsoleStatusChangeProcessorDeps,
} from './consoleStatusChangeProcessor';
import { createConsoleGithubRateLimitPause } from './consoleGithubRateLimitPause';

const issue = (status: string): Issue => ({
  nameWithOwner: 'acme/repo',
  number: 1,
  title: 'Issue',
  state: 'OPEN',
  status,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url: 'https://github.com/acme/repo/issues/1',
  assignees: [],
  labels: [],
  org: 'acme',
  repo: 'repo',
  body: '',
  itemId: 'item-1',
  isPr: false,
  isInProgress: false,
  isClosed: false,
  createdAt: new Date(0),
  author: 'author',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const createDeps = (
  overrides: Partial<ConsoleStatusChangeProcessorDeps> = {},
) => {
  const deps: ConsoleStatusChangeProcessorDeps = {
    resolvePjcodeOfUrl: jest.fn(async (url: string) =>
      url.includes('unknown') ? null : 'acme',
    ),
    resolveUrlOfItemId: jest.fn(async (itemId: string) =>
      itemId === 'item-1' ? 'https://github.com/acme/repo/issues/1' : null,
    ),
    readIssue: jest.fn(async () => issue('Todo by human')),
    writeIssue: jest.fn(async () => undefined),
    rewriteLists: jest.fn(async () => 'wrote'),
    rateLimitPause: createConsoleGithubRateLimitPause(() => 1_000),
    log: jest.fn(),
    now: () => 1_000,
    ...overrides,
  };
  return deps;
};

describe('createConsoleStatusChangeProcessor', () => {
  it('reads and writes each configured URL, rewrites lists, and drops an unconfigured URL without reading GitHub', async () => {
    const deps = createDeps();
    await createConsoleStatusChangeProcessor(deps).submit(
      [
        'https://github.com/acme/repo/issues/1',
        'https://github.com/unknown/repo/issues/2',
      ],
      'api',
    );
    expect(deps.readIssue).toHaveBeenCalledTimes(1);
    expect(deps.writeIssue).toHaveBeenCalledWith(
      'acme',
      'https://github.com/acme/repo/issues/1',
      expect.anything(),
    );
    expect(deps.rewriteLists).toHaveBeenCalledWith('acme');
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('unknown'));
  });

  it('logs the number of GitHub requests the read actually made', async () => {
    const deps = createDeps({
      readIssue: jest.fn(async (_pjcode, _url, onRequest) => {
        onRequest();
        onRequest();
        return issue('Todo by human');
      }),
    });
    await createConsoleStatusChangeProcessor(deps).submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    expect(deps.log).toHaveBeenCalledWith(
      expect.stringContaining('requests=2'),
    );
  });

  it('performs exactly one additional read when the same URL is submitted while it is processing', async () => {
    let releaseRead: (() => void) | undefined;
    const firstRead = new Promise<Issue | null>((resolve) => {
      releaseRead = () => resolve(issue('Todo by human'));
    });
    const deps = createDeps({
      readIssue: jest
        .fn()
        .mockReturnValueOnce(firstRead)
        .mockResolvedValue(issue('Failed Preparation')),
    });
    const processor = createConsoleStatusChangeProcessor(deps);
    const first = processor.submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    const second = processor.submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    const third = processor.submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    releaseRead?.();
    await Promise.all([first, second, third]);
    expect(deps.readIssue).toHaveBeenCalledTimes(2);
  });

  it('keeps processing after a failed read, logs without the token, and does not reject', async () => {
    const deps = createDeps({
      readIssue: jest
        .fn()
        .mockRejectedValueOnce(new Error('token=secret read failed'))
        .mockResolvedValue(issue('Todo by human')),
    });
    await expect(
      createConsoleStatusChangeProcessor(deps).submit(
        ['https://github.com/acme/repo/issues/1'],
        'watch',
      ),
    ).resolves.toBe(false);
    expect(deps.writeIssue).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
    expect(deps.log).toHaveBeenCalledWith(
      expect.not.stringContaining('secret'),
    );
  });

  it('does not read a project while its rate-limit pause is active', async () => {
    const now = jest.fn(() => 1_000);
    const pause = createConsoleGithubRateLimitPause(now);
    pause.recordFailure('acme', new Error('Retry-After: 60'));
    const deps = createDeps({ rateLimitPause: pause, now });
    await createConsoleStatusChangeProcessor(deps).submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    expect(deps.readIssue).not.toHaveBeenCalled();
  });

  it('logs a status change skipped by the rate-limit pause', async () => {
    const now = () => 1_000;
    const pause = createConsoleGithubRateLimitPause(now);
    pause.recordFailure('acme', new Error('Retry-After: 60'));
    const log = jest.fn();
    const deps = createDeps({ rateLimitPause: pause, now, log });
    await createConsoleStatusChangeProcessor(deps).submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    expect(log).toHaveBeenCalledTimes(1);
    for (const field of [
      'project=acme',
      'trigger=api',
      'durationMs=',
      'requests=0',
    ]) {
      expect(log).toHaveBeenCalledWith(expect.stringContaining(field));
    }
  });

  it('resolves false for resolver failures and pauses while continuing other URLs', async () => {
    const failedUrl = 'https://github.com/acme/repo/issues/failed';
    const pausedUrl = 'https://github.com/acme/repo/issues/paused';
    const goodUrl = 'https://github.com/acme/repo/issues/good';
    const resolvePjcodeOfUrl = jest.fn(async (url: string) => {
      if (url === failedUrl) throw new Error('token=secret resolver failed');
      return url === pausedUrl ? 'acme' : 'globex';
    });
    const pause = createConsoleGithubRateLimitPause(() => 1_000);
    pause.recordFailure('acme', new Error('Retry-After: 60'));
    const deps = createDeps({ resolvePjcodeOfUrl, rateLimitPause: pause });
    await expect(
      createConsoleStatusChangeProcessor(deps).submit(
        [failedUrl, pausedUrl, goodUrl],
        'api',
      ),
    ).resolves.toBe(false);
    expect(deps.log).toHaveBeenCalledWith(
      expect.not.stringContaining('secret'),
    );
  });

  it('reports a failed read to the caller so the watch retries it', async () => {
    const deps = createDeps({
      readIssue: jest.fn(async () => {
        throw new Error('read failed');
      }),
    });
    await expect(
      createConsoleStatusChangeProcessor(deps).submit(
        ['https://github.com/acme/repo/issues/1'],
        'watch',
      ),
    ).resolves.toBe(false);
    expect(deps.writeIssue).not.toHaveBeenCalled();
    expect(deps.rewriteLists).not.toHaveBeenCalled();
  });

  it('dispatches resolved itemIds through URL processing and logs unresolved ids', async () => {
    const deps = createDeps();
    await expect(
      createConsoleStatusChangeProcessor(deps).submitItemIds(
        ['item-1', 'missing-item'],
        'api',
      ),
    ).resolves.toBe(true);
    expect(deps.resolveUrlOfItemId).toHaveBeenCalledTimes(2);
    expect(deps.readIssue).toHaveBeenCalledTimes(1);
    expect(deps.writeIssue).toHaveBeenCalledWith(
      'acme',
      'https://github.com/acme/repo/issues/1',
      expect.anything(),
    );
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('missing-item'));
  });

  it('catches and logs itemId resolver rejection and resolves false', async () => {
    const deps = createDeps({
      resolveUrlOfItemId: jest.fn(async () => {
        throw new Error('itemId lookup failed');
      }),
    });
    await expect(
      createConsoleStatusChangeProcessor(deps).submitItemIds(['item-1'], 'api'),
    ).resolves.toBe(false);
    expect(deps.log).toHaveBeenCalledWith(expect.stringContaining('item-1'));
  });
});
