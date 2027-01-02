import http from 'node:http';
import net from 'node:net';
import { mock } from 'jest-mock-extended';
import { readBoundedRequestBody } from '../../http/boundedRequestBody';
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
  readV1ActionState?: (actionId: string) => Promise<string | null>;
  handleV1?: CoreInput['handleV1'];
}) => {
  const events: string[] = [];
  const v1Calls: { path: string; response: http.ServerResponse }[] = [];
  const finishListeners = new Map<http.ServerResponse, () => void>();
  const logged: unknown[] = [];
  const turn = createConsoleV2StoryWriteTurn({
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
  const request = (url: string): http.IncomingMessage => {
    const message = new http.IncomingMessage(new net.Socket());
    message.url = url;
    message.method = 'POST';
    message.httpVersion = '1.1';
    message.complete = true;
    message.push(null);
    return message;
  };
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

type RealV1Request = {
  method: string | undefined;
  url: string | undefined;
  contentType: string | string[] | undefined;
  body: string;
};

const createRealServerHarness = async (): Promise<{
  port: number;
  turn: ReturnType<typeof createConsoleV2StoryWriteTurn>;
  v1Requests: RealV1Request[];
  requestArrived: Deferred;
  requestClosed: Deferred;
  connect: () => Promise<net.Socket>;
  close: () => Promise<void>;
}> => {
  const turn = createConsoleV2StoryWriteTurn({ logError: () => undefined });
  const v1Requests: RealV1Request[] = [];
  const requestArrived = deferred();
  const requestClosed = deferred();
  const sockets = new Set<net.Socket>();
  const listener = createConsoleHttpRequestListenerCore({
    handleV1: (request, response) => {
      void readBoundedRequestBody(request)
        .then((body) => {
          if (!body.ok || (request.destroyed && !request.complete)) return;
          v1Requests.push({
            method: request.method,
            url: request.url,
            contentType: request.headers['content-type'],
            body: body.raw,
          });
          response.writeHead(200, { 'content-type': 'text/plain' });
          response.end('ok');
        })
        .catch(() => undefined);
    },
    accessToken: 'test-token',
    v2Handler: mock<CoreInput['v2Handler']>(),
    v2UiListener: jest.fn(),
    logError: () => undefined,
    storyWriteTurn: turn,
  });
  const server = http.createServer((request, response) => {
    requestArrived.resolve();
    request.once('close', requestClosed.resolve);
    listener(request, response);
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (address === null || typeof address === 'string') {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error('server did not bind');
  }
  const close = async (): Promise<void> => {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  };
  return {
    port: address.port,
    turn,
    v1Requests,
    requestArrived,
    requestClosed,
    connect: () =>
      new Promise<net.Socket>((resolve, reject) => {
        const socket = net.createConnection({
          host: '127.0.0.1',
          port: address.port,
        });
        socket.once('connect', () => resolve(socket));
        socket.once('error', reject);
      }),
    close,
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
      await settle();
      expect(v1Handler).toHaveBeenCalledTimes(1);
      expect(harness.events).toEqual(['v2:read', 'v2:write', 'v1:called']);
      harness.answerV1(0);
    });

    it('waits only for the V2 write in progress and runs before the next V2 write', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const firstWrite = harness.turn.runV2StoryWrite(async (send) => {
        await send(async () => {
          harness.events.push('v2-1:start');
          await gate.promise;
          harness.events.push('v2-1:end');
        });
      });
      await settle();
      harness.listener(harness.request('/api/storycolor'), harness.response());
      const secondWrite = harness.turn.runV2StoryWrite(async () => {
        harness.events.push('v2-2:start');
      });
      expect(harness.events).toEqual(['v2-1:start']);

      gate.resolve();
      await firstWrite;
      await settle();
      expect(harness.events).toEqual([
        'v2-1:start',
        'v2-1:end',
        'v1:start:/api/storycolor',
      ]);
      harness.answerV1(0);
      await secondWrite;
      expect(harness.events).toEqual([
        'v2-1:start',
        'v2-1:end',
        'v1:start:/api/storycolor',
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
      await settle();
      expect(harness.events).toEqual(['v1:start:/api/addstory']);
      harness.answerV1(0);
      await firstWrite;
      await queuedWrite;
      expect(harness.events).toEqual([
        'v1:start:/api/addstory',
        'v1:end:/api/addstory',
        'v2-1:start',
        'v2-2:start',
      ]);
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
      harness.answerV1(0);
      harness.answerV1(1);
      await v2Write;
      expect(harness.events).toEqual([
        'v1:start:/api/addstory',
        'v1:start:/api/deletestory',
        'v1:end:/api/addstory',
        'v1:end:/api/deletestory',
      ]);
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

    it('preserves the V1 response status, headers, and body while tracking its end', () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const response = harness.response();
      response.statusCode = 202;
      const setHeader = jest.spyOn(response, 'setHeader');
      response.setHeader('content-type', 'application/json');
      const originalEnd = jest.spyOn(response, 'end');
      harness.listener = createConsoleHttpRequestListenerCore({
        handleV1: (_request, v1Response) => {
          v1Response.end('{"ok":true}');
        },
        accessToken: 'test-token',
        v2Handler: mock<CoreInput['v2Handler']>(),
        v2UiListener: jest.fn(),
        logError: (error) => harness.logged.push(error),
        storyWriteTurn: harness.turn,
      });

      harness.listener(harness.request('/api/addstory'), response);

      expect(response.statusCode).toBe(202);
      expect(setHeader).toHaveBeenCalledWith(
        'content-type',
        'application/json',
      );
      expect(originalEnd).toHaveBeenCalledWith('{"ok":true}');
    });

    it('releases a V1 story request when its response ends, and a later connection close changes nothing', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const response = harness.response();
      harness.listener(harness.request('/api/addstory'), response);
      const v2Started = jest.fn();
      const v2Write = harness.turn.runV2StoryWrite(async () => {
        v2Started();
      });

      harness.answerV1(0);
      await v2Write;
      expect(v2Started).toHaveBeenCalledTimes(1);
    });

    it('preserves a complete disconnected V1 request and admits the next V2 write', async () => {
      const harness = await createRealServerHarness();
      try {
        const gate = deferred();
        const v2SendStarted = deferred();
        const firstWrite = harness.turn.runV2StoryWrite(async (send) => {
          v2SendStarted.resolve();
          await send(() => gate.promise);
        });
        await v2SendStarted.promise;

        const socket = await harness.connect();
        socket.end(
          'POST /api/addstory?story=1 HTTP/1.1\r\n' +
            'Host: 127.0.0.1\r\n' +
            'Content-Type: application/json\r\n' +
            'Content-Length: 15\r\n' +
            'Connection: close\r\n\r\n' +
            '{"story":"one"}',
        );
        await harness.requestArrived.promise;
        await harness.requestClosed.promise;

        gate.resolve();
        await firstWrite;
        const secondStarted = deferred();
        const secondWrite = harness.turn.runV2StoryWrite(async () => {
          secondStarted.resolve();
        });
        await secondStarted.promise;
        await secondWrite;

        expect(harness.v1Requests).toEqual([
          {
            method: 'POST',
            url: '/api/addstory?story=1',
            contentType: 'application/json',
            body: '{"story":"one"}',
          },
        ]);
      } finally {
        await harness.close();
      }
    }, 20000);

    it('admits the next V2 write after a partial request disconnects', async () => {
      const harness = await createRealServerHarness();
      try {
        const gate = deferred();
        const v2SendStarted = deferred();
        const firstWrite = harness.turn.runV2StoryWrite(async (send) => {
          v2SendStarted.resolve();
          await send(() => gate.promise);
        });
        await v2SendStarted.promise;

        const socket = await harness.connect();
        socket.write(
          'POST /api/addstory HTTP/1.1\r\n' +
            'Host: 127.0.0.1\r\n' +
            'Content-Type: application/json\r\n' +
            'Content-Length: 15\r\n\r\n' +
            '{"story":',
        );
        await harness.requestArrived.promise;
        socket.destroy();
        await harness.requestClosed.promise;

        gate.resolve();
        await firstWrite;
        const secondStarted = deferred();
        const secondWrite = harness.turn.runV2StoryWrite(async () => {
          secondStarted.resolve();
        });
        await secondStarted.promise;
        await secondWrite;
      } finally {
        await harness.close();
      }
    }, 20000);

    it('returns the unchanged V1 response after reading a complete connected request', async () => {
      const harness = await createRealServerHarness();
      try {
        const gate = deferred();
        const v2SendStarted = deferred();
        const firstWrite = harness.turn.runV2StoryWrite(async (send) => {
          v2SendStarted.resolve();
          await send(() => gate.promise);
        });
        await v2SendStarted.promise;

        const responsePromise = new Promise<{
          statusCode: number | undefined;
          contentType: string | undefined;
          body: string;
        }>((resolve, reject) => {
          const request = http.request(
            {
              host: '127.0.0.1',
              port: harness.port,
              method: 'POST',
              path: '/api/addstory',
              headers: {
                'content-type': 'application/json',
                'content-length': Buffer.byteLength('{"story":"one"}'),
              },
            },
            (response) => {
              const chunks: Buffer[] = [];
              response.on('data', (chunk: Buffer) => chunks.push(chunk));
              response.once('end', () =>
                resolve({
                  statusCode: response.statusCode,
                  contentType: response.headers['content-type'],
                  body: Buffer.concat(chunks).toString('utf8'),
                }),
              );
            },
          );
          request.once('error', reject);
          request.end('{"story":"one"}');
        });

        gate.resolve();
        await firstWrite;
        await expect(responsePromise).resolves.toEqual({
          statusCode: 200,
          contentType: 'text/plain',
          body: 'ok',
        });
        expect(harness.v1Requests).toEqual([
          {
            method: 'POST',
            url: '/api/addstory',
            contentType: 'application/json',
            body: '{"story":"one"}',
          },
        ]);
      } finally {
        await harness.close();
      }
    });

    it('does not release an unanswered V1 story request after sixty seconds', async () => {
      jest.useFakeTimers();
      try {
        const harness = createHarness({ storyWritesEnabled: true });
        harness.listener(harness.request('/api/addstory'), harness.response());
        const v2Started = jest.fn();
        const v2Outcome = harness.turn
          .runV2StoryWrite(async () => {
            v2Started();
          })
          .then(
            () => null,
            (error: unknown) => error,
          );

        jest.advanceTimersByTime(60_001);
        expect(v2Started).not.toHaveBeenCalled();
        const error = await v2Outcome;
        expect(error).toHaveProperty(
          'message',
          'V1 story request is still in progress',
        );
        harness.answerV1(0);
      } finally {
        jest.useRealTimers();
      }
    });

    it('keeps an admitted V1 story request independent when the V2 write settles with an error', async () => {
      const harness = createHarness({ storyWritesEnabled: true });
      const gate = deferred();
      const v2Write = harness.turn.runV2StoryWrite(async (send) => {
        await send(async () => {
          harness.events.push('v2:start');
          await gate.promise;
          throw new Error('GitHub request timed out');
        });
      });
      await settle();
      harness.listener(harness.request('/api/addstory'), harness.response());
      expect(harness.events).toEqual(['v2:start']);

      gate.resolve();
      await expect(v2Write).rejects.toThrow('GitHub request timed out');
      await settle();
      expect(harness.events).toEqual(['v2:start', 'v1:start:/api/addstory']);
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
