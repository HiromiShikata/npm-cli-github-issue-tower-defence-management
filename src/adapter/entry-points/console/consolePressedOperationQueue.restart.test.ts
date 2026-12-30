import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createFileRateLimitWriteQueue,
  wrapWithRateLimitWriteQueue,
} from '../../repositories/issue/rateLimitWriteQueue';
import { recordConsoleWrite } from '../../repositories/issue/consoleOperationWriteJournal';
import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';
import {
  createConsolePressedOperationQueue,
  listConsoleUnwrittenOperations,
} from './consolePressedOperationQueue';

const issueUrl = 'https://github.com/owner/repo/issues/1';
const body = {
  actionId: 'operation',
  acceptsInProgress: true,
  issueUrl,
  text: 'hello',
};
const now = new Date('2026-01-01T00:00:00.000Z');

describe('accepted operation restart recovery', () => {
  let directory: string;
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), 'pressed-restart-'));
  });
  afterEach(() => {
    rmSync(directory, { recursive: true, force: true });
  });

  const deferred = () => {
    let release = () => {};
    const promise = new Promise<void>((resolve) => {
      release = resolve;
    });
    return { promise, release: () => release() };
  };

  it('persists one operation before returning an in-progress response', async () => {
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    const gate = deferred();
    const pressed = createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: () => {},
      dispatch: async () => ({
        statusCode: 200,
        body: { status: 'in_progress' },
        backgroundTask: gate.promise,
      }),
    });
    const response = await pressed.run('/api/comment', body);
    try {
      expect(response.body).toEqual({ status: 'in_progress' });
      expect(
        createFileRateLimitWriteQueue(join(directory, 'pressed.json')).list(),
      ).toHaveLength(1);
    } finally {
      gate.release();
      await response.backgroundTask;
    }
  });

  it('persists the first write attempt before invoking GitHub', async () => {
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    let snapshot: unknown;
    const pressed = createConsolePressedOperationQueue({
      queue,
      now: () => now,
      log: () => {},
      dispatch: async () => ({
        statusCode: 200,
        body: { status: 'in_progress' },
        backgroundTask: recordConsoleWrite(
          'createComment',
          [issueUrl, body.text],
          async () => {
            snapshot = createFileRateLimitWriteQueue(
              join(directory, 'pressed.json'),
            ).list();
          },
        ).then(() => {}),
      }),
    });
    const response = await pressed.run('/api/comment', body);
    await response.backgroundTask;
    expect(snapshot).toEqual([
      expect.objectContaining({
        args: [
          expect.objectContaining({
            attemptedWrites: [
              expect.objectContaining({
                method: 'createComment',
                attemptedAt: now.toISOString(),
              }),
            ],
          }),
        ],
      }),
    ]);
  });

  it('retains the same record after a first-send rate limit and resends it', async () => {
    const queue = createFileRateLimitWriteQueue(
      join(directory, 'pressed.json'),
    );
    let limit = true;
    const gate = deferred();
    const writes = new Map<string, number>();
    const dispatch = async () => ({
      statusCode: 200,
      body: { status: 'in_progress' },
      backgroundTask: gate.promise
        .then(() =>
          recordConsoleWrite(
            'createComment',
            [issueUrl, body.text],
            async () => {
              if (limit)
                throw new GitHubRateLimitError('limited', now.toISOString());
              writes.set(issueUrl, (writes.get(issueUrl) ?? 0) + 1);
            },
          ),
        )
        .then(() => {}),
    });
    const create = () =>
      createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(join(directory, 'pressed.json')),
        now: () => now,
        log: () => {},
        dispatch,
      });
    const response = await create().run('/api/comment', body);
    try {
      expect(queue.list()).toHaveLength(1);
      const id = queue.list()[0].id;
      gate.release();
      await response.backgroundTask;
      expect(queue.list()).toEqual([expect.objectContaining({ id })]);
      limit = false;
      await create().resend();
      expect(writes.get(issueUrl)).toBe(1);
      expect(queue.list()).toEqual([]);
    } finally {
      gate.release();
      await response.backgroundTask;
    }
  });

  it.each([
    ['not started', false, false, false, 1],
    ['interrupted and already present', true, true, false, 0],
    ['interrupted and absent', true, false, false, 1],
  ])(
    'recovers an operation %s without loss or duplicate writes',
    async (_case, attempted, landed, undecidable, expectedWrites) => {
      const queuePath = join(directory, 'pressed.json');
      const queue = createFileRateLimitWriteQueue(queuePath);
      const github = new Map<string, string>();
      if (landed) github.set(issueUrl, body.text);
      let writeCount = 0;
      const gate = deferred();
      const enteredWrite = deferred();
      const accepted = createConsolePressedOperationQueue({
        queue,
        now: () => now,
        log: () => {},
        dispatch: async () => ({
          statusCode: 200,
          body: { status: 'in_progress' },
          backgroundTask: (attempted ? Promise.resolve() : gate.promise)
            .then(() =>
              recordConsoleWrite(
                'createComment',
                [issueUrl, body.text],
                async () => {
                  enteredWrite.release();
                  await gate.promise;
                },
              ),
            )
            .then(() => {}),
        }),
      });
      const response = await accepted.run('/api/comment', body);
      if (attempted) await enteredWrite.promise;
      try {
        expect(response.body).toEqual({ status: 'in_progress' });
        expect(queue.list()).toHaveLength(1);
        if (attempted) {
          expect(queue.list()[0].args).toEqual([
            expect.objectContaining({
              attemptedWrites: [
                expect.objectContaining({ method: 'createComment' }),
              ],
            }),
          ]);
        }
        const restarted = createConsolePressedOperationQueue({
          queue: createFileRateLimitWriteQueue(queuePath),
          now: () => new Date(now.getTime() + 120000),
          log: () => {},
          dispatch: async () => ({
            statusCode: 200,
            body: await recordConsoleWrite(
              'createComment',
              [issueUrl, body.text],
              async () => {
                writeCount += 1;
                github.set(issueUrl, body.text);
                return body.text;
              },
              async () => {
                if (undecidable)
                  throw new Error('cannot determine GitHub state');
                return github.has(issueUrl)
                  ? { accepted: true, result: github.get(issueUrl) }
                  : null;
              },
            ),
          }),
        });
        await restarted.resend();
        if (undecidable) {
          expect(
            listConsoleUnwrittenOperations({
              pressed: queue,
              writes: createFileRateLimitWriteQueue(
                join(directory, 'writes.json'),
              ),
              running: [],
              nowMs: now.getTime() + 120000,
            }),
          ).toEqual([
            expect.objectContaining({ id: 'accepted', failed: true }),
          ]);
          expect(queue.list()).toHaveLength(1);
        } else {
          expect(queue.list()).toEqual([]);
          expect(github.get(issueUrl)).toBe(body.text);
        }
        expect(writeCount).toBe(expectedWrites);
      } finally {
        gate.release();
        await response.backgroundTask;
      }
    },
  );

  it.each([['interrupted and undecidable', true, false, true, 0]])(
    'recovers an operation %s without loss or duplicate writes',
    async (_case, attempted, landed, undecidable, expectedWrites) => {
      const queuePath = join(directory, 'pressed.json');
      const queue = createFileRateLimitWriteQueue(queuePath);
      const github = new Map<string, string>();
      if (landed) github.set(issueUrl, body.text);
      let writeCount = 0;
      const operation = {
        requestPath: '/api/comment',
        body,
        acceptedAt: now.toISOString(),
        completedWrites: [],
        attemptedWrites: attempted
          ? [
              {
                method: 'createComment',
                argsJson: JSON.stringify([issueUrl, body.text]),
                attemptedAt: now.toISOString(),
              },
            ]
          : [],
      };
      queue.append({
        id: 'accepted',
        method: 'dispatch',
        args: [operation],
        tokenKey: '/api/comment',
        enqueuedAt: now.toISOString(),
        rateLimitResetAt: null,
        resendAttempts: 0,
      });
      const restarted = createConsolePressedOperationQueue({
        queue: createFileRateLimitWriteQueue(queuePath),
        now: () => new Date(now.getTime() + 120000),
        log: () => {},
        dispatch: async () => ({
          statusCode: 200,
          body: await recordConsoleWrite(
            'createComment',
            [issueUrl, body.text],
            async () => {
              writeCount += 1;
              github.set(issueUrl, body.text);
              return body.text;
            },
            async () => {
              if (undecidable) throw new Error('cannot determine GitHub state');
              return github.has(issueUrl)
                ? { accepted: true, result: github.get(issueUrl) }
                : null;
            },
          ),
        }),
      });
      await restarted.resend();
      if (undecidable) {
        expect(
          listConsoleUnwrittenOperations({
            pressed: queue,
            writes: createFileRateLimitWriteQueue(
              join(directory, 'writes.json'),
            ),
            running: [],
            nowMs: now.getTime() + 120000,
          }),
        ).toEqual([expect.objectContaining({ id: 'accepted', failed: true })]);
        expect(queue.list()).toHaveLength(1);
      } else {
        expect(queue.list()).toEqual([]);
        expect(github.get(issueUrl)).toBe(body.text);
      }
      expect(writeCount).toBe(expectedWrites);
    },
  );
  it('recovers interrupted closeIssueByUrl writes from current GitHub state', async () => {
    const cases = [
      { state: 'closed', expectedWrites: 0 },
      { state: 'open', expectedWrites: 1 },
    ];
    const outcomes = [];
    for (const testCase of cases) {
      const queuePath = join(directory, `${testCase.state}.json`);
      const queue = createFileRateLimitWriteQueue(queuePath);
      const gate = deferred();
      const enteredWrite = deferred();
      const accepted = createConsolePressedOperationQueue({
        queue,
        now: () => now,
        log: () => {},
        dispatch: async () => ({
          statusCode: 200,
          body: { status: 'in_progress' },
          backgroundTask: recordConsoleWrite(
            'closeIssueByUrl',
            [issueUrl, 'completed'],
            async () => {
              enteredWrite.release();
              await gate.promise;
            },
          ).then(() => {}),
        }),
      });
      const response = await accepted.run('/api/close', body);
      await enteredWrite.promise;
      try {
        let state = testCase.state;
        let writeCount = 0;
        const github = {
          closeIssueByUrl: async (_url: string, _reason: string) => {
            writeCount += 1;
            state = 'closed';
          },
          getIssueOrPullRequestState: async (_url: string) => ({ state }),
        };
        const wrapped = wrapWithRateLimitWriteQueue({
          target: github,
          methodNames: ['closeIssueByUrl'],
          tokenKey: issueUrl,
          queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
          now: () => now,
          log: () => {},
        });
        const restarted = createConsolePressedOperationQueue({
          queue: createFileRateLimitWriteQueue(queuePath),
          now: () => new Date(now.getTime() + 120000),
          log: () => {},
          dispatch: async () => ({
            statusCode: 200,
            body: await wrapped.closeIssueByUrl(issueUrl, 'completed'),
          }),
        });
        await restarted.resend();
        outcomes.push({
          initialState: testCase.state,
          remaining: queue.list().length,
          state,
          writeCount,
        });
      } finally {
        gate.release();
        await response.backgroundTask;
      }
    }
    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        initialState: testCase.state,
        remaining: 0,
        state: 'closed',
        writeCount: testCase.expectedWrites,
      })),
    );
  });

  it('recovers interrupted reopenIssueByUrl writes from current GitHub state', async () => {
    const cases = [
      { initialState: 'open', expectedWrites: 0 },
      { initialState: 'closed', expectedWrites: 1 },
    ];
    const outcomes = [];
    for (const testCase of cases) {
      const queue = createFileRateLimitWriteQueue(
        join(directory, `reopen-${testCase.initialState}.json`),
      );
      const args = [issueUrl];
      queue.append({
        id: 'accepted',
        method: 'dispatch',
        args: [
          {
            requestPath: '/api/reopen',
            body,
            acceptedAt: now.toISOString(),
            completedWrites: [],
            attemptedWrites: [
              {
                method: 'reopenIssueByUrl',
                argsJson: JSON.stringify(args),
                attemptedAt: now.toISOString(),
              },
            ],
          },
        ],
        tokenKey: '/api/reopen',
        enqueuedAt: now.toISOString(),
        rateLimitResetAt: null,
        resendAttempts: 0,
      });
      let state = testCase.initialState;
      let writeCount = 0;
      const github = {
        reopenIssueByUrl: async (_url: string) => {
          writeCount += 1;
          state = 'open';
        },
        getIssueOrPullRequestState: async (_url: string) => ({ state }),
      };
      const wrapped = wrapWithRateLimitWriteQueue({
        target: github,
        methodNames: ['reopenIssueByUrl'],
        tokenKey: issueUrl,
        queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
        now: () => now,
        log: () => {},
      });
      const restarted = createConsolePressedOperationQueue({
        queue,
        now: () => new Date(now.getTime() + 120000),
        log: () => {},
        dispatch: async () => ({
          statusCode: 200,
          body: await wrapped.reopenIssueByUrl(issueUrl),
        }),
      });
      await restarted.resend();
      outcomes.push({
        initialState: testCase.initialState,
        remaining: queue.list().length,
        state,
        writeCount,
      });
    }
    expect(outcomes).toEqual(
      cases.map((testCase) => ({
        initialState: testCase.initialState,
        remaining: 0,
        state: 'open',
        writeCount: testCase.expectedWrites,
      })),
    );
  });

  it.each([
    {
      method: 'closeIssueByUrl',
      args: [issueUrl, 'completed'],
      applied: 'closed',
      absent: 'open',
    },
    {
      method: 'reopenIssueByUrl',
      args: [issueUrl],
      applied: 'open',
      absent: 'closed',
    },
  ])(
    'reconciles interrupted $method writes including read failures',
    async (methodCase) => {
      const outcomes = [];
      const scenarios: string[] = ['applied', 'absent', 'read error'];
      for (const scenario of scenarios) {
        const queue = createFileRateLimitWriteQueue(
          join(directory, `${methodCase.method}-${scenario}.json`),
        );
        queue.append({
          id: 'accepted',
          method: 'dispatch',
          args: [
            {
              requestPath: '/api/state',
              body,
              acceptedAt: now.toISOString(),
              completedWrites: [],
              attemptedWrites: [
                {
                  method: methodCase.method,
                  argsJson: JSON.stringify(methodCase.args),
                  attemptedAt: now.toISOString(),
                },
              ],
            },
          ],
          tokenKey: '/api/state',
          enqueuedAt: now.toISOString(),
          rateLimitResetAt: null,
          resendAttempts: 0,
        });
        const write = jest.fn(async (..._args: string[]) => {});
        const read = jest.fn(async (_url: string) => {
          if (scenario === 'read error') throw new Error('state unavailable');
          return {
            state:
              scenario === 'applied' ? methodCase.applied : methodCase.absent,
          };
        });
        const github: Record<string, (...args: string[]) => Promise<unknown>> =
          {
            [methodCase.method]: write,
            getIssueOrPullRequestState: read,
          };
        const wrapped = wrapWithRateLimitWriteQueue({
          target: github,
          methodNames: [methodCase.method],
          tokenKey: issueUrl,
          queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
          now: () => now,
          log: () => {},
        });
        const restart = () =>
          createConsolePressedOperationQueue({
            queue,
            now: () => new Date(now.getTime() + 120000),
            log: () => {},
            dispatch: async () => ({
              statusCode: 200,
              body: await wrapped[methodCase.method](...methodCase.args),
            }),
          });
        await restart().resend();
        if (scenario === 'read error') await restart().resend();
        const queuedArgument: unknown = queue.list()[0]?.args[0];
        outcomes.push({
          scenario,
          writes: write.mock.calls.length,
          reads: read.mock.calls.length,
          failed:
            queue.list().length === 0
              ? false
              : typeof queuedArgument === 'object' &&
                queuedArgument !== null &&
                'failed' in queuedArgument &&
                queuedArgument.failed === true,
          remaining: queue.list().length,
        });
      }
      expect(outcomes).toEqual([
        {
          scenario: 'applied',
          writes: 0,
          reads: 1,
          failed: false,
          remaining: 0,
        },
        {
          scenario: 'absent',
          writes: 1,
          reads: 1,
          failed: false,
          remaining: 0,
        },
        {
          scenario: 'read error',
          writes: 0,
          reads: 1,
          failed: true,
          remaining: 1,
        },
      ]);
    },
  );

  const issue = {
    org: 'owner',
    repo: 'repo',
    number: 1,
    url: issueUrl,
    title: 'new title',
    body: 'new body',
    labels: ['keep'],
    assignees: ['alice'],
    state: 'OPEN',
  };
  const oldIssue = {
    ...issue,
    title: 'old title',
    body: 'old body',
    labels: ['remove'],
    assignees: ['bob'],
  };
  const comment = { id: 7, author: 'alice', body: 'new body', createdAt: now };
  const oldComment = { ...comment, body: 'old body' };

  it.each([
    {
      method: 'updateIssue',
      args: [issue],
      readMethod: 'getIssueByUrl',
      applied: issue,
      absent: oldIssue,
    },
    {
      method: 'updateIssueTitle',
      args: [issue, issue.title],
      readMethod: 'getIssueByUrl',
      applied: issue,
      absent: oldIssue,
    },
    {
      method: 'updateIssueBody',
      args: [issue, issue.body],
      readMethod: 'getIssueBodyByUrl',
      applied: issue.body,
      absent: oldIssue.body,
    },
    {
      method: 'updateLabels',
      args: [issue, issue.labels],
      readMethod: 'getIssueByUrl',
      applied: issue,
      absent: oldIssue,
    },
    {
      method: 'removeLabel',
      args: [oldIssue, 'remove'],
      readMethod: 'getIssueByUrl',
      applied: { ...oldIssue, labels: [] },
      absent: oldIssue,
    },
    {
      method: 'updateAssigneeList',
      args: [issue, issue.assignees],
      readMethod: 'getIssueByUrl',
      applied: issue,
      absent: oldIssue,
    },
    {
      method: 'deleteAllCommentsByUrl',
      args: [issueUrl],
      readMethod: 'getIssueOrPullRequestComments',
      applied: [],
      absent: [oldComment],
    },
  ])(
    'reconciles interrupted $method writes against GitHub state',
    async (methodCase) => {
      const outcomes = [];
      const scenarios = methodCase.readMethod
        ? ['applied', 'absent', 'read error']
        : ['read error'];
      for (const scenario of scenarios) {
        const queue = createFileRateLimitWriteQueue(
          join(directory, `${methodCase.method}-${scenario}.json`),
        );
        queue.append({
          id: 'accepted',
          method: 'dispatch',
          args: [
            {
              requestPath: '/api/state',
              body,
              acceptedAt: now.toISOString(),
              completedWrites: [],
              attemptedWrites: [
                {
                  method: methodCase.method,
                  argsJson: JSON.stringify(methodCase.args),
                  attemptedAt: now.toISOString(),
                },
              ],
            },
          ],
          tokenKey: '/api/state',
          enqueuedAt: now.toISOString(),
          rateLimitResetAt: null,
          resendAttempts: 0,
        });
        const write = jest.fn(async (..._args: unknown[]) => {});
        const read = jest.fn(async (..._args: unknown[]) => {
          if (scenario === 'read error') throw new Error('state unavailable');
          return scenario === 'applied'
            ? methodCase.applied
            : methodCase.absent;
        });
        const github: Record<string, (...args: unknown[]) => Promise<unknown>> =
          { [methodCase.method]: write };
        if (methodCase.readMethod) github[methodCase.readMethod] = read;
        const wrapped = wrapWithRateLimitWriteQueue({
          target: github,
          methodNames: [methodCase.method],
          tokenKey: issueUrl,
          queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
          now: () => now,
          log: () => {},
        });
        const restart = () =>
          createConsolePressedOperationQueue({
            queue,
            now: () => new Date(now.getTime() + 120000),
            log: () => {},
            dispatch: async () => ({
              statusCode: 200,
              body: await wrapped[methodCase.method](...methodCase.args),
            }),
          });
        await restart().resend();
        if (scenario === 'read error') await restart().resend();
        const unwritten = listConsoleUnwrittenOperations({
          pressed: queue,
          writes: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
          running: [],
          nowMs: now.getTime() + 120000,
        });
        outcomes.push({
          scenario,
          writes: write.mock.calls.length,
          remaining: queue.list().length,
          failed: unwritten.some(
            (entry) => entry.id === 'accepted' && entry.failed === true,
          ),
        });
      }
      expect(outcomes).toEqual(
        scenarios.map((scenario) => ({
          scenario,
          writes: scenario === 'absent' ? 1 : 0,
          remaining: scenario === 'read error' ? 1 : 0,
          failed: scenario === 'read error',
        })),
      );
    },
  );

  it.each([
    {
      method: 'updateIssueBody',
      readMethod: 'getIssueBodyByUrl',
      value: issue.body,
      state: issue.body,
      scenario: 'applied',
      expectedWrites: 0,
    },
    {
      method: 'updateIssueBody',
      readMethod: 'getIssueBodyByUrl',
      value: issue.body,
      state: oldIssue.body,
      scenario: 'absent',
      expectedWrites: 1,
    },
    {
      method: 'updateAssigneeList',
      readMethod: 'getIssueByUrl',
      value: issue.assignees,
      state: issue,
      scenario: 'applied',
      expectedWrites: 0,
    },
    {
      method: 'updateAssigneeList',
      readMethod: 'getIssueByUrl',
      value: issue.assignees,
      state: oldIssue,
      scenario: 'absent',
      expectedWrites: 1,
    },
  ])(
    'reconciles interrupted $method with org-repo-number only when $scenario',
    async (testCase) => {
      const queue = createFileRateLimitWriteQueue(
        join(directory, 'pressed.json'),
      );
      const args = [{ org: 'owner', repo: 'repo', number: 1 }, testCase.value];
      queue.append({
        id: 'accepted',
        method: 'dispatch',
        args: [
          {
            requestPath: '/api/state',
            body,
            acceptedAt: now.toISOString(),
            completedWrites: [],
            attemptedWrites: [
              {
                method: testCase.method,
                argsJson: JSON.stringify(args),
                attemptedAt: now.toISOString(),
              },
            ],
          },
        ],
        tokenKey: '/api/state',
        enqueuedAt: now.toISOString(),
        rateLimitResetAt: null,
        resendAttempts: 0,
      });
      const write = jest.fn(async (..._args: unknown[]) => {});
      const read = jest.fn(async (..._args: unknown[]) => testCase.state);
      const github: Record<string, (...args: unknown[]) => Promise<unknown>> = {
        [testCase.method]: write,
        [testCase.readMethod]: read,
      };
      const wrapped = wrapWithRateLimitWriteQueue({
        target: github,
        methodNames: [testCase.method],
        tokenKey: issueUrl,
        queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
        now: () => now,
        log: () => {},
      });
      const restarted = createConsolePressedOperationQueue({
        queue,
        now: () => new Date(now.getTime() + 120000),
        log: () => {},
        dispatch: async () => ({
          statusCode: 200,
          body: await wrapped[testCase.method](...args),
        }),
      });
      await restarted.resend();
      expect(read.mock.calls[0]?.[0]).toBe(issueUrl);
      expect(write).toHaveBeenCalledTimes(testCase.expectedWrites);
      expect(queue.list()).toEqual([]);
    },
  );

  const project = {
    id: 'project-id',
    url: 'https://github.com/orgs/owner/projects/1',
    status: {
      fieldId: 'status-field',
      statuses: [{ id: 'status-new', name: 'Ready' }],
    },
    story: {
      fieldId: 'story-field',
      stories: [{ id: 'story-new', name: 'Story', color: 'RED' }],
    },
    nextActionDate: { fieldId: 'date-field' },
    nextActionHour: {
      fieldId: 'hour-field',
      options: [{ id: 'hour-new', name: '9' }],
    },
    dependedIssueUrlSeparatedByComma: { fieldId: 'dep-field' },
    agent: {
      fieldId: 'agent-field',
      options: [{ id: 'agent-new', name: 'developer' }],
    },
  };
  const projectIssue = {
    ...issue,
    itemId: 'item-id',
    status: 'Ready',
    story: 'Story',
    storyOptionId: 'story-new',
    nextActionDate: new Date('2026-01-02T00:00:00.000Z'),
    nextActionHour: 9,
    dependedIssueUrls: ['https://github.com/owner/repo/issues/2'],
    agent: 'developer',
    agentOptionId: 'agent-new',
  };
  const oldProjectIssue = {
    ...projectIssue,
    status: 'Todo',
    story: 'Old',
    storyOptionId: 'story-old',
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    agent: null,
    agentOptionId: null,
  };
  const dependencyUrl = 'https://github.com/owner/repo/issues/2';
  it.each([
    {
      method: 'updateProjectTextField',
      args: [project, 'dep-field', projectIssue, dependencyUrl],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'addIssueToProject',
      args: [project, issueUrl],
      readMethod: 'get',
      applied: projectIssue,
      absent: null,
    },
    {
      method: 'removeIssueFromProject',
      args: [project, issueUrl],
      readMethod: 'get',
      applied: null,
      absent: projectIssue,
    },
    {
      method: 'clearProjectField',
      args: [project, 'dep-field', projectIssue],
      readMethod: 'get',
      applied: oldProjectIssue,
      absent: projectIssue,
    },
    {
      method: 'replaceDependedIssueUrlField',
      args: [project, projectIssue, dependencyUrl],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'setDependedIssueUrl',
      args: [issueUrl, project, dependencyUrl],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'setIssueAgentField',
      args: [issueUrl, project, 'agent-new'],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'updateNextActionDate',
      args: [
        issueUrl,
        project,
        new Date('2026-01-02T00:00:00.000Z'),
        'item-id',
      ],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'updateNextActionHour',
      args: [project, projectIssue, 9],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'updateStatus',
      args: [project, projectIssue, 'status-new'],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'updateStory',
      args: [project, projectIssue, 'story-new'],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'updateStoryByProjectItemId',
      args: [project, 'item-id', 'story-new'],
      readMethod: 'get',
      applied: projectIssue,
      absent: oldProjectIssue,
    },
    {
      method: 'updateStoryOptionColor',
      args: [project, 'story-new', 'RED'],
      readMethod: 'getAllIssues',
      applied: { issues: [], project, cacheUsed: false },
      absent: {
        issues: [],
        project: {
          ...project,
          story: {
            ...project.story,
            stories: [{ id: 'story-new', name: 'Story', color: 'BLUE' }],
          },
        },
        cacheUsed: false,
      },
    },
  ])('reconciles interrupted project write $method', async (methodCase) => {
    const scenarios = methodCase.readMethod
      ? ['applied', 'absent', 'read error']
      : ['read error'];
    const outcomes = [];
    for (const scenario of scenarios) {
      const queue = createFileRateLimitWriteQueue(
        join(directory, `${methodCase.method}-${scenario}.json`),
      );
      queue.append({
        id: 'accepted',
        method: 'dispatch',
        args: [
          {
            requestPath: '/api/state',
            body,
            acceptedAt: now.toISOString(),
            completedWrites: [],
            attemptedWrites: [
              {
                method: methodCase.method,
                argsJson: JSON.stringify(methodCase.args),
                attemptedAt: now.toISOString(),
              },
            ],
          },
        ],
        tokenKey: '/api/state',
        enqueuedAt: now.toISOString(),
        rateLimitResetAt: null,
        resendAttempts: 0,
      });
      const write = jest.fn(async (..._args: unknown[]) => {});
      const read = jest.fn(async (..._args: unknown[]) => {
        if (scenario === 'read error') throw new Error('state unavailable');
        return scenario === 'applied' ? methodCase.applied : methodCase.absent;
      });
      const github: Record<string, (...args: unknown[]) => Promise<unknown>> = {
        [methodCase.method]: write,
        getProjectItemById: async () => ({
          itemId: 'item-id',
          projectId: 'project-id',
          url: issueUrl,
          isPr: false,
        }),
      };
      if (methodCase.readMethod) github[methodCase.readMethod] = read;
      const wrapped = wrapWithRateLimitWriteQueue({
        target: github,
        methodNames: [methodCase.method],
        tokenKey: issueUrl,
        queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
        now: () => now,
        log: () => {},
      });
      const restart = () =>
        createConsolePressedOperationQueue({
          queue,
          now: () => new Date(now.getTime() + 120000),
          log: () => {},
          dispatch: async () => ({
            statusCode: 200,
            body: await wrapped[methodCase.method](...methodCase.args),
          }),
        });
      await restart().resend();
      if (scenario === 'read error') await restart().resend();
      const unwritten = listConsoleUnwrittenOperations({
        pressed: queue,
        writes: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
        running: [],
        nowMs: now.getTime() + 120000,
      });
      outcomes.push({
        scenario,
        writes: write.mock.calls.length,
        remaining: queue.list().length,
        failed: unwritten.some(
          (entry) => entry.id === 'accepted' && entry.failed === true,
        ),
      });
    }
    expect(outcomes).toEqual(
      scenarios.map((scenario) => ({
        scenario,
        writes: scenario === 'absent' ? 1 : 0,
        remaining: scenario === 'read error' ? 1 : 0,
        failed: scenario === 'read error',
      })),
    );
  });

  const prUrl = 'https://github.com/owner/repo/pull/1';
  it.each([
    {
      method: 'closePullRequest',
      args: [prUrl],
      readMethod: 'getIssueOrPullRequestState',
      applied: {
        state: 'closed',
        merged: false,
        isPullRequest: true,
        title: 'PR',
        stateReason: '',
      },
      absent: {
        state: 'open',
        merged: false,
        isPullRequest: true,
        title: 'PR',
        stateReason: '',
      },
    },
    {
      method: 'mergePullRequest',
      args: [prUrl, 'head-sha'],
      readMethod: 'getIssueOrPullRequestState',
      applied: {
        state: 'closed',
        merged: true,
        isPullRequest: true,
        title: 'PR',
        stateReason: '',
      },
      absent: {
        state: 'open',
        merged: false,
        isPullRequest: true,
        title: 'PR',
        stateReason: '',
      },
    },
    {
      method: 'updateBranch',
      args: [prUrl],
      readMethod: 'getOpenPullRequestCiStatus',
      applied: {
        url: prUrl,
        branchName: 'feature',
        createdAt: now.toISOString(),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isBranchOutOfDate: false,
        missingRequiredCheckNames: [],
      },
      absent: {
        url: prUrl,
        branchName: 'feature',
        createdAt: now.toISOString(),
        isDraft: false,
        isConflicted: false,
        mergeable: 'MERGEABLE',
        isPassedAllCiJob: true,
        isCiStateSuccess: true,
        isBranchOutOfDate: true,
        missingRequiredCheckNames: [],
      },
    },
  ])(
    'reconciles interrupted pull-request write $method',
    async (methodCase) => {
      const scenarios = methodCase.readMethod
        ? ['applied', 'absent', 'read error']
        : ['read error'];
      const outcomes = [];
      for (const scenario of scenarios) {
        const queue = createFileRateLimitWriteQueue(
          join(directory, `${methodCase.method}-${scenario}.json`),
        );
        queue.append({
          id: 'accepted',
          method: 'dispatch',
          args: [
            {
              requestPath: '/api/state',
              body,
              acceptedAt: now.toISOString(),
              completedWrites: [],
              attemptedWrites: [
                {
                  method: methodCase.method,
                  argsJson: JSON.stringify(methodCase.args),
                  attemptedAt: now.toISOString(),
                },
              ],
            },
          ],
          tokenKey: '/api/state',
          enqueuedAt: now.toISOString(),
          rateLimitResetAt: null,
          resendAttempts: 0,
        });
        const write = jest.fn(async (..._args: unknown[]) => {});
        const read = jest.fn(async (..._args: unknown[]) => {
          if (scenario === 'read error') throw new Error('state unavailable');
          return scenario === 'applied'
            ? methodCase.applied
            : methodCase.absent;
        });
        const github: Record<string, (...args: unknown[]) => Promise<unknown>> =
          { [methodCase.method]: write };
        if (methodCase.readMethod) github[methodCase.readMethod] = read;
        const wrapped = wrapWithRateLimitWriteQueue({
          target: github,
          methodNames: [methodCase.method],
          tokenKey: prUrl,
          queue: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
          now: () => now,
          log: () => {},
        });
        const restart = () =>
          createConsolePressedOperationQueue({
            queue,
            now: () => new Date(now.getTime() + 120000),
            log: () => {},
            dispatch: async () => ({
              statusCode: 200,
              body: await wrapped[methodCase.method](...methodCase.args),
            }),
          });
        await restart().resend();
        if (scenario === 'read error') await restart().resend();
        const unwritten = listConsoleUnwrittenOperations({
          pressed: queue,
          writes: createFileRateLimitWriteQueue(join(directory, 'writes.json')),
          running: [],
          nowMs: now.getTime() + 120000,
        });
        outcomes.push({
          scenario,
          writes: write.mock.calls.length,
          remaining: queue.list().length,
          failed: unwritten.some(
            (entry) => entry.id === 'accepted' && entry.failed === true,
          ),
        });
      }
      expect(outcomes).toEqual(
        scenarios.map((scenario) => ({
          scenario,
          writes: scenario === 'absent' ? 1 : 0,
          remaining: scenario === 'read error' ? 1 : 0,
          failed: scenario === 'read error',
        })),
      );
    },
  );

  it.each([
    { method: 'approvePullRequest', args: [prUrl, 'head-sha', 'approved'] },
    {
      method: 'requestChangesWithInlineComment',
      args: [prUrl, 'file.ts', 'change this', { line: 1, side: 'RIGHT' }],
    },
    { method: 'deletePullRequestBranch', args: [prUrl, 'feature'] },
    {
      method: 'updateIssueCommentBody',
      args: [{ org: 'owner', repo: 'repo', commentId: 7 }, 'new body'],
    },
  ])(
    'fails safely when interrupted $method cannot be read back',
    async ({ method, args }) => {
      const queue = createFileRateLimitWriteQueue(
        join(directory, `${method}.json`),
      );
      queue.append({
        id: 'accepted',
        method: 'dispatch',
        args: [
          {
            requestPath: '/api/state',
            body,
            acceptedAt: now.toISOString(),
            completedWrites: [],
            attemptedWrites: [
              {
                method,
                argsJson: JSON.stringify(args),
                attemptedAt: now.toISOString(),
              },
            ],
          },
        ],
        tokenKey: '/api/state',
        enqueuedAt: now.toISOString(),
        rateLimitResetAt: null,
        resendAttempts: 0,
      });
      const write = jest.fn(async (..._args: unknown[]) => {});
      const github: Record<string, (...args: unknown[]) => Promise<unknown>> = {
        [method]: write,
      };
      const writes = createFileRateLimitWriteQueue(
        join(directory, 'writes.json'),
      );
      const wrapped = wrapWithRateLimitWriteQueue({
        target: github,
        methodNames: [method],
        tokenKey: issueUrl,
        queue: writes,
        now: () => now,
        log: () => {},
      });
      const restart = () =>
        createConsolePressedOperationQueue({
          queue: createFileRateLimitWriteQueue(
            join(directory, `${method}.json`),
          ),
          now: () => new Date(now.getTime() + 120000),
          log: () => {},
          dispatch: async () => ({
            statusCode: 200,
            body: await wrapped[method](...args),
          }),
        });
      await restart().resend();
      await restart().resend();
      expect(write).not.toHaveBeenCalled();
      expect(
        listConsoleUnwrittenOperations({
          pressed: queue,
          writes,
          running: [],
          nowMs: now.getTime() + 120000,
        }),
      ).toEqual([expect.objectContaining({ id: 'accepted', failed: true })]);
    },
  );
});
