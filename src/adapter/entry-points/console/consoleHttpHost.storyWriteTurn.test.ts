import type * as http from 'node:http';
import { mock } from 'jest-mock-extended';
import {
  createConsoleHttpRequestListenerCore,
  createConsoleV2StoryWriteTurn,
} from './consoleHttpHost';

type CoreInput = Parameters<typeof createConsoleHttpRequestListenerCore>[0];

const v1StoryPaths = [
  '/api/addstory',
  '/api/deletestory',
  '/api/renamestory',
  '/api/reorderstory',
  '/api/sortstoriesbycolor',
  '/api/storycolor',
  '/api/storydescription',
];

type Deferred = {
  promise: Promise<void>;
  resolve: () => void;
};

const deferred = (): Deferred => {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
};

const settle = (): Promise<void> =>
  new Promise<void>((resolve) => setImmediate(resolve));

const createHarness = (input: {
  storyWritesEnabled: boolean;
  v1AnswerLimitMilliseconds?: number;
  readV1ActionState?: (actionId: string) => Promise<string | null>;
  handleV1?: CoreInput['handleV1'];
}) => {
  const events: string[] = [];
  const v1Calls: { path: string; response: http.ServerResponse }[] = [];
  const finishListeners = new Map<http.ServerResponse, () => void>();
  const logged: unknown[] = [];
  const turn = createConsoleV2StoryWriteTurn({
    v1AnswerLimitMilliseconds: input.v1AnswerLimitMilliseconds ?? 60_000,
    logError: (error) => logged.push(error),
  });
  const listener = createConsoleHttpRequestListenerCore({
    handleV1:
      input.handleV1 ??
      ((request, response) => {
        const path = request.url ?? '';
        events.push(`v1:start:${path}`);
        v1Calls.push({ path, response });
      }),
    accessToken: 'test-token',
    v2Handler: mock<CoreInput['v2Handler']>(),
    v2UiListener: jest.fn(),
    logError: (error) => logged.push(error),
    storyWriteTurn: input.storyWritesEnabled ? turn : null,
    readV1ActionState: input.readV1ActionState,
  });
  const request = (url: string): http.IncomingMessage =>
    mock<http.IncomingMessage>({ url });
  const response = (): http.ServerResponse => {
    const created = mock<http.ServerResponse>();
    created.once.mockImplementation((event, onFinish) => {
      if (event === 'finish') finishListeners.set(created, () => onFinish());
      return created;
    });
    created.emit.mockImplementation((event) => {
      if (event === 'finish') finishListeners.get(created)?.();
      return true;
    });
    return created;
  };
  const answerV1 = (index: number): void => {
    const call = v1Calls[index];
    events.push(`v1:end:${call.path}`);
    call.response.end();
    finishListeners.get(call.response)?.();
  };
  return {
    events,
    v1Calls,
    logged,
    turn,
    listener,
    request,
    response,
    answerV1,
  };
};

