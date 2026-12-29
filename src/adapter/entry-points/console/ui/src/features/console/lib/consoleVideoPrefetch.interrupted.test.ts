import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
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
const SLICE_SECONDS = 0.25;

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
      const sliceBytes = Math.round(bytesPerSecond * SLICE_SECONDS);
      let interruptionsLeft = INTERRUPTIONS;
      let imagesPending = true;
      const violations: string[] = [];
      const requestStarts: number[] = [];
      const stored: Uint8Array[] = [];

      const whenImagesIdle = async (): Promise<void> => {
        if (!imagesPending) return;
        await flushMicrotasks();
        imagesPending = false;
      };

      const fetchUrl: ConsoleMediaFetch = jest.fn(
        async (
          url: string,
          signal?: AbortSignal,
          headers?: Record<string, string>,
        ) => {
          if (url.startsWith('/api/attachment-kind')) {
            return attachmentKindResponse(url);
          }
          if (imagesPending)
            violations.push(
              `media request at ${requestStarts.length} while images pending`,
            );
          const rangeStart =
            headers?.Range === undefined
              ? 0
              : Number(/^bytes=(\d+)-$/.exec(headers.Range)?.[1]);
          requestStarts.push(rangeStart);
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
                  if (position >= CONTENT_SIZE)
                    return { done: true, value: undefined };
                  if (
                    sliceCount === CHUNKS_BEFORE_INTERRUPTION &&
                    interruptionsLeft > 0
                  ) {
                    interruptionsLeft -= 1;
                    imagesPending = interruptionsLeft === INTERRUPTIONS - 2;
                    gate.beginForegroundMedia()();
                    throw abortError();
                  }
                  const end = Math.min(position + sliceBytes, CONTENT_SIZE);
                  const value = content.slice(position, end);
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
        whenImagesIdle,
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
});
