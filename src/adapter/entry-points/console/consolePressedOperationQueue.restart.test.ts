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

});
