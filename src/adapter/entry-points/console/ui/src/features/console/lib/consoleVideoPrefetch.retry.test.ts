import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';

const kindResponse = (): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => ({ kind: 'video' }),
  }) as unknown as Response;

const videoResponse = (status: number): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    headers: {
      get: (name: string): string | null =>
        name.toLowerCase() === 'content-type' ? 'video/mp4' : null,
    },
    body: {
      getReader: () => {
        let readCount = 0;
        return {
          read: async () => {
            readCount += 1;
            return readCount === 1
              ? { done: false, value: new Uint8Array([1]) }
              : { done: true, value: undefined };
          },
        };
      },
    },
  }) as unknown as Response;

const mediaCallCount = (fetchUrl: jest.Mock): number =>
  fetchUrl.mock.calls.filter(
    ([url]) => !String(url).startsWith('/api/attachment-kind'),
  ).length;

describe('prefetchAttachmentVideos retry timer', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(Math, 'random').mockReturnValue(0.5);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    resetAttachmentKindCacheForTests();
  });

  const createFetch = (responses: Response[]): jest.Mock => {
    const fetchUrl = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind')) return kindResponse();
      return responses.shift() ?? videoResponse(500);
    });
    return fetchUrl;
  };

  it('retries once after the backoff and cancels that timer on a successful new request', async () => {
    const fetchUrl = createFetch([videoResponse(500), videoResponse(200)]);
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
    expect(mediaCallCount(fetchUrl)).toBe(1);

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
    await jest.advanceTimersByTimeAsync(8000);

    expect(mediaCallCount(fetchUrl)).toBe(2);
  });

  it('keeps one timer for a video key', async () => {
    const fetchUrl = createFetch([
      videoResponse(500),
      videoResponse(500),
      videoResponse(200),
    ]);
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
    await jest.advanceTimersByTimeAsync(7999);
    expect(mediaCallCount(fetchUrl)).toBe(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(mediaCallCount(fetchUrl)).toBe(3);
  });

  it.each(['online', 'pageshow'] as const)(
    'runs a pending retry immediately on %s',
    async (eventName) => {
      const fetchUrl = createFetch([videoResponse(500), videoResponse(200)]);
      const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });

      await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
      window.dispatchEvent(new Event(eventName));
      await jest.advanceTimersByTimeAsync(0);

      expect(mediaCallCount(fetchUrl)).toBe(2);
    },
  );

  it('runs a pending retry immediately when the page becomes visible', async () => {
    const fetchUrl = createFetch([videoResponse(500), videoResponse(200)]);
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      value: 'visible',
    });

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
    window.dispatchEvent(new Event('visibilitychange'));
    await jest.advanceTimersByTimeAsync(0);

    expect(mediaCallCount(fetchUrl)).toBe(2);
  });

  it.each([
    ['size mismatch', videoResponse(200)],
    ['non-video response', videoResponse(200)],
  ])('logs and retries %s only on the timer', async (_name, response) => {
    const failed =
      _name === 'size mismatch'
        ? ({
            status: 200,
            headers: {
              get: (name: string): string | null =>
                name.toLowerCase() === 'content-type'
                  ? 'video/mp4'
                  : name.toLowerCase() === 'content-length'
                    ? '2'
                    : null,
            },
            body: {
              getReader: () => {
                let readCount = 0;
                return {
                  read: async () => {
                    readCount += 1;
                    return readCount === 1
                      ? { done: false, value: new Uint8Array([1]) }
                      : { done: true, value: undefined };
                  },
                };
              },
            },
          } as unknown as Response)
        : ({
            status: 200,
            headers: {
              get: () => 'text/html',
            },
            body: null,
          } as unknown as Response);
    const fetchUrl = createFetch([failed, response]);
    jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });

    await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate);
    await Promise.resolve();
    expect(mediaCallCount(fetchUrl)).toBe(1);
    await jest.advanceTimersByTimeAsync(8000);

    expect(mediaCallCount(fetchUrl)).toBe(2);
  });
});
