import {
  ConsoleImageServerError,
  createImagePrefetcher,
} from './consoleImagePrefetch';
import { serverErrorRetryDelayMs } from './consoleServerErrorRetry';

const imageSource = 'https://github.com/user-attachments/assets/server-error';
const proxyUrl = `proxy:${imageSource}`;

describe('image prefetch server error retry', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('retries 5xx failures with exponential delays until the image is stored', async () => {
    const stored = new Map<string, string>();
    const fetchImage = jest.fn(async (requestedProxyUrl: string) => {
      if (fetchImage.mock.calls.length <= 3) {
        throw new ConsoleImageServerError('HTTP 502', 502);
      }
      stored.set(requestedProxyUrl, 'stored');
    });
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: () => proxyUrl,
      fetchImage,
    });

    prefetcher.enqueue('item', [`![image](${imageSource})`]);
    await jest.advanceTimersByTimeAsync(0);
    expect(fetchImage).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(999);
    expect(fetchImage).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchImage).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1999);
    expect(fetchImage).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchImage).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(3999);
    expect(fetchImage).toHaveBeenCalledTimes(3);
    await jest.advanceTimersByTimeAsync(1);
    expect(fetchImage).toHaveBeenCalledTimes(4);
    expect(stored.get(proxyUrl)).toBe('stored');
  });

  it('keeps retrying a 5xx image after twelve failures and does not retry a 404 image', async () => {
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImage = jest
      .fn()
      .mockRejectedValue(new ConsoleImageServerError('HTTP 502', 502));
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: () => proxyUrl,
      fetchImage,
    });

    prefetcher.enqueue('item', [`![image](${imageSource})`]);
    await jest.advanceTimersByTimeAsync(0);
    const elapsedMs = 60000 * 12;
    let expectedAttempts = 1;
    let elapsedRetryMs = 0;
    while (
      elapsedRetryMs + serverErrorRetryDelayMs(expectedAttempts) <=
      elapsedMs
    ) {
      elapsedRetryMs += serverErrorRetryDelayMs(expectedAttempts);
      expectedAttempts += 1;
    }
    await jest.advanceTimersByTimeAsync(elapsedMs);
    expect(fetchImage).toHaveBeenCalledTimes(expectedAttempts);

    const notFoundFetch = jest.fn().mockRejectedValue(new Error('HTTP 404'));
    const notFoundPrefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: () => 'proxy:not-found',
      fetchImage: notFoundFetch,
    });
    notFoundPrefetcher.enqueue('item', [
      '![image](https://github.com/user-attachments/assets/not-found)',
    ]);
    await jest.advanceTimersByTimeAsync(60000 * 12);
    expect(notFoundFetch).toHaveBeenCalledTimes(1);
    warning.mockRestore();
  });
});
