import {
  COMMENT_OPERATION_PATH,
  ConsoleNetworkError,
  postConsoleComment,
} from './consoleApi';

const request = {
  pjcode: 'acme',
  url: 'https://github.com/o/r/issues/1',
  body: 'ok',
};

const responseBody = {
  ok: true,
  comment: {
    id: 5,
    author: 'bot',
    body: 'ok',
    createdAt: '2026-09-05T14:00:00.000Z',
  },
};

const mockFetchOnce = (body: unknown, ok = true): jest.Mock => {
  const fetchMock = jest.fn().mockResolvedValue({
    ok,
    status: ok ? 200 : 500,
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

describe('postConsoleComment browser online gate', () => {
  let originalFetch: typeof fetch;
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine',
    );
  });

  afterEach(() => {
    global.fetch = originalFetch;
    if (originalOnlineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnlineDescriptor);
    } else {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: true,
      });
    }
  });

  it.each([
    {
      name: 'rejects without fetching while navigator is offline',
      online: false,
      expectedResult: null,
      expectedError: ConsoleNetworkError,
      expectedFetchCalls: 0,
    },
    {
      name: 'posts and parses the result while navigator is online',
      online: true,
      expectedResult: {
        posted: true,
        comment: responseBody.comment,
      },
      expectedError: null,
      expectedFetchCalls: 1,
    },
  ])(
    '$name',
    async ({ online, expectedResult, expectedError, expectedFetchCalls }) => {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: online,
      });
      const fetchMock = mockFetchOnce(responseBody);

      if (expectedError) {
        await expect(postConsoleComment(request)).rejects.toBeInstanceOf(
          expectedError,
        );
      } else {
        await expect(postConsoleComment(request)).resolves.toEqual(
          expectedResult,
        );
      }
      expect(fetchMock).toHaveBeenCalledTimes(expectedFetchCalls);
      if (online) {
        expect(fetchMock).toHaveBeenCalledWith(COMMENT_OPERATION_PATH, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(request),
        });
      }
    },
  );
});
