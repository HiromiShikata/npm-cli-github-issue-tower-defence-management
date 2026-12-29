import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import { createImagePrefetcher } from './consoleImagePrefetch';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const CONTENT_SIZE = 4 * 1024 * 1024;
const INTERRUPTIONS = 4;
const CHUNKS_BEFORE_INTERRUPTION = 6;
const SLICE_LATENCY_SECONDS = 0.25;

const content = Uint8Array.from(
  { length: CONTENT_SIZE },
  (_, index) => (index * 31) % 251,
);

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) {
    await Promise.resolve();
  }
};

const attachmentKindResponse = (url: string): Response => {
  const source = new URL(url, 'http://localhost').searchParams.get('url');
  return {
    ok: true,
    status: 200,
    body: null,
    json: async () => ({ kind: source === videoSource ? 'video' : 'image' }),
  } as unknown as Response;
};

const abortError = (): DOMException =>
  new DOMException('Aborted', 'AbortError');

describe('prefetchAttachmentVideos over a throttled link with repeated interruptions', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
    jest.restoreAllMocks();
  });

  it.each([
    { name: '280 KB/s', bytesPerSecond: 280 * 1024 },
    { name: '400 KB/s', bytesPerSecond: 400 * 1024 },
  ])(
    'completes the video at $name with every resume continuing at the received byte and no download while images are pending',
    async ({ bytesPerSecond }) => {
      const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
      const sliceBytes = Math.round(bytesPerSecond / 4);
      const images = createImagePrefetcher({
        concurrency: 1,
        buildProxyUrl: (src: string, url: string) => `${url}|${src}`,
        fetchImage: () => flushMicrotasks(),
      });
      images.enqueue(itemUrl, [
        '![first](https://github.com/user-attachments/assets/first)',
      ]);
      let interruptionsLeft = INTERRUPTIONS;
      const violations: string[] = [];
      const requestStarts: number[] = [];
      const stored: Uint8Array[] = [];
      let virtualSeconds = 0;

      const fetchUrl: ConsoleMediaFetch = jest.fn(
        async (
          url: string,
          signal?: AbortSignal,
          headers?: Record<string, string>,
        ) => {
          if (url.startsWith('/api/attachment-kind')) {
            return attachmentKindResponse(url);
          }
          if (!images.isIdle()) {
            violations.push(
              `media request at ${requestStarts.length} while images pending`,
            );
          }
          const rangeStart =
            headers?.Range === undefined
              ? 0
              : Number(/^bytes=(\d+)-$/.exec(headers.Range)?.[1]);
          requestStarts.push(rangeStart);
          virtualSeconds += SLICE_LATENCY_SECONDS;
          let position = rangeStart;
          let sliceCount = 0;
          return {
            ok: true,
            status: rangeStart === 0 ? 200 : 206,
            headers: {
              get: (name: string): string | null => {
                const key = name.toLowerCase();
                if (key === 'content-type') return 'video/mp4';
                if (key === 'content-length') return String(CONTENT_SIZE);
                if (key === 'content-range') {
                  return `bytes ${rangeStart}-${CONTENT_SIZE - 1}/${CONTENT_SIZE}`;
                }
                return null;
              },
            },
            body: {
              getReader: () => ({
                read: async () => {
                  if (signal?.aborted === true) throw abortError();
                  if (position >= CONTENT_SIZE) {
                    return { done: true, value: undefined };
                  }
                  if (
                    sliceCount === CHUNKS_BEFORE_INTERRUPTION &&
                    interruptionsLeft > 0
                  ) {
                    interruptionsLeft -= 1;
                    if (interruptionsLeft === INTERRUPTIONS - 2) {
                      images.enqueue(itemUrl, [
                        '![second](https://github.com/user-attachments/assets/second)',
                      ]);
                    }
                    gate.beginForegroundMedia()();
                    throw abortError();
                  }
                  const end = Math.min(position + sliceBytes, CONTENT_SIZE);
                  const value = content.slice(position, end);
                  virtualSeconds += value.byteLength / bytesPerSecond;
                  position = end;
                  sliceCount += 1;
                  return { done: false, value };
                },
                cancel: async (): Promise<void> => undefined,
              }),
            },
          } as unknown as Response;
        },
      );

      await prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl, gate, {
        whenImagesIdle: () => images.whenIdle(),
        isImagesIdle: () => images.isIdle(),
        storeAssembledVideo: async (_cacheKey, chunks) => {
          stored.push(...chunks);
        },
      });

      const perInterruption = CHUNKS_BEFORE_INTERRUPTION * sliceBytes;
      expect(violations).toEqual([]);
      expect(requestStarts).toEqual(
        Array.from(
          { length: INTERRUPTIONS + 1 },
          (_, index) => index * perInterruption,
        ),
      );
      expect(virtualSeconds).toBeCloseTo(
        (INTERRUPTIONS + 1) * SLICE_LATENCY_SECONDS +
          CONTENT_SIZE / bytesPerSecond,
        6,
      );
      const assembled = new Uint8Array(
        stored.reduce((sum, part) => sum + part.byteLength, 0),
      );
      let offset = 0;
      for (const part of stored) {
        assembled.set(part, offset);
        offset += part.byteLength;
      }
      expect(assembled.byteLength).toBe(CONTENT_SIZE);
      expect(assembled.every((byte, index) => byte === content[index])).toBe(
        true,
      );
    },
  );

  it('fetches the preferred item image before other queued images', async () => {
    const started: string[] = [];
    const images = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: (src: string, url: string) => `${url}|${src}`,
      fetchImage: async (proxyUrl: string) => {
        started.push(proxyUrl.split('|')[0]);
        await flushMicrotasks();
      },
    });
    images.setPreferredItemUrls([`${itemUrl}-preferred`]);
    images.enqueue(itemUrl, [
      '![first](https://github.com/user-attachments/assets/first)',
    ]);
    images.enqueue(itemUrl, [
      '![plain](https://github.com/user-attachments/assets/plain)',
    ]);
    images.enqueue(`${itemUrl}-preferred`, [
      '![preferred](https://github.com/user-attachments/assets/preferred)',
    ]);
    await images.whenIdle();

    expect(started).toEqual([itemUrl, `${itemUrl}-preferred`, itemUrl]);
  });
});
