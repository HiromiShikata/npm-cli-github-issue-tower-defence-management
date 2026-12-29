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

  it('serializes rewrites for URLs in one project and starts the last rewrite after its cache write', async () => {
    const urls = [
      'https://github.com/acme/repo/issues/1',
      'https://github.com/acme/repo/issues/2',
    ];
    let activeRewrites = 0;
    let maxActiveRewrites = 0;
    const events: string[] = [];
    const deps = createDeps({
      resolvePjcodeOfUrl: jest.fn(async () => 'acme'),
      writeIssue: jest.fn(async (_pjcode, url) => {
        events.push(`write:${url}`);
      }),
      rewriteLists: jest.fn(async () => {
        activeRewrites++;
        maxActiveRewrites = Math.max(maxActiveRewrites, activeRewrites);
        events.push('rewrite');
        await Promise.resolve();
        activeRewrites--;
        return 'wrote';
      }),
    });
    await createConsoleStatusChangeProcessor(deps).submit(urls, 'api');
    expect(maxActiveRewrites).toBe(1);
    expect(events.lastIndexOf('rewrite')).toBeGreaterThan(
      events.indexOf(`write:${urls[1]}`),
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

  it('rewrites the lists of a project again after an earlier rewrite failed', async () => {
    let fail: (error: Error) => void = () => undefined;
    const rewriteLists = jest
      .fn<Promise<'wrote' | 'skipped'>, [string]>()
      .mockImplementationOnce(
        () =>
          new Promise((_resolve, reject) => {
            fail = reject;
          }),
      )
      .mockResolvedValue('wrote');
    const processor = createConsoleStatusChangeProcessor(
      createDeps({ rewriteLists }),
    );
    const first = processor.submit(
      ['https://github.com/acme/repo/issues/1'],
      'api',
    );
    const second = processor.submit(
      ['https://github.com/acme/repo/issues/2'],
      'api',
    );
    await new Promise((resolve) => setImmediate(resolve));
    fail(new Error('write failed'));
    await expect(Promise.all([first, second])).resolves.toEqual([false, true]);
    expect(rewriteLists).toHaveBeenCalledTimes(2);
  });
});
