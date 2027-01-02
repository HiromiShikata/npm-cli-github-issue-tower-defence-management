import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mock } from 'jest-mock-extended';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createFileRateLimitWriteQueue,
  RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
  type RateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { createLiveIssueReplayGuard } from './consoleRateLimitWriteRouting';
import type { RateLimitQueuedWrite } from '../../repositories/issue/rateLimitWriteQueue';
import { handleDeleteStory } from './consoleOperationApi';
import type { ConsoleOperationContext } from './consoleOperationApi';
import type { Issue } from '../../../domain/entities/Issue';
import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../domain/usecases/adapter-interfaces/ProjectRepository';
import {
  createConsolePressedOperationComparison,
  ConsoleReplayContinueAfterFailedCheckError,
  type ConsolePressedOperationComparison,
  type ConsolePressedOperationComparisonSources,
} from './consolePressedOperationComparison';
import {
  createConsolePressedOperationQueue,
  type ConsoleOperationResponse,
} from './consolePressedOperationQueue';

const resetAt = '2026-12-30T00:01:00.000Z';
const issueUrl = 'https://github.com/example/repository/issues/42';

describe('console pressed operation queue with a comparison', () => {
  let directory: string;
  let now: Date;
  let limited: boolean;
  let dispatched: string[];
  let compared: string[];
  let logs: string[];
  let liveIssue: Issue | undefined;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pressed-comparison-'));
    now = new Date('2026-12-30T00:00:00.000Z');
    limited = true;
    dispatched = [];
    compared = [];
    logs = [];
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const rateLimit = (): GitHubRateLimitError =>
    new GitHubRateLimitError('rate limited', resetAt);

  const dispatch = async (
    requestPath: string,
    body: Record<string, unknown>,
  ): Promise<ConsoleOperationResponse> => {
    if (limited) throw rateLimit();
    dispatched.push(requestPath);
    if (requestPath === '/api/renameissue' && liveIssue !== undefined) {
      liveIssue.title = String(body.newTitle);
    }
    return { statusCode: 200, body: { ok: true } };
  };

  const create = (comparison: ConsolePressedOperationComparison) => {
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const pressed = createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: (line) => logs.push(line),
      dispatch,
      comparison,
    });
    return {
      queue,
      run: (...args: Parameters<typeof pressed.run>) => pressed.run(...args),
      resend: () => pressed.resend(),
    };
  };

  const release = (): void => {
    limited = false;
    now = new Date(resetAt);
  };

  it('neither compares nor sends before the rate limit reset', async () => {
    const { run, resend, queue } = create({
      captureSeen: async () => ({ title: 'press' }),
      shouldSend: async (operation) => {
        compared.push(operation.requestPath);
        return true;
      },
    });
    await run('/api/renameissue', {});
    limited = false;
    await resend();
    expect({ compared, dispatched, queued: queue.list().length }).toEqual({
      compared: [],
      dispatched: [],
      queued: 1,
    });
    release();
    await resend();
    expect({ compared, dispatched, queued: queue.list().length }).toEqual({
      compared: ['/api/renameissue'],
      dispatched: ['/api/renameissue'],
      queued: 0,
    });
  });

  it('saves the seen value with the operation and drops an unsent one', async () => {
    const { run, resend, queue } = create({
      captureSeen: async () => ({ title: 'press' }),
      shouldSend: async (operation) => operation.seen?.title !== 'press',
    });
    await run('/api/renameissue', {});
    release();
    await resend();
    expect({ dispatched, queued: queue.list().length }).toEqual({
      dispatched: [],
      queued: 0,
    });
  });

  it('keeps sending later operations when recording an unsent one fails', async () => {
    const { run, resend, queue } = create({
      captureSeen: async () => ({}),
      shouldSend: async (operation) => {
        if (operation.requestPath === '/api/renameissue') {
          throw new Error('record could not be posted');
        }
        return true;
      },
    });
    await run('/api/renameissue', {});
    await run('/api/issuebody', {});
    release();
    await resend();
    expect({ dispatched, queued: queue.list().length }).toEqual({
      dispatched: ['/api/issuebody'],
      queued: 1,
    });
  });

  it('records one cap comment for a persistent comparison read failure and sends later operations', async () => {
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueByUrl.mockRejectedValue(
      new Error('HTTP 403 Forbidden'),
    );
    issueRepository.createCommentByUrl.mockResolvedValue({
      id: 1,
      author: 'example',
      body: '',
      createdAt: new Date(resetAt),
    });
    const comparison = createConsolePressedOperationComparison({
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      readLiveProject: async (project) => project,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    });
    const { run, resend, queue } = create(comparison);
    await run('/api/renameissue', {
      issueUrl,
      newTitle: 'B',
      seenTitle: 'A',
    });
    await run('/api/issuebody', { issueUrl, body: 'later' });
    release();

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS * 2;
      attempt += 1
    )
      await resend();

    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(2);
    expect(issueRepository.createCommentByUrl.mock.calls[0]?.[0]).toBe(
      issueUrl,
    );
    expect(issueRepository.createCommentByUrl.mock.calls[0]?.[1]).toEqual(
      expect.stringMatching(
        /queued operation was not sent because it could not be checked.*Route: \/api\/renameissue.*intended request.*press time.*HTTP 403 Forbidden/s,
      ),
    );
    expect(issueRepository.createCommentByUrl.mock.calls[1]?.[1]).toEqual(
      expect.stringMatching(
        /queued operation was not sent because it could not be checked.*Route: \/api\/issuebody.*intended request.*press time.*HTTP 403 Forbidden/s,
      ),
    );
    expect(dispatched).toEqual([]);
    expect(queue.list()).toHaveLength(0);
  });

  it('compares a later operation on another item after an earlier operation reaches the attempt cap', async () => {
    const otherIssueUrl = 'https://github.com/example/repository/issues/43';
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueByUrl.mockImplementation(async (url) => {
      if (url === issueUrl) throw new Error('HTTP 403 Forbidden');
      return {
        url: otherIssueUrl,
        nameWithOwner: 'example/repository',
        number: 43,
        title: 'changed later',
        body: '',
        state: 'OPEN',
        labels: [],
        assignees: [],
        org: 'example',
        repo: 'repository',
        itemId: 'item-43',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date(resetAt),
        author: 'example',
        closingIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
        plainCrossRepoIssueReferenceUrls: [],
        estimationMinutes: null,
        completionDate50PercentConfidence: null,
        status: 'Preparation',
        story: null,
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
      };
    });
    issueRepository.createCommentByUrl.mockResolvedValue({
      id: 1,
      author: 'example',
      body: '',
      createdAt: new Date(resetAt),
    });
    const comparison = createConsolePressedOperationComparison({
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      readLiveProject: async (project) => project,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    });
    const { run, resend, queue } = create(comparison);
    await run('/api/renameissue', { issueUrl, newTitle: 'B', seenTitle: 'A' });
    await run('/api/renameissue', {
      issueUrl: otherIssueUrl,
      newTitle: 'B',
      seenTitle: 'A',
    });
    release();

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    )
      await resend();

    expect(dispatched).toEqual([]);
    expect(
      issueRepository.createCommentByUrl.mock.calls.map((call) => call[0]),
    ).toEqual([issueUrl, otherIssueUrl]);
    expect(queue.list()).toHaveLength(0);
  });

  it('stops retrying a record post failure at the cap and sends later operations', async () => {
    const issueRepository = mock<IssueRepository>();
    const liveIssueForComparison = mock<Issue>();
    liveIssueForComparison.title = 'live';
    issueRepository.getIssueByUrl.mockResolvedValue(liveIssueForComparison);
    issueRepository.createCommentByUrl.mockRejectedValue(new Error('HTTP 404'));
    const comparison = createConsolePressedOperationComparison({
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      readLiveProject: async (project) => project,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    });
    const { run, resend, queue } = create(comparison);
    await run('/api/renameissue', {
      issueUrl,
      newTitle: 'desired',
      seenTitle: 'before',
    });
    await run('/api/issuebody', { issueUrl, body: 'later' });
    release();

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    )
      await resend();

    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(
      RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1,
    );
    expect(issueRepository.createCommentByUrl.mock.calls[0]?.[0]).toBe(
      issueUrl,
    );
    expect(dispatched).toEqual(['/api/issuebody']);
    expect(queue.list()).toHaveLength(1);
    expect(queue.list()[0]?.args[0]).toEqual(
      expect.objectContaining({ failed: true }),
    );

    await resend();
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(
      RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1,
    );
  });

  it('sends later operations when a changed item has no story record target', async () => {
    const noTarget = jest.fn<
      Promise<boolean>,
      [
        Parameters<
          NonNullable<ConsolePressedOperationComparison['shouldSend']>
        >[0],
      ]
    >((operation) =>
      operation.requestPath === '/api/storycolor'
        ? Promise.reject(
            new ConsoleReplayContinueAfterFailedCheckError(
              'changed-item comment target unavailable',
            ),
          )
        : Promise.resolve(true),
    );
    const { run, resend, queue } = create({
      captureSeen: async () => ({}),
      shouldSend: noTarget,
    });
    await run('/api/storycolor', {});
    await run('/api/issuebody', {});
    release();

    await resend();

    expect(
      noTarget.mock.calls.filter(
        ([operation]) => operation.requestPath === '/api/storycolor',
      ),
    ).toHaveLength(1);
    expect(dispatched).toEqual(['/api/issuebody']);
    expect(queue.list()).toHaveLength(1);
    expect(queue.list()[0]?.args[0]).toEqual(
      expect.objectContaining({ failed: true }),
    );
    expect(logs.join('\n')).toContain(
      'changed-item comment target unavailable',
    );
  });

  it('waits for the reset when reading for the comparison is rate limited', async () => {
    const { run, resend, queue } = create({
      captureSeen: async () => ({}),
      shouldSend: async () => {
        throw rateLimit();
      },
    });
    await run('/api/renameissue', {});
    release();
    await resend();
    expect({ dispatched, queued: queue.list().length }).toEqual({
      dispatched: [],
      queued: 1,
    });
  });

  it('does not drop later operations when a comparison read fails', async () => {
    liveIssue = {
      url: issueUrl,
      nameWithOwner: 'example/repository',
      number: 42,
      title: 'A',
      body: '',
      state: 'OPEN',
      labels: [],
      assignees: [],
      org: 'example',
      repo: 'repository',
      itemId: 'item-42',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date(resetAt),
      author: 'example',
      closingIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
      plainCrossRepoIssueReferenceUrls: [],
      estimationMinutes: null,
      completionDate50PercentConfidence: null,
      status: 'Preparation',
      story: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
    };
    const issueRepository = mock<IssueRepository>();
    issueRepository.readCachedIssues.mockResolvedValue({
      issues: [liveIssue],
      lastFetchedAt: resetAt,
    });
    let comparisonReadFailure = true;
    issueRepository.getIssueByUrl.mockImplementation(async () => {
      if (comparisonReadFailure) {
        comparisonReadFailure = false;
        throw new Error('HTTP 502');
      }
      return liveIssue ?? null;
    });
    const comparisonSources: ConsolePressedOperationComparisonSources = {
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      readLiveProject: async (project) => project,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    };
    const comparison =
      createConsolePressedOperationComparison(comparisonSources);
    const { run, resend, queue } = create(comparison);
    await run('/api/renameissue', {
      issueUrl,
      newTitle: 'B',
      seenTitle: 'A',
    });
    await run('/api/renameissue', {
      issueUrl,
      newTitle: 'C',
      seenTitle: 'B',
    });
    release();
    await resend();
    expect({ dispatched, queued: queue.list().length }).toEqual({
      dispatched: [],
      queued: 2,
    });
    await resend();
    expect({ dispatched, queued: queue.list().length }).toEqual({
      dispatched: ['/api/renameissue', '/api/renameissue'],
      queued: 0,
    });
  });

  it.each([
    { name: 'the story record is unavailable', unresolvedProject: false },
    { name: 'the project is unresolved', unresolvedProject: true },
  ])(
    'keeps a changed operation with $name and sends the later operation',
    async ({ unresolvedProject }) => {
      let replaying = false;
      const project: Project = {
        id: 'project',
        url: 'https://github.com/users/example/projects/1',
        databaseId: 1,
        name: 'example',
        status: { name: 'Status', fieldId: 'status', statuses: [] },
        nextActionDate: null,
        nextActionHour: null,
        story: {
          name: 'Story',
          fieldId: 'story',
          databaseId: 1,
          stories: [
            { id: 'story', name: 'Story', color: 'GRAY', description: '' },
          ],
          workflowManagementStory: { id: 'story', name: 'Story' },
        },
        remainingEstimationMinutes: null,
        dependedIssueUrlSeparatedByComma: null,
        completionDate50PercentConfidence: null,
        agent: null,
      };
      const liveProject: Project = {
        ...project,
        story:
          project.story === null
            ? null
            : {
                ...project.story,
                stories: [
                  {
                    id: 'story',
                    name: 'Story',
                    color: 'PINK',
                    description: '',
                  },
                ],
              },
      };
      const storyIssue: Issue = {
        url: issueUrl,
        nameWithOwner: 'example/repository',
        number: 42,
        title: 'Story',
        body: '',
        state: 'OPEN',
        labels: [],
        assignees: [],
        org: 'example',
        repo: 'repository',
        itemId: 'item-42',
        isPr: false,
        isInProgress: false,
        isClosed: false,
        createdAt: new Date(resetAt),
        author: 'example',
        closingIssueReferenceUrls: [],
        agent: null,
        stateReason: null,
        plainCrossRepoIssueReferenceUrls: [],
        estimationMinutes: null,
        completionDate50PercentConfidence: null,
        status: 'Preparation',
        story: 'Story',
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
      };
      const issueRepository = mock<IssueRepository>();
      issueRepository.readCachedIssues.mockImplementation(async () => ({
        issues: replaying ? [] : [storyIssue],
        lastFetchedAt: resetAt,
      }));
      const comparison = createConsolePressedOperationComparison({
        resolveIssueRepository: () => issueRepository,
        resolveProject: async () =>
          replaying && unresolvedProject ? null : { project },
        readLiveProject: async () => liveProject,
        readMaxPreparingIssuesCount: async () => null,
        log: () => undefined,
      });
      const queue = createFileRateLimitWriteQueue(
        join(directory, 'pressed.json'),
      );
      const sent: string[] = [];
      const pressed = createConsolePressedOperationQueue({
        queue,
        now: () => now,
        log: () => undefined,
        comparison,
        dispatch: async (requestPath) => {
          if (limited) throw rateLimit();
          sent.push(requestPath);
          return { statusCode: 200, body: { ok: true } };
        },
      });
      await pressed.run('/api/storycolor', {
        pjcode: 'example',
        storyOptionId: 'story',
        newColor: 'BLUE',
      });
      await pressed.run('/api/issuebody', { issueUrl, body: 'later' });
      replaying = true;
      release();
      await pressed.resend();
      expect({ sent, queued: queue.list().length }).toEqual({
        sent: ['/api/issuebody'],
        queued: 1,
      });
    },
  );

  it('records a permanently missing item and sends the later operation when recording fails', async () => {
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueOrPullRequestComments.mockRejectedValue(
      new Error(`Failed to fetch comments for ${issueUrl}: HTTP 404 Not Found`),
    );
    issueRepository.createCommentByUrl.mockRejectedValue(
      new Error('record unavailable'),
    );
    const comparison = createConsolePressedOperationComparison({
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      readLiveProject: async () => null,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    });
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const sent: string[] = [];
    const pressed = createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: () => undefined,
      comparison,
      dispatch: async (requestPath) => {
        if (limited) throw rateLimit();
        sent.push(requestPath);
        return { statusCode: 200, body: { ok: true } };
      },
    });
    await pressed.run('/api/issuecommentbody', {
      issueUrl,
      commentId: 1,
      body: 'new comment',
      seenCommentBody: 'old comment',
    });
    await pressed.run('/api/issuebody', { issueUrl, body: 'later' });
    release();
    await pressed.resend();
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledWith(
      issueUrl,
      expect.stringContaining('/api/issuecommentbody'),
    );
    expect({ sent, queued: queue.list().length }).toEqual({
      sent: ['/api/issuebody'],
      queued: 1,
    });
  });

  it('does not compare follow-up work of a rewrite that was already sent', async () => {
    const { resend, queue } = create({
      captureSeen: async () => ({ title: 'press' }),
      shouldSend: async () => {
        compared.push('compared');
        return false;
      },
    });
    limited = false;
    const response = await createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: () => undefined,
      comparison: {
        captureSeen: async () => ({ title: 'press' }),
        shouldSend: async () => false,
      },
      dispatch: async () => ({
        statusCode: 200,
        body: { ok: true },
        backgroundTask: Promise.reject(rateLimit()),
      }),
    }).run('/api/renamestory', {});
    await response.backgroundTask;
    release();
    await resend();
    expect({ compared, dispatched }).toEqual({
      compared: [],
      dispatched: ['/api/renamestory'],
    });
  });

  it('keeps the accepted and press times on a replayed delete-story body', async () => {
    limited = false;
    const bodies: Record<string, unknown>[] = [];
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'replay-body.json'),
    );
    const pressed = createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: () => undefined,
      dispatch: async (_requestPath, body) => {
        bodies.push({ ...body });
        return {
          statusCode: 200,
          body: { ok: true },
          replayBody: { marker: 'replayed' },
          backgroundTask: Promise.reject(rateLimit()),
        };
      },
    });
    const pressedAt = '2026-12-29T23:30:00.000Z';
    const response = await pressed.run('/api/deletestory', { pressedAt });
    await response.backgroundTask?.catch(() => undefined);
    release();
    await pressed.resend();
    await pressed.resend();

    expect(bodies.length).toBeGreaterThanOrEqual(2);
    expect(bodies[bodies.length - 1]).toEqual(
      expect.objectContaining({
        marker: 'replayed',
        pressedAt,
        acceptedAt: '2026-12-30T00:00:00.000Z',
      }),
    );
  });

  it('records the owner press time, not the resend time, in the changed-item comment', async () => {
    const issueRepository = mock<IssueRepository>();
    issueRepository.getIssueByUrl.mockResolvedValue({
      url: issueUrl,
      nameWithOwner: 'example/repository',
      number: 42,
      title: 'changed by someone else',
      body: '',
      state: 'OPEN',
      labels: [],
      assignees: [],
      org: 'example',
      repo: 'repository',
      itemId: 'item-42',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date(resetAt),
      author: 'example',
      closingIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
      plainCrossRepoIssueReferenceUrls: [],
      estimationMinutes: null,
      completionDate50PercentConfidence: null,
      status: 'Preparation',
      story: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
    });
    issueRepository.createCommentByUrl.mockResolvedValue({
      id: 1,
      author: 'example',
      body: '',
      createdAt: new Date(resetAt),
    });
    const pressedAt = '2026-12-29T23:30:00.000Z';
    const comparison = createConsolePressedOperationComparison({
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => null,
      readLiveProject: async (project) => project,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    });
    const { run, resend } = create(comparison);
    await run('/api/renameissue', {
      issueUrl,
      newTitle: 'B',
      seenTitle: 'A',
      pressedAt,
    });
    release();
    await resend();

    expect(dispatched).toEqual([]);
    expect(issueRepository.createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(issueRepository.createCommentByUrl.mock.calls[0]?.[1]).toEqual(
      expect.stringMatching(
        new RegExp(
          `was not sent because the item had changed.*press time: ${pressedAt}\\.`,
          's',
        ),
      ),
    );
  });
});

