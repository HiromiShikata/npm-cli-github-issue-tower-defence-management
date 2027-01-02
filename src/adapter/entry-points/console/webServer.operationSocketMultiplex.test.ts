import fs from 'node:fs';
import { WebSocket } from 'ws';
import * as webServer from './webServer';
import {
  CONSOLE_E2E_TAB_ITEMS,
  CONSOLE_E2E_TOKEN,
  startConsoleE2eHarness,
} from './ui/e2e/consoleTestHarness';

const WEBSOCKET_OPEN_STATE = 1;
const WEBSOCKET_CLOSED_STATE = 3;

describe('multiplexed operation WebSocket', () => {
  const originalRead = fs.readFileSync;
  beforeEach(() => {
    jest
      .spyOn(fs, 'readFileSync')
      .mockImplementation((...args: Parameters<typeof fs.readFileSync>) => {
        const [file] = args;
        if (
          typeof file === 'string' &&
          /ui-dist\/(mermaid-frame\.html|assets\/mermaid-frame\.js)$/.test(
            file,
          ) &&
          !fs.existsSync(file)
        )
          return Buffer.alloc(0);
        return originalRead(...args);
      });
  });
  afterEach(() => jest.restoreAllMocks());
  const setup = async (
    previousTokenExpiresAt?: Date,
    githubWriteDelayMsByMethod?: Record<string, number>,
  ) => {
    if (previousTokenExpiresAt !== undefined) {
      const startWebServer = webServer.startWebServer;
      jest.spyOn(webServer, 'startWebServer').mockImplementation((options) =>
        startWebServer({
          ...options,
          accessToken: 'current-console-token',
          previousAccessToken: {
            token: CONSOLE_E2E_TOKEN,
            expiresAt: previousTokenExpiresAt,
          },
        }),
      );
    }
    const harness = await startConsoleE2eHarness({
      https: previousTokenExpiresAt !== undefined,
      githubWriteDelayMsByMethod,
    });
    const base = new URL(harness.appRootUrl);
    const socket = new WebSocket(
      `${previousTokenExpiresAt === undefined ? 'ws' : 'wss'}://${base.host}/api/operations/ws`,
      {
        ca: harness.certificatePem ?? undefined,
        headers: {
          Cookie: `pv_token=${CONSOLE_E2E_TOKEN}`,
          Origin: base.origin,
        },
      },
    );
    const messages: {
      statusCode: number;
      payload: unknown;
      requestId?: string;
    }[] = [];
    socket.on('message', (data) => {
      const value: unknown = JSON.parse(data.toString());
      if (
        typeof value !== 'object' ||
        value === null ||
        !('statusCode' in value) ||
        typeof value.statusCode !== 'number' ||
        !('payload' in value)
      )
        throw new Error('Invalid reply');
      const requestId =
        'requestId' in value && typeof value.requestId === 'string'
          ? value.requestId
          : undefined;
      messages.push({
        statusCode: value.statusCode,
        payload: value.payload,
        ...(requestId === undefined ? {} : { requestId }),
      });
    });
    await new Promise<void>((resolve, reject) => {
      socket.on('open', resolve);
      socket.on('error', reject);
    });
    const waitFor = async (count: number) => {
      for (
        let index = 0;
        index < 100 && messages.length < count && socket.readyState === 1;
        index += 1
      )
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(messages).toHaveLength(count);
    };
    const cleanup = async () => {
      socket.close();
      await harness.stop();
    };
    return { harness, socket, messages, waitFor, cleanup };
  };
  const envelope = (requestId: string) => ({
    requestId,
    apiPath: '/api/triage',
    body: {},
  });
  it.each([
    {
      name: 'answers 401 to operations after token expiry and keeps the socket open',
      expired: true,
    },
    { name: 'executes operations while the token is valid', expired: false },
  ])('$name', async ({ expired }) => {
    const expiresAt = new Date('2099-01-01T00:00:00.000Z');
    const { harness, socket, messages, waitFor, cleanup } =
      await setup(expiresAt);
    try {
      if (expired) {
        jest.useFakeTimers({
          now: expiresAt.getTime() + 1,
          doNotFake: [
            'nextTick',
            'setImmediate',
            'clearImmediate',
            'setTimeout',
            'clearTimeout',
            'setInterval',
            'clearInterval',
            'hrtime',
            'performance',
            'queueMicrotask',
          ],
        });
      }
      const item = CONSOLE_E2E_TAB_ITEMS['workflow-blocker'][0];
      socket.send(
        JSON.stringify({
          requestId: 'operation',
          apiPath: '/api/triage',
          body: {
            pjcode: 'acme',
            action: 'set_status',
            issueUrl: item.url,
            projectItemId: item.projectItemId,
            statusName: 'Awaiting Workspace',
            actionId: 'operation-action',
          },
        }),
      );
      if (expired) {
        await waitFor(1);
        expect(messages[0]).toEqual({
          statusCode: 401,
          payload: 'Unauthorized',
          requestId: 'operation',
        });
        socket.send(JSON.stringify(envelope('operation-after-refusal')));
        await waitFor(2);
        expect(messages[1]).toEqual({
          statusCode: 401,
          payload: 'Unauthorized',
          requestId: 'operation-after-refusal',
        });
        expect(socket.readyState).toBe(WEBSOCKET_OPEN_STATE);
        expect(
          harness.githubWriteOrder.filter(
            (write) => write.method === 'updateStatus',
          ),
        ).toHaveLength(0);
      } else {
        await waitFor(1);
        expect(
          harness.githubWriteOrder.filter(
            (write) => write.method === 'updateStatus',
          ),
        ).toHaveLength(1);
      }
    } finally {
      jest.useRealTimers();
      await cleanup();
    }
  });
  it('completes an operation accepted before token expiry and replies on the same socket after expiry', async () => {
    const expiresAt = new Date('2099-01-01T00:00:00.000Z');
    const consoleLog = jest
      .spyOn(console, 'log')
      .mockImplementation(() => undefined);
    const { harness, socket, messages, waitFor, cleanup } = await setup(
      expiresAt,
      { updateStatus: 500 },
    );
    try {
      jest.useFakeTimers({
        now: expiresAt.getTime() - 60_000,
        doNotFake: [
          'nextTick',
          'setImmediate',
          'clearImmediate',
          'setTimeout',
          'clearTimeout',
          'setInterval',
          'clearInterval',
          'hrtime',
          'performance',
          'queueMicrotask',
        ],
      });
      const item = CONSOLE_E2E_TAB_ITEMS['workflow-blocker'][0];
      socket.send(
        JSON.stringify({
          requestId: 'operation',
          apiPath: '/api/triage',
          body: {
            pjcode: 'acme',
            action: 'set_status',
            issueUrl: item.url,
            projectItemId: item.projectItemId,
            statusName: 'Awaiting Workspace',
            actionId: 'operation-action',
          },
        }),
      );
      for (
        let index = 0;
        index < 100 &&
        !consoleLog.mock.calls.some((call) =>
          String(call[0]).includes('"actionId":"operation-action"'),
        );
        index += 1
      )
        await new Promise((resolve) => setTimeout(resolve, 20));
      jest.setSystemTime(expiresAt.getTime() + 1);
      await waitFor(1);
      expect(messages).toEqual([
        expect.objectContaining({ statusCode: 200, requestId: 'operation' }),
      ]);
      expect(socket.readyState).toBe(WEBSOCKET_OPEN_STATE);
      expect(
        harness.githubWriteOrder.filter(
          (write) => write.method === 'updateStatus',
        ),
      ).toHaveLength(1);
    } finally {
      jest.useRealTimers();
      await cleanup();
    }
  });
  it('keeps the socket open and echoes the id for three requests', async () => {
    const { socket, messages, waitFor, cleanup } = await setup();
    try {
      socket.send(JSON.stringify(envelope('first')));
      await waitFor(1);
      expect(messages[0].requestId).toBe('first');
      expect(socket.readyState).toBe(1);
      socket.send(JSON.stringify(envelope('second')));
      socket.send(JSON.stringify(envelope('third')));
      await waitFor(3);
      expect(messages.map((message) => message.requestId).sort()).toEqual([
        'first',
        'second',
        'third',
      ]);
    } finally {
      await cleanup();
    }
  });
  it('closes after a reply to an old client without a request id', async () => {
    const { socket, messages, waitFor, cleanup } = await setup();
    try {
      socket.send(JSON.stringify({ apiPath: '/api/triage', body: {} }));
      await waitFor(1);
      for (let index = 0; index < 100 && socket.readyState !== 3; index += 1)
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(socket.readyState).toBe(3);
      expect(messages[0]).not.toHaveProperty('requestId');
    } finally {
      await cleanup();
    }
  });
  it('does not execute a duplicate action id twice', async () => {
    const { harness, socket, messages, waitFor, cleanup } = await setup();
    try {
      const item = CONSOLE_E2E_TAB_ITEMS['workflow-blocker'][0];
      const body = {
        pjcode: 'acme',
        action: 'set_status',
        issueUrl: item.url,
        projectItemId: item.projectItemId,
        statusName: 'Awaiting Workspace',
        actionId: 'same-action',
      };
      socket.send(
        JSON.stringify({ requestId: 'first', apiPath: '/api/triage', body }),
      );
      await waitFor(1);
      socket.send(
        JSON.stringify({ requestId: 'second', apiPath: '/api/triage', body }),
      );
      await waitFor(2);
      expect(messages[0].requestId).toBe('first');
      expect(messages[1].requestId).toBe('second');
      expect(messages[1].statusCode).toBe(messages[0].statusCode);
      const firstPayload = messages[0].payload;
      if (typeof firstPayload !== 'object' || firstPayload === null)
        throw new Error('Invalid first payload');
      expect(messages[1].payload).toEqual({
        ...firstPayload,
        duplicate: true,
      });
      expect(
        harness.githubWriteOrder.filter(
          (write) => write.method === 'updateStatus',
        ),
      ).toHaveLength(1);
    } finally {
      await cleanup();
    }
  });
  it('returns a correlated bad-path error without closing the socket', async () => {
    const { socket, messages, waitFor, cleanup } = await setup();
    try {
      socket.send(
        JSON.stringify({ requestId: 'invalid', apiPath: '/invalid', body: {} }),
      );
      await waitFor(1);
      expect(messages[0]).toMatchObject({
        statusCode: 400,
        requestId: 'invalid',
      });
      expect(socket.readyState).toBe(1);
      socket.send(JSON.stringify(envelope('next')));
      await waitFor(2);
      expect(messages[1].requestId).toBe('next');
    } finally {
      await cleanup();
    }
  });
  it('closes without a reply when the server throws while running an operation', async () => {
    const { socket, messages, cleanup } = await setup();
    try {
      const infoSpy = jest.spyOn(console, 'info').mockImplementationOnce(() => {
        throw new Error('forced failure after the operation ran');
      });
      socket.send(JSON.stringify(envelope('boom')));
      for (
        let index = 0;
        index < 100 && socket.readyState !== WEBSOCKET_CLOSED_STATE;
        index += 1
      )
        await new Promise((resolve) => setTimeout(resolve, 20));
      expect(socket.readyState).toBe(WEBSOCKET_CLOSED_STATE);
      expect(infoSpy).toHaveBeenCalledTimes(1);
      expect(messages).toHaveLength(0);
    } finally {
      await cleanup();
    }
  });
});