describe('consoleHttpHost story write turn', () => {
  describe('V1 story request and V2 story write', () => {
    it('keeps V2 story writes behind an accepted V1 action until its action is no longer in progress', async () => {
      let actionState = 'in_progress';
      const harness = createHarness({
        storyWritesEnabled: true,
        readV1ActionState: async (actionId) => {
          expect(actionId).toBe('v1-action');
          return actionState;
        },
      });
      const request = harness.request('/api/addstory');
      const response = harness.response();
      Object.defineProperty(response, 'end', {
        value: jest.fn(() => {
          harness.events.push('v1:accepted');
          response.emit('finish');
          return response;
        }),
        configurable: true,
        writable: true,
      });
      harness.listener = createConsoleHttpRequestListenerCore({
        handleV1: (_request, v1Response) => {
          v1Response.end(
            JSON.stringify({
              ok: true,
              state: 'in_progress',
              actionId: 'v1-action',
            }),
          );
        },
        accessToken: 'test-token',
        v2Handler: mock<CoreInput['v2Handler']>(),
        v2UiListener: jest.fn(),
        logError: (error) => harness.logged.push(error),
        storyWriteTurn: harness.turn,
        readV1ActionState: async (actionId) => {
          expect(actionId).toBe('v1-action');
          return actionState;
        },
      });

      harness.listener(request, response);
      expect(harness.events).toEqual(['v1:accepted']);
      const started = jest.fn();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        started();
      });
      await settle();
      expect(started).not.toHaveBeenCalled();

      actionState = 'completed';
      await v2Write;
      expect(started).toHaveBeenCalledTimes(1);
    });

    it('logs a failed V1 action-state read and releases the turn', async () => {
      const harness = createHarness({
        storyWritesEnabled: true,
        readV1ActionState: async () => {
          throw new Error('action status unavailable');
        },
        handleV1: (_request, response) => {
          response.end(
            JSON.stringify({
              ok: true,
              state: 'in_progress',
              actionId: 'v1-action',
            }),
          );
          response.emit('finish');
        },
      });
      harness.listener(harness.request('/api/addstory'), harness.response());
      const started = jest.fn();
      await harness.turn.runV2StoryWrite(async () => {
        started();
      });
      expect(started).toHaveBeenCalledTimes(1);
      expect(harness.logged).toEqual([
        expect.objectContaining({ message: 'action status unavailable' }),
      ]);
    });

    it('waits for a V2 send before calling a V1 story handler', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const v2Write = harness.turn.runV2StoryWrite(async (send) => {
        harness.events.push('v2:read');
        await send(async () => {
          await gate.promise;
          harness.events.push('v2:write');
        });
      });

      const v1Handler = jest.fn(
        (request: http.IncomingMessage, response: http.ServerResponse) => {
          harness.v1Calls.push({ path: request.url ?? '', response });
          harness.events.push('v1:called');
        },
      );
      const listener = createConsoleHttpRequestListenerCore({
        handleV1: v1Handler,
        accessToken: 'test-token',
        v2Handler: mock<CoreInput['v2Handler']>(),
        v2UiListener: jest.fn(),
        logError: (error) => harness.logged.push(error),
        storyWriteTurn: harness.turn,
      });

      await new Promise<void>((resolve) => setImmediate(resolve));
      listener(harness.request('/api/addstory'), harness.response());
      expect(v1Handler).not.toHaveBeenCalled();
      expect(harness.events).toEqual(['v2:read']);

      gate.resolve();
      await v2Write;
      expect(v1Handler).toHaveBeenCalledTimes(1);
      expect(harness.events).toEqual(['v2:read', 'v2:write', 'v1:called']);
      harness.answerV1(0);
    });

    it('waits only for the V2 write in progress and runs before the next V2 write', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const firstWrite = harness.turn.runV2StoryWrite(async () => {
        harness.events.push('v2-1:start');
        await gate.promise;
        harness.events.push('v2-1:end');
      });
      harness.listener(harness.request('/api/storycolor'), harness.response());
      const secondWrite = harness.turn.runV2StoryWrite(async () => {
        harness.events.push('v2-2:start');
      });

      gate.resolve();
      await firstWrite;
      await settle();
      expect(harness.events).toEqual([
        'v1:start:/api/storycolor',
        'v2-1:start',
        'v2-1:end',
      ]);
      harness.answerV1(0);
      await secondWrite;
      expect(harness.events).toEqual([
        'v1:start:/api/storycolor',
        'v2-1:start',
        'v2-1:end',
        'v1:end:/api/storycolor',
        'v2-2:start',
      ]);
      expect(harness.v1Calls.map((call) => call.path)).toEqual([
        '/api/storycolor',
      ]);
    });

    it('lets a V1 story request go ahead of a V2 write that is queued but not started', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const firstWrite = harness.turn.runV2StoryWrite(async () => {
        harness.events.push('v2-1:start');
        await gate.promise;
      });
      const queuedWrite = harness.turn.runV2StoryWrite(async () => {
        harness.events.push('v2-2:start');
      });
      harness.listener(harness.request('/api/addstory'), harness.response());
      expect(harness.events).toEqual(['v1:start:/api/addstory']);

      gate.resolve();
      await firstWrite;
      await settle();
      expect(harness.events).toEqual(['v1:start:/api/addstory', 'v2-1:start']);
      harness.answerV1(0);
      await queuedWrite;
    });

    it('does not serialise two V1 story requests in the host', () => {
      const harness = createHarness({ storyWritesEnabled: true });
      harness.listener(harness.request('/api/addstory'), harness.response());
      harness.listener(harness.request('/api/renamestory'), harness.response());

      expect(harness.events).toEqual([
        'v1:start:/api/addstory',
        'v1:start:/api/renamestory',
      ]);
      harness.answerV1(0);
      harness.answerV1(1);
    });

    it('admits two V1 story requests together without making them wait for each other', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        await gate.promise;
      });
      harness.listener(harness.request('/api/addstory'), harness.response());
      harness.listener(harness.request('/api/deletestory'), harness.response());

      expect(harness.events).toEqual([
        'v1:start:/api/addstory',
        'v1:start:/api/deletestory',
      ]);
      gate.resolve();
      await v2Write;
      expect(harness.events).toEqual([
        'v1:start:/api/addstory',
        'v1:start:/api/deletestory',
      ]);
      harness.answerV1(0);
      harness.answerV1(1);
    });

    it.each(v1StoryPaths)(
      'routes %s through the turn and answers it only when V1 calls response.end',
      async (path) => {
        const harness = createHarness({ storyWritesEnabled: true });
        harness.listener(harness.request(path), harness.response());
        expect(harness.events).toEqual([`v1:start:${path}`]);
        harness.answerV1(0);
        const v2Write = harness.turn.runV2StoryWrite(async () => {
          harness.events.push('v2:start');
        });
        await v2Write;
        expect(harness.events).toEqual([
          `v1:start:${path}`,
          `v1:end:${path}`,
          'v2:start',
        ]);
      },
    );

    it('calls the other V1 paths synchronously while a V2 story write is in progress', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        await gate.promise;
      });
      harness.listener(harness.request('/api/comment'), harness.response());
      expect(harness.events).toEqual(['v1:start:/api/comment']);

      gate.resolve();
      await v2Write;
    });

    it('does not let a closed connection release the V2 write', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const request = harness.request('/api/addstory');
      const response = harness.response();
      harness.listener(request, response);
      const v2Started = jest.fn();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        v2Started();
      });

      request.emit('close');
      response.emit('close');
      await settle();
      expect(v2Started).not.toHaveBeenCalled();

      harness.answerV1(0);
      await v2Write;
      expect(v2Started).toHaveBeenCalledTimes(1);
    });

    it('releases a V1 story request that never answers after the answer limit and logs it', async () => {
      const harness = createHarness({
        storyWritesEnabled: true,
        v1AnswerLimitMilliseconds: 20,
      });
      harness.listener(harness.request('/api/addstory'), harness.response());
      const v2Started = jest.fn();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        v2Started();
      });

      await v2Write;
      expect(v2Started).toHaveBeenCalledTimes(1);
      expect(harness.logged).toHaveLength(1);

      harness.answerV1(0);
      const laterWrite = jest.fn();
      await harness.turn.runV2StoryWrite(async () => {
        laterWrite();
      });
      expect(laterWrite).toHaveBeenCalledTimes(1);
    });

    it('keeps an admitted V1 story request independent when the V2 write settles with an error', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        await gate.promise;
        throw new Error('GitHub request timed out');
      });
      harness.listener(harness.request('/api/addstory'), harness.response());
      expect(harness.events).toEqual(['v1:start:/api/addstory']);

      gate.resolve();
      await expect(v2Write).rejects.toThrow('GitHub request timed out');
      expect(harness.events).toEqual(['v1:start:/api/addstory']);
      harness.answerV1(0);
    });

    it('propagates a synchronous V1 handler exception and releases the story request turn', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const throwingListener = createConsoleHttpRequestListenerCore({
        handleV1: () => {
          throw new Error('V1 handler failed');
        },
        accessToken: 'test-token',
        v2Handler: mock<CoreInput['v2Handler']>(),
        v2UiListener: jest.fn(),
        logError: (error) => harness.logged.push(error),
        storyWriteTurn: harness.turn,
      });
      expect(() =>
        throwingListener(harness.request('/api/addstory'), harness.response()),
      ).toThrow('V1 handler failed');

      const v2Started = jest.fn();
      await harness.turn.runV2StoryWrite(async () => {
        v2Started();
      });
      expect(v2Started).toHaveBeenCalledTimes(1);
      expect(harness.logged).toHaveLength(0);
    });
  });

  describe('with V2 project writes disabled', () => {
    it('calls a V1 story handler synchronously while a V2 send is in flight', async () => {
      const harness = createHarness({ storyWritesEnabled: false });
      const gate = deferred();
      const v2Write = harness.turn.runV2StoryWrite(async (send) => {
        await send(() => gate.promise);
      });
      await settle();

      harness.listener(harness.request('/api/addstory'), harness.response());

      expect(harness.events).toEqual(['v1:start:/api/addstory']);
      gate.resolve();
      await v2Write;
      harness.answerV1(0);
    });

    it.each(v1StoryPaths)(
      'calls %s synchronously and concurrently with no wait',
      (path) => {
        const harness = createHarness({ storyWritesEnabled: false });
        harness.listener(harness.request(path), harness.response());
        harness.listener(harness.request(path), harness.response());

        expect(harness.events).toEqual([
          `v1:start:${path}`,
          `v1:start:${path}`,
        ]);
      },
    );
  });
});