describe('console write replay comparison', () => {
  it.each([
    {
      method: 'closeIssueByUrl',
      field: 'state',
      seen: 'OPEN',
      live: 'CLOSED',
      args: [issueUrl],
      intended: 'CLOSED',
    },
    {
      method: 'updateStatus',
      field: 'status',
      seen: 'Preparation',
      live: 'Awaiting Workspace',
      args: ['Awaiting Workspace'],
      intended: 'Awaiting Workspace',
    },
    {
      method: 'updateIssueTitle',
      field: 'title',
      seen: 'before',
      live: 'desired',
      args: [issueUrl, {}, 'desired'],
      intended: 'desired',
    },
  ])(
    '$method records a changed live value even when it already equals the intended value',
    async ({ method, field, seen, live, args, intended }) => {
      const item: RateLimitQueuedWrite = {
        id: `${method}-changed-live`,
        tokenKey: issueUrl,
        method,
        args,
        enqueuedAt: '2026-12-30T00:00:00.000Z',
        rateLimitResetAt: resetAt,
        resendAttempts: 0,
        ownerSeen: { [field]: seen },
      };
      const issueRepository = mock<IssueRepository>();
      const createCommentByUrl = issueRepository.createCommentByUrl;
      createCommentByUrl.mockResolvedValue({
        id: 1,
        author: 'example',
        body: '',
        createdAt: new Date(resetAt),
      });
      const guard = createLiveIssueReplayGuard({
        readLiveIssue: jest.fn().mockResolvedValue({ [field]: live }),
        resolveTarget: () => ({
          createCommentByUrl: async (...args: unknown[]): Promise<unknown> => {
            if (typeof args[0] !== 'string' || typeof args[1] !== 'string') {
              throw new Error('unexpected comment arguments');
            }
            return createCommentByUrl(args[0], args[1]);
          },
        }),
        log: () => undefined,
      });

      await expect(guard(item)).resolves.toBe(false);
      expect(createCommentByUrl).toHaveBeenCalledTimes(1);
      expect(createCommentByUrl.mock.calls[0][1]).toContain(live);
      expect(createCommentByUrl.mock.calls[0][1]).toContain(intended);
    },
  );
});

