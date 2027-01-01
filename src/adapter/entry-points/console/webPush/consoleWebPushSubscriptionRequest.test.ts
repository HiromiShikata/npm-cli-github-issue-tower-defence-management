import * as http from 'node:http';
import { Socket, createConnection } from 'node:net';
import {
  ConsoleWebPushRequestBodyTooLargeError,
  handleConsoleWebPushSubscriptionRequest,
  readConsoleWebPushSubscriptionBody,
} from './consoleWebPushSubscriptionRequest';
import { readConsoleWebPushFingerprints } from './consoleWebPushFingerprint';
import type {
  ConsoleWebPushSubscriptionRecord,
  ConsoleWebPushSubscriptionStore,
} from './consoleWebPushSubscriptionStore';

const subscriptionKeys = { p256dh: 'p256dh', auth: 'auth' };

const requestInput = (
  body: unknown,
  records: ConsoleWebPushSubscriptionRecord[] = [],
) => {
  const statuses: number[] = [];
  const store: ConsoleWebPushSubscriptionStore = {
    list: jest.fn(async () => records),
    save: jest.fn(async () => undefined),
    delete: jest.fn(async () => undefined),
  };
  return {
    statuses,
    store,
    input: {
      request: new http.IncomingMessage(new Socket()),
      response: new http.ServerResponse(new http.IncomingMessage(new Socket())),
      readBody: jest.fn(async () => JSON.stringify(body)),
      sendJson: jest.fn((_response, status: number) => {
        statuses.push(status);
      }),
      store,
      dataDirectory: '/data',
      projectCodes: ['project'],
      readLists: jest.fn(() => ({ kind: 'ok', body: { revision: 1 } })),
    },
  };
};

describe('handleConsoleWebPushSubscriptionRequest', () => {
  it.each([
    'https://example.com/x',
    'https://127.0.0.1/x',
    'https://169.254.169.254/latest',
    'https://10.0.0.1/x',
  ])('rejects an unapproved push endpoint: %s', async (endpoint) => {
    const { input, statuses } = requestInput({
      endpoint,
      keys: subscriptionKeys,
    });

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([400]);
  });

  it('rejects a subscription without a p256dh key', async () => {
    const { input, statuses } = requestInput({
      endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
      keys: { auth: 'auth' },
    });

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([400]);
  });

  it.each([
    ['p256dh', { p256dh: 'x'.repeat(129), auth: 'auth' }],
    ['auth', { p256dh: 'p256dh', auth: 'x'.repeat(65) }],
  ])(
    'rejects a subscription when the %s key exceeds its maximum length',
    async (_key, keys) => {
      const { input, statuses, store } = requestInput({
        endpoint: 'https://fcm.googleapis.com/fcm/send/abc',
        keys,
      });

      await handleConsoleWebPushSubscriptionRequest(input);

      expect(statuses).toEqual([400]);
      expect(store.save).not.toHaveBeenCalled();
    },
  );

  it('rejects a new subscription when 100 subscriptions are already stored', async () => {
    const records = Array.from({ length: 100 }, (_, index) => ({
      endpoint: `https://fcm.googleapis.com/fcm/send/stored-${index}`,
      keys: subscriptionKeys,
      lastSentOwnerActedFingerprint: 'owner-1',
      lastSentOtherFingerprint: 'other-1',
      lastSentAt: null,
    }));
    const { input, statuses, store } = requestInput(
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/new',
        keys: subscriptionKeys,
      },
      records,
    );

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([429]);
    expect(store.save).not.toHaveBeenCalled();
  });

  it('accepts a subscription that re-registers an endpoint when 100 are already stored', async () => {
    const endpoint = 'https://fcm.googleapis.com/fcm/send/stored-0';
    const records = [
      {
        endpoint,
        keys: subscriptionKeys,
        lastSentOwnerActedFingerprint: 'owner-1',
        lastSentOtherFingerprint: 'other-1',
        lastSentAt: null,
      },
      ...Array.from({ length: 99 }, (_, index) => ({
        endpoint: `https://fcm.googleapis.com/fcm/send/stored-${index + 1}`,
        keys: subscriptionKeys,
        lastSentOwnerActedFingerprint: 'owner-1',
        lastSentOtherFingerprint: 'other-1',
        lastSentAt: null,
      })),
    ];
    const { input, statuses, store } = requestInput(
      { endpoint, keys: subscriptionKeys },
      records,
    );

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([200]);
    expect(store.save).toHaveBeenCalledTimes(1);
  });

  it('stores a new subscription with the current fingerprints, so it is not pushed at once', async () => {
    const readLists = jest.fn(() => ({
      kind: 'ok',
      body: {
        revision: 3,
        tabs: {
          prs: {
            document: {},
            order: ['1'],
            upserts: [
              {
                id: '1',
                row: { url: 'https://github.com/example/repo/pull/1' },
              },
            ],
          },
        },
      },
    }));
    const { input, statuses, store } = requestInput({
      endpoint: 'https://fcm.googleapis.com/fcm/send/new',
      keys: subscriptionKeys,
    });

    await handleConsoleWebPushSubscriptionRequest({ ...input, readLists });

    expect(statuses).toEqual([200]);
    expect(store.save).toHaveBeenCalledWith({
      endpoint: 'https://fcm.googleapis.com/fcm/send/new',
      keys: subscriptionKeys,
      ...(() => {
        const fingerprints = readConsoleWebPushFingerprints({
          reader: { readLists },
          dataDirectory: '/data',
          projectCodes: ['project'],
        });
        return {
          lastSentOwnerActedFingerprint: fingerprints.ownerActed,
          lastSentOtherFingerprint: fingerprints.other,
        };
      })(),
      lastSentAt: null,
    });
  });

  it.each([
    'https://fcm.googleapis.com/fcm/send/abc',
    'https://updates.push.services.mozilla.com/wpush/v2/abc',
    'https://web.push.apple.com/abc',
  ])('accepts an approved push endpoint: %s', async (endpoint) => {
    const { input, statuses } = requestInput({
      endpoint,
      keys: subscriptionKeys,
    });

    await handleConsoleWebPushSubscriptionRequest(input);

    expect(statuses).toEqual([200]);
  });
});

