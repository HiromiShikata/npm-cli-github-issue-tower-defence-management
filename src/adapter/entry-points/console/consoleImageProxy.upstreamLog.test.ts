import { type ImageFetcher, fetchProxiedImage } from './consoleImageProxy';

const imageUrl =
  'https://github.com/user-attachments/assets/media-1?token=secret-value';
const upstreamFailureCases = [
  { status: 404, label: 'not found' },
  { status: 401, label: 'unauthenticated' },
  { status: 403, label: 'forbidden' },
  { status: 415, label: 'unsupported media' },
  { status: 502, label: 'upstream failure' },
] as const;

describe('fetchProxiedImage upstream diagnostics', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test.each(upstreamFailureCases)(
    'logs the upstream $status status for a $label response',
    async ({ status }) => {
      const log = jest.spyOn(console, 'error').mockImplementation(() => {});
      const fetcher: ImageFetcher = async () => ({
        status,
        contentType: null,
        body: Buffer.alloc(0),
      });

      await fetchProxiedImage(imageUrl, 'github-token', fetcher);

      expect(log.mock.calls.flat().join(' ')).toContain(
        '[console-image-proxy]',
      );
      expect(log.mock.calls.flat().join(' ')).toContain(String(status));
      expect(log.mock.calls.flat().join(' ')).toMatch(
        new RegExp(`upstream status ${status}`),
      );
      expect(log.mock.calls.flat().join(' ')).toContain(
        'https://github.com/user-attachments/assets/media-1',
      );
      expect(log.mock.calls.flat().join(' ')).not.toContain('secret-value');
      expect(
        await fetchProxiedImage(imageUrl, 'github-token', fetcher),
      ).toEqual(expect.objectContaining({ statusCode: status }));
    },
  );

  test('logs a tagged fetch failure with its cause', async () => {
    const log = jest.spyOn(console, 'error').mockImplementation(() => {});
    const fetcher: ImageFetcher = async () => {
      throw new Error('connection reset');
    };

    await fetchProxiedImage(imageUrl, 'github-token', fetcher);

    expect(log.mock.calls.flat().join(' ')).toContain('[console-image-proxy]');
    expect(log.mock.calls.flat().join(' ')).toContain('connection reset');
  });

  test('ends a stalled upstream request with a gateway failure instead of hanging', async () => {
    jest.useFakeTimers();
    const fetcher: ImageFetcher = () => new Promise<never>(() => {});
    try {
      const resultPromise = fetchProxiedImage(
        imageUrl,
        'github-token',
        fetcher,
      );
      await jest.advanceTimersByTimeAsync(10000);
      const result = await resultPromise;

      expect(result).toEqual(expect.objectContaining({ ok: false }));
      if (result.ok) {
        throw new Error('expected a failed proxied image result');
      }
      expect([502, 504]).toContain(result.statusCode);
    } finally {
      jest.useRealTimers();
    }
  });
});