describe('saved delete-story background follow-up', () => {
  type Scenario = {
    storyClosed?: boolean;
    taskStory?: string | null;
    storyTitle?: string;
    clearRateLimited?: boolean;
    closeRateLimited?: boolean;
    beforeReset?: boolean;
  };

  const runScenario = async (scenario: Scenario) => {
    const project: Project = {
      id: 'project',
      url: 'https://github.com/orgs/example/projects/1',
      databaseId: 1,
      name: 'example',
      status: { name: 'Status', fieldId: 'status', statuses: [] },
      nextActionDate: null,
      nextActionHour: null,
      story: {
        name: 'Story',
        fieldId: 'story',
        databaseId: 1,
        stories: [
          { id: 'remove', name: 'Remove', color: 'RED', description: '' },
        ],
        workflowManagementStory: { id: 'workflow', name: 'Workflow' },
      },
      remainingEstimationMinutes: null,
      dependedIssueUrlSeparatedByComma: null,
      completionDate50PercentConfidence: null,
      agent: null,
    };
    const storyIssue: Issue = {
      url: 'https://github.com/example/repository/issues/7',
      nameWithOwner: 'example/repository',
      number: 7,
      title: 'Remove',
      body: '',
      state: 'OPEN',
      labels: [],
      assignees: [],
      org: 'example',
      repo: 'repository',
      itemId: 'story-item',
      isPr: false,
      isInProgress: false,
      isClosed: false,
      createdAt: new Date(resetAt),
      author: 'example',
      closingIssueReferenceUrls: [],
      agent: null,
      stateReason: null,
      plainCrossRepoIssueReferenceUrls: [],
      estimationMinutes: null,
      completionDate50PercentConfidence: null,
      status: 'Preparation',
      story: 'Remove',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
    };
    const storyTask: Issue = {
      ...storyIssue,
      url: 'https://github.com/example/repository/issues/8',
      number: 8,
      title: 'Task',
      itemId: 'task-item',
      story: null,
    };
    const updateStoryList = jest
      .fn()
      .mockImplementation(
        async (
          _project: Project,
          stories: NonNullable<Project['story']>['stories'],
        ) => {
          if (project.story !== null) project.story.stories = stories;
          return stories;
        },
      );
    const getProject = jest.fn().mockResolvedValue(project);
    let closeRateLimited = scenario.closeRateLimited !== false;
    const closeIssueByUrl = jest.fn().mockImplementation(async () => {
      if (closeRateLimited) {
        closeRateLimited = false;
        throw new GitHubRateLimitError('rate limited', resetAt);
      }
      storyIssue.state = 'CLOSED';
      storyIssue.isClosed = true;
    });
    let clearRateLimited = scenario.clearRateLimited === true;
    const clearProjectField = jest.fn().mockImplementation(async () => {
      if (clearRateLimited) {
        clearRateLimited = false;
        throw new GitHubRateLimitError('rate limited', resetAt);
      }
      storyTask.story = null;
    });
    const issueRepository = mock<IssueRepository>();
    const story = project.story?.stories[0];
    if (story === undefined) throw new Error('story fixture is missing');
    issueRepository.getStoryObjectMap.mockImplementation(
      async () =>
        new Map([
          [
            'remove',
            {
              story: { ...story },
              storyIssue: { ...storyIssue },
              issues: [{ ...storyTask }],
            },
          ],
        ]),
    );
    issueRepository.getAllIssues.mockResolvedValue({
      issues: [storyIssue, storyTask],
      project,
      cacheUsed: false,
    });
    issueRepository.getLastIssuesFetchedAt.mockReturnValue(null);
    issueRepository.readCachedIssues.mockResolvedValue({
      issues: [storyIssue, storyTask],
      lastFetchedAt: resetAt,
    });
    issueRepository.getIssueByUrl.mockImplementation(async (url) =>
      url === storyIssue.url ? storyIssue : storyTask,
    );
    issueRepository.closeIssueByUrl.mockImplementation(closeIssueByUrl);
    issueRepository.clearProjectField.mockImplementation(clearProjectField);
    const createCommentByUrl = jest.fn().mockResolvedValue({
      id: 1,
      author: 'example',
      body: '',
      createdAt: new Date(resetAt),
    });
    issueRepository.createCommentByUrl.mockImplementation(createCommentByUrl);
    const projectRepository: Pick<
      ProjectRepository,
      'updateStoryList' | 'getProject'
    > = {
      updateStoryList,
      getProject,
    };
    const context: ConsoleOperationContext = {
      ...mock<ConsoleOperationContext>(),
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => ({ pjcode: 'example', project }),
      isPjcodeConfigured: () => true,
      isRepositoryConfigured: null,
      consoleDataOutputDir: null,
      issueAttachmentRepository: null,
      resolveProjectRepository: () => projectRepository,
      invalidateProject: null,
      updateProjectCacheEntry: null,
      patchItemIntoQueuedTab: null,
      resolveWorkflowProjectBinding: null,
      workflowRepositoryNameWithOwner: null,
    };
    const items: RateLimitQueuedWrite[] = [];
    const queue = {
      append: (item: RateLimitQueuedWrite) => items.push(item),
      list: () => [...items],
      update: (item: RateLimitQueuedWrite) => {
        const index = items.findIndex((current) => current.id === item.id);
        if (index >= 0) items[index] = item;
      },
      remove: (id: string) => {
        const index = items.findIndex((item) => item.id === id);
        if (index >= 0) items.splice(index, 1);
      },
      deadLetter: (id: string) => {
        const index = items.findIndex((item) => item.id === id);
        if (index >= 0) items.splice(index, 1);
      },
    } satisfies RateLimitWriteQueue;
    const comparison = createConsolePressedOperationComparison({
      resolveIssueRepository: () => issueRepository,
      resolveProject: async () => ({ project }),
      readLiveProject: async () => project,
      readMaxPreparingIssuesCount: async () => null,
      log: () => undefined,
    });
    const dispatches: ConsoleOperationResponse[] = [];
    let now = new Date('2026-12-30T00:00:00.000Z');
    const dispatch = async (
      requestPath: string,
      body: Record<string, unknown>,
    ) => {
      if (requestPath !== '/api/deletestory')
        throw new Error('unexpected route');
      const response = await handleDeleteStory(context, body);
      dispatches.push(response);
      return response;
    };
    const pressed = createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: () => undefined,
      dispatch,
      comparison,
    });
    const response = await pressed.run('/api/deletestory', {
      pjcode: 'example',
      storyOptionId: 'remove',
    });
    await response.backgroundTask;
    if (scenario.clearRateLimited !== true) {
      updateStoryList.mockClear();
      closeIssueByUrl.mockClear();
      clearProjectField.mockClear();
      createCommentByUrl.mockClear();
    }
    if (scenario.storyClosed === true) {
      storyIssue.state = 'CLOSED';
      storyIssue.isClosed = true;
    }
    if (scenario.taskStory !== undefined) storyTask.story = scenario.taskStory;
    if (scenario.storyTitle !== undefined)
      storyIssue.title = scenario.storyTitle;
    if (!scenario.beforeReset) {
      now = new Date(resetAt);
      await pressed.resend();
    }
    return {
      dispatches,
      updateStoryList,
      closeIssueByUrl,
      clearProjectField,
      createCommentByUrl,
      items,
      storyIssue,
      storyTask,
    };
  };

  it('replays unchanged follow-up writes once', async () => {
    const result = await runScenario({});
    expect(result.closeIssueByUrl).toHaveBeenCalledTimes(1);
    expect(result.clearProjectField).toHaveBeenCalledTimes(1);
    expect(result.updateStoryList).not.toHaveBeenCalled();
    expect(result.createCommentByUrl).not.toHaveBeenCalled();
    expect(result.items).toHaveLength(0);
  });

  it.each([
    ['story issue closed by someone else', { storyClosed: true }],
    ['task moved to another story', { taskStory: 'other' }],
  ])('%s records one change and performs no write', async (_name, scenario) => {
    const result = await runScenario(scenario);
    expect(result.closeIssueByUrl).not.toHaveBeenCalled();
    expect(result.clearProjectField).not.toHaveBeenCalled();
    expect(result.createCommentByUrl).toHaveBeenCalledTimes(1);
    expect(result.items).toHaveLength(0);
  });

  it('does not send the follow-up before the reset', async () => {
    const result = await runScenario({ beforeReset: true });
    expect(result.closeIssueByUrl).not.toHaveBeenCalled();
    expect(result.clearProjectField).not.toHaveBeenCalled();
    expect(result.dispatches).toHaveLength(1);
  });

  it('does not close again when clearing retries after the close', async () => {
    const result = await runScenario({
      closeRateLimited: false,
      clearRateLimited: true,
    });
    expect(result.closeIssueByUrl).toHaveBeenCalledTimes(1);
    expect(result.clearProjectField).toHaveBeenCalledTimes(2);
    expect(result.createCommentByUrl).not.toHaveBeenCalled();
    expect(result.items).toHaveLength(0);
  });

  it('treats a story issue rename as unchanged', async () => {
    const result = await runScenario({ storyTitle: 'Renamed' });
    expect(result.closeIssueByUrl).toHaveBeenCalledTimes(1);
    expect(result.clearProjectField).toHaveBeenCalledTimes(1);
    expect(result.createCommentByUrl).not.toHaveBeenCalled();
    expect(result.items).toHaveLength(0);
  });
});
