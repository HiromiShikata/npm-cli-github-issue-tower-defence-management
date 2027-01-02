import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileRateLimitWriteQueue,
  RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS,
  resendQueuedRateLimitWrites,
  type RateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createConsolePressedOperationQueue,
  listConsoleUnwrittenOperations,
  resendConsoleQueuedWrites,
  type ConsoleOperationResponse,
} from './consolePressedOperationQueue';

const resetAt = '2026-12-29T00:01:00.000Z';

describe('consolePressedOperationQueue', () => {
  let directory: string;
  let writeQueue: RateLimitWriteQueue;
  let now: Date;
  let writes: string[];
  let limited: boolean;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pressed-operation-queue-'));
    writeQueue = createFileRateLimitWriteQueue(join(directory, 'writes.json'));
    now = new Date('2026-12-29T00:00:00.000Z');
    writes = [];
    limited = true;
  });

  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  it('does not post a comment twice when the first accepted write times out', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/1';
    const body = 'accepted comment';
    const comments: Array<{ url: string; body: string; createdAt: Date }> = [];
    let createCommentCalls = 0;
    let dispatchCalls = 0;
    const target = {
      createComment: async (receivedIssueUrl: string, commentBody: string) => {
        expect(receivedIssueUrl).toBe(issueUrl);
        createCommentCalls += 1;
        comments.push({ url: issueUrl, body: commentBody, createdAt: now });
        if (createCommentCalls === 1) {
          throw new Error('request timed out after acceptance');
        }
        return { body: commentBody };
      },
      getIssueOrPullRequestComments: async (receivedIssueUrl: string) => {
        expect(receivedIssueUrl).toBe(issueUrl);
        return comments.filter((comment) => comment.url === receivedIssueUrl);
      },
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createComment'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch: async (_requestPath, requestBody) => {
        dispatchCalls += 1;
        if (dispatchCalls === 1) {
          throw new GitHubRateLimitError('exhausted', resetAt);
        }
        return {
          statusCode: 200,
          body: await wrapped.createComment(
            String(requestBody.issueUrl),
            String(requestBody.text),
          ),
        };
      },
    });

    await queue.run('/api/comment', {
      actionId: 'a1',
      acceptsInProgress: true,
      issueUrl,
      text: body,
    });
    now = new Date(resetAt);
    await queue.resend();
    await queue.resend();

    expect(comments.map((comment) => comment.body)).toEqual([body]);
    expect(pressedQueue.list()).toEqual([]);
  });

  it('retries an accepted comment once when the first write fails before storing', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/1';
    const body = 'retry comment';
    const comments: Array<{ url: string; body: string; createdAt: Date }> = [];
    let createCommentCalls = 0;
    let dispatchCalls = 0;
    const target = {
      createComment: async (receivedIssueUrl: string, commentBody: string) => {
        expect(receivedIssueUrl).toBe(issueUrl);
        createCommentCalls += 1;
        if (createCommentCalls === 1) {
          throw new Error('request failed before storage');
        }
        comments.push({ url: issueUrl, body: commentBody, createdAt: now });
        return { body: commentBody };
      },
      getIssueOrPullRequestComments: async (receivedIssueUrl: string) => {
        expect(receivedIssueUrl).toBe(issueUrl);
        return comments.filter((comment) => comment.url === receivedIssueUrl);
      },
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createComment'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch: async (_requestPath, requestBody) => {
        dispatchCalls += 1;
        if (dispatchCalls === 1) {
          throw new GitHubRateLimitError('exhausted', resetAt);
        }
        return {
          statusCode: 200,
          body: await wrapped.createComment(
            String(requestBody.issueUrl),
            String(requestBody.text),
          ),
        };
      },
    });

    await queue.run('/api/comment', {
      actionId: 'a2',
      acceptsInProgress: true,
      issueUrl,
      text: body,
    });
    now = new Date(resetAt);
    await queue.resend();
    await queue.resend();

    expect(comments.map((comment) => comment.body)).toEqual([body]);
    expect(pressedQueue.list()).toEqual([]);
  });

  it('does not duplicate a createCommentByUrl that stores then throws during replay', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/1';
    const body = 'accepted reply';
    const comments: Array<{ url: string; body: string; createdAt: Date }> = [];
    let attempts = 0;
    const target = {
      createCommentByUrl: async (
        receivedIssueUrl: string,
        commentBody: string,
      ) => {
        expect(receivedIssueUrl).toBe(issueUrl);
        attempts += 1;
        comments.push({
          url: receivedIssueUrl,
          body: commentBody,
          createdAt: now,
        });
        if (attempts === 1) throw new Error('HTTP 503 after acceptance');
        return { body: commentBody, createdAt: now };
      },
      getIssueOrPullRequestComments: async (receivedIssueUrl: string) =>
        comments.filter((comment) => comment.url === receivedIssueUrl),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createCommentByUrl'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    let dispatchAttempts = 0;
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        now: () => now,
        log: () => undefined,
        dispatch: async (_requestPath, requestBody) => {
          dispatchAttempts += 1;
          if (dispatchAttempts === 1) {
            throw new GitHubRateLimitError('exhausted', resetAt);
          }
          return {
            statusCode: 200,
            body: await wrapped.createCommentByUrl(
              String(requestBody.issueUrl),
              String(requestBody.text),
            ),
          };
        },
      });
    const queue = createQueue();

    await expect(
      queue.run('/api/comment', {
        actionId: 'accepted-reply',
        acceptsInProgress: true,
        issueUrl,
        text: body,
      }),
    ).resolves.toEqual({ statusCode: 200, body: { ok: true, queued: true } });
    expect(pressedQueue.list()).toHaveLength(1);
    now = new Date(resetAt);
    await createQueue().resend();
    await createQueue().resend();

    expect(comments.map((comment) => comment.body)).toEqual([body]);
    expect(
      createFileRateLimitWriteQueue(join(directory, 'pressed.json')).list(),
    ).toEqual([]);
  });

  it('passes the landed createCommentByUrl result to replay dispatch', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/1';
    const body = 'accepted reply';
    const comments: Array<{ url: string; body: string; createdAt: Date }> = [];
    const receivedBodies: unknown[] = [];
    let attempts = 0;
    const target = {
      createCommentByUrl: async (_url: string, commentBody: string) => {
        attempts += 1;
        comments.push({ url: _url, body: commentBody, createdAt: now });
        if (attempts === 1) throw new Error('HTTP 503 after acceptance');
        return { body: commentBody, createdAt: now };
      },
      getIssueOrPullRequestComments: async (url: string) =>
        comments.filter((comment) => comment.url === url),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createCommentByUrl'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    let dispatchAttempts = 0;
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(
          join(directory, 'pressed-result.json'),
        ),
        now: () => now,
        log: () => undefined,
        dispatch: async (_path, requestBody) => {
          dispatchAttempts += 1;
          if (dispatchAttempts === 1) {
            throw new GitHubRateLimitError('exhausted', resetAt);
          }
          const result = await wrapped.createCommentByUrl(
            String(requestBody.issueUrl),
            String(requestBody.text),
          );
          receivedBodies.push(result.body);
          return { statusCode: 200, body: result };
        },
      });
    await createQueue().run('/api/comment', {
      actionId: 'comment-result',
      acceptsInProgress: true,
      issueUrl,
      text: body,
    });

    now = new Date(resetAt);
    await createQueue().resend();
    await createQueue().resend();

    expect(receivedBodies).toEqual([body]);
    expect(comments.map((comment) => comment.body)).toEqual([body]);
  });

  it('does not duplicate a createNewIssue that stores then throws during replay', async () => {
    const issues: Array<{
      number: number;
      title: string;
      body: string;
      url: string;
      createdAt: Date;
    }> = [];
    const receivedNumbers: unknown[] = [];
    let attempts = 0;
    const target = {
      createNewIssue: async (
        _owner: string,
        _repo: string,
        title: string,
        body: string,
      ) => {
        attempts += 1;
        const issue = {
          number: 42,
          title,
          body,
          url: 'https://github.com/example/repository/issues/42',
          createdAt: now,
        };
        issues.push(issue);
        if (attempts === 1) throw new Error('HTTP 503 after acceptance');
        return issue.number;
      },
      searchIssue: async (query: {
        owner: string;
        repositoryName: string;
        type?: 'issue' | 'pr';
        state?: 'open' | 'closed' | 'all';
        title?: string;
        createdFrom?: string;
      }) =>
        issues
          .filter(
            (issue) =>
              issue.title === query.title &&
              issue.url.includes(`/${query.owner}/${query.repositoryName}/`) &&
              issue.createdAt.getTime() >= Date.parse(query.createdFrom ?? ''),
          )
          .map((issue) => ({
            url: issue.url,
            title: issue.title,
            number: String(issue.number),
          })),
      getIssueByUrl: async (
        url: string,
        _options?: { bypassCache?: boolean },
      ) => issues.find((issue) => issue.url === url) ?? null,
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createNewIssue'],
      tokenKey: 'https://github.com/example/repository/issues',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    let dispatchAttempts = 0;
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(
          join(directory, 'issue-number.json'),
        ),
        now: () => now,
        log: () => undefined,
        dispatch: async (_path, requestBody) => {
          dispatchAttempts += 1;
          if (dispatchAttempts === 1) {
            throw new GitHubRateLimitError('exhausted', resetAt);
          }
          const result = await wrapped.createNewIssue(
            String(requestBody.owner),
            String(requestBody.repository),
            String(requestBody.title),
            String(requestBody.text),
          );
          receivedNumbers.push(result);
          return { statusCode: 200, body: result };
        },
      });
    await createQueue().run('/api/issue', {
      actionId: 'issue-number',
      acceptsInProgress: true,
      owner: 'example',
      repository: 'repository',
      title: 'A task',
      text: 'Issue body',
    });
    now = new Date(resetAt);

    await createQueue().resend();
    await createQueue().resend();

    expect(receivedNumbers).toEqual([42]);
    expect(issues).toEqual([
      {
        number: 42,
        title: 'A task',
        body: 'Issue body',
        url: 'https://github.com/example/repository/issues/42',
        createdAt: now,
      },
    ]);
  });

  it('does not duplicate a review comment that stores then throws during replay', async () => {
    const reviewComments: Array<{
      prUrl: string;
      path: string;
      line: number;
      side: 'LEFT' | 'RIGHT';
      body: string;
      createdAt: Date;
    }> = [];
    let attempts = 0;
    const target = {
      createPullRequestReviewComment: async (
        prUrl: string,
        path: string,
        line: number,
        side: 'LEFT' | 'RIGHT',
        body: string,
      ) => {
        attempts += 1;
        reviewComments.push({ prUrl, path, line, side, body, createdAt: now });
        if (attempts === 1) throw new Error('HTTP 503 after acceptance');
        return;
      },
      listPullRequestReviewComments: async (prUrl: string) =>
        reviewComments
          .filter((comment) => comment.prUrl === prUrl)
          .map(({ path, line, side, body, createdAt }) => ({
            path,
            line,
            side,
            body,
            createdAt,
          })),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createPullRequestReviewComment'],
      tokenKey: 'https://github.com/example/repository/pull/1',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    let dispatchAttempts = 0;
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(
          join(directory, 'review-comment.json'),
        ),
        now: () => now,
        log: () => undefined,
        dispatch: async (_path, requestBody) => {
          dispatchAttempts += 1;
          if (dispatchAttempts === 1) {
            throw new GitHubRateLimitError('exhausted', resetAt);
          }
          const side = requestBody.side;
          if (side !== 'LEFT' && side !== 'RIGHT') {
            throw new Error('Invalid review comment side');
          }
          return {
            statusCode: 200,
            body: await wrapped.createPullRequestReviewComment(
              String(requestBody.url),
              String(requestBody.path),
              Number(requestBody.line),
              side,
              String(requestBody.text),
            ),
          };
        },
      });
    await createQueue().run('/api/review-comment', {
      actionId: 'review-comment',
      acceptsInProgress: true,
      url: 'https://github.com/example/repository/pull/1',
      path: 'src/example.ts',
      line: 12,
      side: 'RIGHT',
      text: 'Review reply',
    });
    now = new Date(resetAt);

    await createQueue().resend();
    await createQueue().resend();

    expect(reviewComments).toEqual([
      {
        prUrl: 'https://github.com/example/repository/pull/1',
        path: 'src/example.ts',
        line: 12,
        side: 'RIGHT',
        body: 'Review reply',
        createdAt: new Date(resetAt),
      },
    ]);
  });

  it('does not duplicate a createCommentByUrl that lands and throws during replay', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/2';
    const comments: Array<{ body: string; createdAt: Date }> = [];
    let attempts = 0;
    let dispatchAttempts = 0;
    const target = {
      createCommentByUrl: async (_url: string, body: string) => {
        attempts += 1;
        comments.push({ body, createdAt: now });
        if (attempts === 1) throw new Error('HTTP 503 after acceptance');
        return { body, createdAt: now };
      },
      getIssueOrPullRequestComments: async () => comments,
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createCommentByUrl'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(
          join(directory, 'replay-throws.json'),
        ),
        now: () => now,
        log: () => undefined,
        dispatch: async (_path, requestBody) => {
          dispatchAttempts += 1;
          if (dispatchAttempts === 1) {
            throw new GitHubRateLimitError('exhausted', resetAt);
          }
          return {
            statusCode: 200,
            body: await wrapped.createCommentByUrl(
              String(requestBody.issueUrl),
              String(requestBody.text),
            ),
          };
        },
      });
    await createQueue().run('/api/comment', {
      actionId: 'replay-throws',
      acceptsInProgress: true,
      issueUrl,
      text: 'replayed reply',
    });
    now = new Date(resetAt);

    await createQueue().resend();
    await createQueue().resend();

    expect(comments.map((comment) => comment.body)).toEqual(['replayed reply']);
    expect(
      createFileRateLimitWriteQueue(
        join(directory, 'replay-throws.json'),
      ).list(),
    ).toEqual([]);
  });

  it('does not repeat a void createComment after a later rate-limited write and JSON replay', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/3';
    const comments: Array<{ body: string; createdAt: Date }> = [];
    let firstDispatch = true;
    const target = {
      createComment: async (_url: string, body: string): Promise<void> => {
        comments.push({ body, createdAt: now });
      },
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createComment'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(
          join(directory, 'void-comment.json'),
        ),
        now: () => now,
        log: () => undefined,
        dispatch: async (_path, requestBody) => {
          await wrapped.createComment(
            String(requestBody.issueUrl),
            String(requestBody.text),
          );
          if (firstDispatch) {
            firstDispatch = false;
            throw new GitHubRateLimitError('later write limited', resetAt);
          }
          return { statusCode: 200, body: { ok: true } };
        },
      });
    await createQueue().run('/api/comment', {
      actionId: 'void-comment',
      acceptsInProgress: true,
      issueUrl,
      text: 'void reply',
    });
    now = new Date(resetAt);

    await createQueue().resend();

    expect(comments.map((comment) => comment.body)).toEqual(['void reply']);
    expect(
      createFileRateLimitWriteQueue(
        join(directory, 'void-comment.json'),
      ).list(),
    ).toEqual([]);
  });

  it('posts an identical second reply when its own create did not land', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/4';
    const comments: Array<{ url: string; body: string; createdAt: Date }> = [];
    let attempts = 0;
    const target = {
      createCommentByUrl: async (_url: string, body: string) => {
        attempts += 1;
        if (attempts === 2) throw new Error('request failed before storage');
        comments.push({ url: _url, body, createdAt: now });
        return { body, createdAt: now };
      },
      getIssueOrPullRequestComments: async (url: string) =>
        comments.filter((comment) => comment.url === url),
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['createCommentByUrl'],
      tokenKey: issueUrl,
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const queuePath = join(directory, 'identical-replies.json');
    let dispatchAttempts = 0;
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(queuePath),
        now: () => now,
        log: () => undefined,
        dispatch: async (_path, requestBody) => {
          dispatchAttempts += 1;
          if (dispatchAttempts === 2) {
            throw new GitHubRateLimitError('exhausted', resetAt);
          }
          return {
            statusCode: 200,
            body: await wrapped.createCommentByUrl(
              String(requestBody.issueUrl),
              String(requestBody.text),
            ),
          };
        },
      });
    const queue = createQueue();
    await queue.run('/api/comment', {
      actionId: 'first-identical-reply',
      acceptsInProgress: true,
      issueUrl,
      text: 'same reply',
    });
    now = new Date(now.getTime() + 2_000);
    await queue.run('/api/comment', {
      actionId: 'second-identical-reply',
      acceptsInProgress: true,
      issueUrl,
      text: 'same reply',
    });

    now = new Date(resetAt);
    await createQueue().resend();
    await createQueue().resend();

    expect(comments.map((comment) => comment.body)).toEqual([
      'same reply',
      'same reply',
    ]);
    expect(createFileRateLimitWriteQueue(queuePath).list()).toEqual([]);
  });

  it('returns promptly and persists several pressed operations while every later write is sent once', async () => {
    const target = {
      postComment: async (body: unknown) => {
        if (typeof body !== 'string') throw new Error('Invalid comment');
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(`comment:${body}`);
        return { ok: true, body };
      },
      postStatus: async (status: unknown) => {
        if (typeof status !== 'string') throw new Error('Invalid status');
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        writes.push(`status:${status}`);
        return { ok: true, status };
      },
      readIssue: async () => {
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        return { title: 'read' };
      },
    };
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['postComment', 'postStatus'],
      tokenKey: 'https://github.com/example/repository/issues/1',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });
    const dispatch = async (
      requestPath: string,
      body: Record<string, unknown>,
    ): Promise<ConsoleOperationResponse> => {
      if (requestPath === '/api/comment') {
        return {
          statusCode: 200,
          body: await wrapped.postComment(String(body.text)),
        };
      }
      if (requestPath === '/api/status-comment') {
        return {
          statusCode: 200,
          body: await wrapped
            .postStatus(String(body.status))
            .then(() => wrapped.postComment(String(body.text))),
        };
      }
      return { statusCode: 200, body: await target.readIssue() };
    };
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });

    const responses = await Promise.all([
      queue.run('/api/comment', { text: 'one' }),
      queue.run('/api/status-comment', { status: 'Done', text: 'two' }),
      queue.run('/api/read', {}),
    ]);

    for (const response of responses) {
      expect(response.statusCode).toBe(200);
      expect(response.body).toMatchObject({ ok: true, queued: true });
    }
    expect(
      JSON.parse(readFileSync(join(directory, 'writes.json'), 'utf8')),
    ).toHaveLength(3);
    expect(
      JSON.parse(readFileSync(join(directory, 'pressed.json'), 'utf8')),
    ).toHaveLength(1);

    const restartedQueue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });
    limited = false;
    now = new Date(resetAt);
    await restartedQueue.resend();
    await restartedQueue.resend();
    const resolveTarget = () => target;
    await resendQueuedRateLimitWrites({
      queue: writeQueue,
      resolveTarget,
      now: () => now,
      log: () => undefined,
    });
    await resendQueuedRateLimitWrites({
      queue: writeQueue,
      resolveTarget,
      now: () => now,
      log: () => undefined,
    });

    expect(writes.sort()).toEqual(
      ['comment:two', 'comment:one', 'status:Done'].sort(),
    );
    expect(writes).toHaveLength(3);
    expect(writeQueue.list()).toEqual([]);
    expect(pressedQueue.list()).toEqual([]);
  });

  it('replays a rate-limited read without repeating a completed write, including after restart', async () => {
    let pressed = 0;
    let written = 0;
    let writtenTwice = 0;
    let lost = 0;
    let successfulReads = 0;
    let limitedRead = true;
    const target = {
      write: async (value: string) => {
        written += 1;
        if (written > 1) writtenTwice += 1;
        return value;
      },
      read: async () => {
        if (limitedRead) throw new GitHubRateLimitError('exhausted', resetAt);
        successfulReads += 1;
        return 'read';
      },
    };
    const queuePath = join(directory, 'pressed.json');
    const createQueue = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(queuePath),
        now: () => now,
        log: (line: string) => {
          if (line.includes('lost')) lost += 1;
        },
        dispatch: async (
          _requestPath: string,
          body: Record<string, unknown>,
        ): Promise<ConsoleOperationResponse> => ({
          statusCode: 200,
          body: {
            written: await wrapped.write(String(body.value)),
            read: await target.read(),
          },
        }),
      });
    const wrapped = wrapWithRateLimitWriteQueue({
      target,
      methodNames: ['write'],
      tokenKey: 'https://github.com/example/repository/issues/1',
      queue: writeQueue,
      now: () => now,
      log: () => undefined,
    });

    const queue = createQueue();
    pressed += 1;
    await expect(
      queue.run('/api/read-after-write', { value: 'once' }),
    ).resolves.toEqual({ statusCode: 200, body: { ok: true, queued: true } });
    expect(written).toBe(1);
    expect(successfulReads).toBe(0);
    expect(createFileRateLimitWriteQueue(queuePath).list()).toHaveLength(1);

    await queue.resend();
    expect(createFileRateLimitWriteQueue(queuePath).list()).toHaveLength(1);

    limitedRead = false;
    now = new Date(resetAt);
    const restartedQueue = createQueue();
    await restartedQueue.resend();

    expect(pressed).toBe(1);
    expect(written).toBe(1);
    expect(writtenTwice).toBe(0);
    expect(successfulReads).toBe(1);
    expect(lost).toBe(0);
    expect(createFileRateLimitWriteQueue(queuePath).list()).toEqual([]);
  });

  it('returns a thrown non-rate-limit failure on the first accepted press without queueing it', async () => {
    const queuePath = join(directory, 'pressed-operation-queue.json');
    const pressedQueue = createFileRateLimitWriteQueue(queuePath);
    const dispatch = jest
      .fn<
        Promise<ConsoleOperationResponse>,
        [string, Record<string, unknown>]
      >()
      .mockRejectedValue(new Error('temporary failure'));
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });
    const body = {
      actionId: 'accepted-operation',
      acceptsInProgress: true,
      issueUrl: 'https://github.com/example/repository/issues/1',
    };

    await expect(queue.run('/api/comment', body)).rejects.toThrow(
      'temporary failure',
    );
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(pressedQueue.list()).toEqual([]);
  });

  it('returns a first-press server error without queueing an accepted operation', async () => {
    const queuePath = join(directory, 'pressed-operation-queue.json');
    const pressedQueue = createFileRateLimitWriteQueue(queuePath);
    const dispatch = jest
      .fn<
        Promise<ConsoleOperationResponse>,
        [string, Record<string, unknown>]
      >()
      .mockResolvedValue({ statusCode: 503, body: { ok: false } });
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch,
    });

    await expect(
      queue.run('/api/comment', {
        actionId: 'server-error-operation',
        acceptsInProgress: true,
      }),
    ).resolves.toEqual({ statusCode: 503, body: { ok: false } });
    expect(pressedQueue.list()).toEqual([]);
  });

  it('returns a background task rejection on the first accepted press without queueing it', async () => {
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'background-rejection.json'),
    );
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch: async () => ({
        statusCode: 200,
        body: { acceptsInProgress: true, actionId: 'background-rejection' },
        backgroundTask: Promise.reject(new Error('background failure')),
      }),
    });
    const response = await queue.run('/api/comment', {
      actionId: 'background-rejection',
      acceptsInProgress: true,
    });
    await expect(response.backgroundTask).rejects.toThrow('background failure');
    expect(pressedQueue.list()).toEqual([]);
  });

  it('lists an aged pending write as unwritten and not failed', () => {
    const acceptedAt = new Date(now.getTime() - 60_000).toISOString();
    writeQueue.append({
      id: 'pending-write',
      tokenKey: 'https://github.com/example/repository/issues/1',
      method: 'postComment',
      args: [{ url: 'https://github.com/example/repository/issues/1' }],
      enqueuedAt: acceptedAt,
      acceptedAt,
      rateLimitResetAt: null,
      resendAttempts: 0,
    });

    expect(
      listConsoleUnwrittenOperations({
        pressed: createFileRateLimitWriteQueue(
          join(directory, 'pressed-operation-queue.json'),
        ),
        writes: writeQueue,
        running: [],
        nowMs: now.getTime(),
      }),
    ).toEqual([
      {
        id: 'pending-write',
        issueUrl: 'https://github.com/example/repository/issues/1',
        acceptedAt,
        failed: false,
      },
    ]);
  });
  it('continues retrying a failed write after five attempts and removes it after success', async () => {
    const acceptedAt = new Date(now.getTime() - 60_000).toISOString();
    const writeId = 'permanently-failed-write';
    const issueUrl = 'https://github.com/example/repository/issues/1';
    let attempts = 0;
    const target = {
      postComment: async (): Promise<unknown> => {
        attempts += 1;
        if (attempts <= RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1) {
          throw new Error('temporary failure');
        }
        return undefined;
      },
    };
    writeQueue.append({
      id: writeId,
      tokenKey: issueUrl,
      method: 'postComment',
      args: [{ url: issueUrl }],
      enqueuedAt: acceptedAt,
      acceptedAt,
      rateLimitResetAt: null,
      resendAttempts: 0,
    });

    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    ) {
      await resendConsoleQueuedWrites({
        queue: writeQueue,
        resolveTarget: () => target,
        now: () => now,
        log: () => undefined,
      });
    }

    expect(attempts).toBe(RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS);
    expect(
      listConsoleUnwrittenOperations({
        pressed: createFileRateLimitWriteQueue(
          join(directory, 'pressed-operation-queue.json'),
        ),
        writes: writeQueue,
        running: [],
        nowMs: now.getTime(),
      }),
    ).toEqual([
      {
        id: writeId,
        issueUrl,
        acceptedAt,
        failed: true,
      },
    ]);

    await resendConsoleQueuedWrites({
      queue: writeQueue,
      resolveTarget: () => target,
      now: () => now,
      log: () => undefined,
    });
    expect(attempts).toBe(RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1);
    expect(writeQueue.list()[0].resendAttempts).toBe(
      RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1,
    );

    const reloadedQueue = createFileRateLimitWriteQueue(
      join(directory, 'writes.json'),
    );
    await resendConsoleQueuedWrites({
      queue: reloadedQueue,
      resolveTarget: () => target,
      now: () => now,
      log: () => undefined,
    });

    expect(attempts).toBe(RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 2);
    expect(reloadedQueue.list()).toEqual([]);
    expect(
      createFileRateLimitWriteQueue(join(directory, 'writes.json')).list(),
    ).toEqual([]);
  });
  it('retries a failed reply beyond five attempts and removes it after a reloaded queue succeeds', async () => {
    const queuePath = join(directory, 'pressed-operation-queue.json');
    const pressedQueue = createFileRateLimitWriteQueue(queuePath);
    const route = '/api/comment';
    const issueUrl = 'https://github.com/example/repository/issues/1';
    const reply = { issueUrl, text: 'Reply to deleted issue' };
    const replayResetAt = '2026-12-29T00:02:00.000Z';
    const log = jest.fn<void, [string]>();
    let originalReplyAttempts = 0;
    const dispatch = jest.fn(
      async (
        _requestPath: string,
        body: Record<string, unknown>,
      ): Promise<ConsoleOperationResponse> => {
        if (limited) throw new GitHubRateLimitError('exhausted', resetAt);
        if (now.getTime() < Date.parse(replayResetAt)) {
          throw new GitHubRateLimitError('exhausted', replayResetAt);
        }
        if (body.issueUrl === issueUrl) {
          originalReplyAttempts += 1;
          return originalReplyAttempts <=
            RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1
            ? { statusCode: 404, body: { ok: false } }
            : { statusCode: 200, body: { ok: true } };
        }
        return { statusCode: 200, body: { ok: true } };
      },
    );
    const createQueue = (queue: RateLimitWriteQueue) =>
      createConsolePressedOperationQueue({
        queue,
        now: () => now,
        log,
        dispatch,
      });
    const queue = createQueue(pressedQueue);
    await queue.run(route, reply);
    const [entry] = pressedQueue.list();
    log.mockClear();
    dispatch.mockClear();
    limited = false;
    now = new Date(resetAt);
    await queue.resend();
    await queue.resend();
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(pressedQueue.list()[0].resendAttempts).toBe(0);

    now = new Date(replayResetAt);
    dispatch.mockClear();
    log.mockClear();
    for (
      let attempt = 0;
      attempt < RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS;
      attempt += 1
    ) {
      await queue.resend();
    }

    const failureLines = () =>
      log.mock.calls.filter(
        ([line]) => /fail/i.test(line) && line.includes(entry.id),
      );
    const failuresAtLimit = failureLines();
    expect(failuresAtLimit).toHaveLength(1);
    expect(originalReplyAttempts).toBe(RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS);
    expect(
      listConsoleUnwrittenOperations({
        pressed: pressedQueue,
        writes: writeQueue,
        running: [],
        nowMs: now.getTime(),
      }).find((item) => item.id === entry.id)?.failed,
    ).toBe(true);
    await queue.resend();
    expect(originalReplyAttempts).toBe(
      RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 1,
    );
    limited = true;
    const laterReply = {
      issueUrl: 'https://github.com/example/repository/issues/2',
      text: 'Reply to open issue',
    };
    await queue.run(route, laterReply);
    limited = false;
    dispatch.mockClear();
    const reopened = createFileRateLimitWriteQueue(queuePath);
    const listUnwritten = () =>
      listConsoleUnwrittenOperations({
        pressed: reopened,
        writes: writeQueue,
        running: [],
        nowMs: now.getTime(),
      });
    now = new Date(now.getTime() + 60_000);
    const waitingEntry = reopened.list().find((item) => item.id !== entry.id);
    const beforeResend = listUnwritten();
    await createQueue(reopened).resend();

    expect(originalReplyAttempts).toBe(
      RATE_LIMIT_WRITE_MAX_RESEND_ATTEMPTS + 2,
    );
    expect(
      dispatch.mock.calls.filter(([, body]) => body.issueUrl === issueUrl),
    ).toHaveLength(1);
    expect(
      dispatch.mock.calls.filter(
        ([, body]) => body.issueUrl === laterReply.issueUrl,
      ),
    ).toHaveLength(1);
    expect(failuresAtLimit).toEqual([[expect.stringContaining(route)]]);
    expect(failureLines()).toHaveLength(2);
    expect(JSON.parse(readFileSync(queuePath, 'utf8'))).toEqual([]);
    expect(beforeResend).toHaveLength(2);
    expect(beforeResend).toEqual(
      expect.arrayContaining([
        {
          id: entry.id,
          issueUrl,
          acceptedAt: entry.enqueuedAt,
          failed: true,
        },
        {
          id: waitingEntry?.id,
          issueUrl: laterReply.issueUrl,
          acceptedAt: waitingEntry?.enqueuedAt,
          failed: false,
        },
      ]),
    );
    expect(reopened.list()).toEqual([]);
  });

  describe('owner press time on the stored write', () => {
    const issueUrl = 'https://github.com/example/repository/issues/1';

    const storeRateLimitedComment = async (
      body: Record<string, unknown>,
    ): Promise<void> => {
      const target = {
        createComment: async (_issueUrl: string, _body: string) => {
          throw new GitHubRateLimitError('exhausted', resetAt);
        },
        getIssueOrPullRequestComments: async () => [],
      };
      const wrapped = wrapWithRateLimitWriteQueue({
        target,
        methodNames: ['createComment'],
        tokenKey: issueUrl,
        queue: writeQueue,
        now: () => now,
        log: () => undefined,
      });
      const queue = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        now: () => now,
        log: () => undefined,
        dispatch: async (_requestPath, requestBody) => ({
          statusCode: 200,
          body: await wrapped.createComment(
            String(requestBody.issueUrl),
            String(requestBody.text),
          ),
        }),
      });
      await queue.run('/api/comment', {
        actionId: 'press-time-operation',
        acceptsInProgress: true,
        issueUrl,
        text: 'press time comment',
        ...body,
      });
    };

    it('keeps the valid press time from the request on the stored write item', async () => {
      const pressedAt = '2026-12-28T23:59:30.250Z';

      await storeRateLimitedComment({ pressedAt });

      expect(writeQueue.list()).toHaveLength(1);
      expect(writeQueue.list()[0]).toMatchObject({
        pressedAt,
        enqueuedAt: now.toISOString(),
      });
    });

    it('stores the server receipt time when the press time is later than the server clock', async () => {
      await storeRateLimitedComment({ pressedAt: '2026-12-29T00:05:00.000Z' });

      expect(writeQueue.list()).toHaveLength(1);
      expect(writeQueue.list()[0]?.pressedAt).toBe(now.toISOString());
    });
  });

  it('reads and sends a stored operation without a press time in its original order and expiry', async () => {
    const issueUrl = 'https://github.com/example/repository/issues/1';
    const pressedQueue = createFileRateLimitWriteQueue(
      join(directory, 'legacy-pressed.json'),
    );
    const legacyItem = (actionId: string, acceptedAt: string) => ({
      id: `legacy-${actionId}`,
      tokenKey: '/api/comment',
      method: 'dispatch',
      args: [
        {
          requestPath: '/api/comment',
          body: { actionId, acceptsInProgress: true, issueUrl, text: actionId },
          acceptedAt,
          completedWrites: [],
          attemptedWrites: [],
        },
      ],
      enqueuedAt: acceptedAt,
      rateLimitResetAt: null,
      resendAttempts: 0,
    });
    pressedQueue.append(legacyItem('legacy-first', '2026-12-28T23:58:30.000Z'));
    pressedQueue.append(
      legacyItem('legacy-second', '2026-12-28T23:58:40.000Z'),
    );

    const unwritten = listConsoleUnwrittenOperations({
      pressed: pressedQueue,
      writes: writeQueue,
      running: [],
      nowMs: now.getTime(),
    });
    expect(
      unwritten.map((operation) => ({
        id: operation.id,
        acceptedAt: operation.acceptedAt,
        failed: operation.failed,
      })),
    ).toEqual([
      {
        id: 'legacy-legacy-first',
        acceptedAt: '2026-12-28T23:58:30.000Z',
        failed: false,
      },
      {
        id: 'legacy-legacy-second',
        acceptedAt: '2026-12-28T23:58:40.000Z',
        failed: false,
      },
    ]);

    const sent: string[] = [];
    const queue = createConsolePressedOperationQueue({
      queue: pressedQueue,
      now: () => now,
      log: () => undefined,
      dispatch: async (_requestPath, requestBody) => {
        sent.push(String(requestBody.actionId));
        return { statusCode: 200, body: { ok: true } };
      },
    });
    await queue.resend();

    expect(sent).toEqual(['legacy-first', 'legacy-second']);
    expect(pressedQueue.list()).toEqual([]);
  });
});
