import {
  COMMENT_OPERATION_PATH,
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

describe('postConsoleComment with navigator.onLine false', () => {
  let originalFetch: typeof fetch;
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(() => {
    originalFetch = global.fetch;
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine',
    );
    Object.defineProperty(navigator, 'onLine', {
      configurable: true,
      value: false,
    });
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

  it('posts and parses a successful response', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => responseBody,
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(postConsoleComment(request)).resolves.toEqual({
      posted: true,
      comment: responseBody.comment,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(COMMENT_OPERATION_PATH, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    });
  });

  it('returns a failed outcome from the server response', async () => {
    const fetchMock = jest.fn().mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => JSON.stringify({ error: 'server failure' }),
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    await expect(postConsoleComment(request)).resolves.toEqual({
      posted: false,
      error: 'server failure',
      rateLimitResetAt: null,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