const streamedRequest = (bodyBytes: number) => {
  const chunkBytes = 1024;
  let bytesRemaining = bodyBytes;
  let bytesProduced = 0;
  const request = new http.IncomingMessage(new Socket());
  request._read = () => {
    if (bytesRemaining === 0) {
      request.push(null);
      return;
    }
    const size = Math.min(chunkBytes, bytesRemaining);
    bytesRemaining -= size;
    bytesProduced += size;
    request.push(Buffer.alloc(size, 'a'));
  };
  return {
    request,
    bytesProduced: () => bytesProduced,
  };
};

describe('readConsoleWebPushSubscriptionBody', () => {
  it.each([
    {
      bodyBytes: 0,
      expected: { outcome: 'resolved', byteLength: 0 },
    },
    {
      bodyBytes: 16_384,
      expected: { outcome: 'resolved', byteLength: 16_384 },
    },
    {
      bodyBytes: 16_385,
      expected: { outcome: 'too large' },
    },
  ])(
    'reads a $bodyBytes byte body as $expected.outcome',
    async ({ bodyBytes, expected }) => {
      const source = streamedRequest(bodyBytes);

      const outcome = await readConsoleWebPushSubscriptionBody(
        source.request,
      ).then(
        (body) => ({
          outcome: 'resolved',
          byteLength: Buffer.byteLength(body),
        }),
        (error: unknown) =>
          error instanceof ConsoleWebPushRequestBodyTooLargeError
            ? { outcome: 'too large' }
            : { outcome: 'other error' },
      );

      expect(outcome).toEqual(expected);
    },
  );

  it('stops reading an oversized body instead of buffering it to the end', async () => {
    const source = streamedRequest(1_048_576);

    await expect(
      readConsoleWebPushSubscriptionBody(source.request),
    ).rejects.toBeInstanceOf(ConsoleWebPushRequestBodyTooLargeError);
    expect(source.request.isPaused()).toBe(true);
    expect(source.bytesProduced()).toBeLessThan(131_072);
  });

  it('rejects when the client cuts the body mid-stream, instead of waiting forever', async () => {
    const request = new http.IncomingMessage(new Socket());
    const settled = readConsoleWebPushSubscriptionBody(request).then(
      () => 'resolved',
      (error: unknown) =>
        typeof error === 'object' && error !== null && 'code' in error
          ? error.code
          : undefined,
    );

    request.push('{"endpoint":');
    request.destroy();

    await expect(settled).resolves.toBe('ERR_STREAM_PREMATURE_CLOSE');
  });
});

describe('handleConsoleWebPushSubscriptionRequest with a streamed body', () => {
  it('answers 413 for an oversized body and stops reading it', async () => {
    const source = streamedRequest(1_048_576);
    const { input, statuses, store } = requestInput({});

    await handleConsoleWebPushSubscriptionRequest({
      ...input,
      request: source.request,
      readBody: readConsoleWebPushSubscriptionBody,
    });

    expect(statuses).toEqual([413]);
    expect(input.sendJson).toHaveBeenCalledWith(input.response, 413, {
      error: 'request body too large',
    });
    expect(store.list).not.toHaveBeenCalled();
    expect(source.bytesProduced()).toBeLessThan(131_072);
  });
});

describe('handleConsoleWebPushSubscriptionRequest with a body cut by the client', () => {
  it('logs a client disconnect and writes no 400 response', async () => {
    const infoSpy = jest
      .spyOn(console, 'info')
      .mockImplementation(() => undefined);
    const sendJson = jest.fn();
    const { store } = requestInput({});
    const handled = new Promise<void>((resolve, reject) => {
      const server = http.createServer((request, response) => {
        handleConsoleWebPushSubscriptionRequest({
          request,
          response,
          readBody: readConsoleWebPushSubscriptionBody,
          sendJson,
          store,
          dataDirectory: '/data',
          projectCodes: ['project'],
          readLists: jest.fn(() => ({ kind: 'ok', body: { revision: 1 } })),
        }).then(() => {
          response.destroy();
          server.close();
          resolve();
        }, reject);
      });
      server.listen(0, '127.0.0.1', () => {
        const address = server.address();
        if (address === null || typeof address === 'string') {
          reject(new Error('unexpected server address'));
          return;
        }
        const socket = createConnection(address.port, '127.0.0.1', () => {
          socket.write(
            [
              'POST /subscription HTTP/1.1',
              'Host: 127.0.0.1',
              'Content-Type: application/json',
              'Content-Length: 1000',
              '',
              '{"endpoint":',
            ].join('\r\n'),
          );
          setTimeout(() => socket.destroy(), 150);
        });
        socket.on('error', () => undefined);
      });
    });

    try {
      await handled;

      expect(sendJson).not.toHaveBeenCalled();
      expect(infoSpy).toHaveBeenCalledWith(
        expect.stringContaining('client disconnected'),
        '/subscription',
      );
    } finally {
      infoSpy.mockRestore();
    }
  });
});
