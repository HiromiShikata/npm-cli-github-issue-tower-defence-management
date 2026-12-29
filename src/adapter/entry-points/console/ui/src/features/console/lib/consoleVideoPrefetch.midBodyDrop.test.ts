import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const CONTENT_SIZE = 1000;
const RECEIVED_BEFORE_DROP = 400;

const content = Uint8Array.from(
  { length: CONTENT_SIZE },
  (_, index) => index % 251,
);

const streamOf = (reads: Array<Uint8Array | Error>) => {
  let position = 0;
  return {
    getReader: () => ({
      read: async (): Promise<
        { done: true; value: undefined } | { done: false; value: Uint8Array }
      > => {
        const next = reads[position];
        position += 1;
        if (next === undefined) return { done: true, value: undefined };
        if (next instanceof Error) throw next;
        return { done: false, value: next };
      },
    }),
  };
};

const mediaResponse = (
  status: number,
  headers: Record<string, string>,
  body: ReturnType<typeof streamOf>,
): Response =>
  ({
    ok: true,
    status,
    headers: {
      get: (name: string): string | null => headers[name.toLowerCase()] ?? null,
    },
    body,
  }) as unknown as Response;

const kindResponse = (): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => ({ kind: 'video' }),
  }) as unknown as Response;

describe('prefetchAttachmentVideos when the connection drops mid-body without a foreground request', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
    jest.restoreAllMocks();
  });

  it('resumes the video from the received byte and stores the complete video', async () => {
    const storeAssembledVideo = jest.fn(
      async (_cacheKey: string, _chunks: Uint8Array[], _type: string) =>
        undefined,
    );
    const mediaRequests: Array<Record<string, string> | undefined> = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (url: string, _signal, headers?: Record<string, string>) => {
        if (url.includes('/api/attachment-kind')) return kindResponse();
        mediaRequests.push(headers);
        if (mediaRequests.length === 1) {
          return mediaResponse(
            200,
            {
              'content-type': 'video/mp4',
              'content-length': `${CONTENT_SIZE}`,
            },
            streamOf([
              content.slice(0, RECEIVED_BEFORE_DROP),
              new Error('connection reset'),
            ]),
          );
        }
        return mediaResponse(
          206,
          {
            'content-type': 'video/mp4',
            'content-range': `bytes ${RECEIVED_BEFORE_DROP}-${CONTENT_SIZE - 1}/${CONTENT_SIZE}`,
          },
          streamOf([content.slice(RECEIVED_BEFORE_DROP)]),
        );
      },
    );

    await prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
      {
        whenImagesIdle: () => Promise.resolve(),
        isImagesIdle: () => true,
        storeAssembledVideo,
      },
    );

    expect(mediaRequests).toHaveLength(2);
    expect(mediaRequests[1]).toEqual({
      Range: `bytes=${RECEIVED_BEFORE_DROP}-`,
    });
    expect(storeAssembledVideo).toHaveBeenCalledTimes(1);
    const storedBytes = storeAssembledVideo.mock.calls[0]?.[1] ?? [];
    expect(
      storedBytes.reduce((total, chunk) => total + chunk.byteLength, 0),
    ).toBe(CONTENT_SIZE);
  });

  it('retries a resumed request that fails before any new byte and still stores the complete video', async () => {
    const storeAssembledVideo = jest.fn(
      async (_cacheKey: string, _chunks: Uint8Array[], _type: string) =>
        undefined,
    );
    const mediaRequests: Array<Record<string, string> | undefined> = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(
      async (url: string, _signal, headers?: Record<string, string>) => {
        if (url.includes('/api/attachment-kind')) return kindResponse();
        mediaRequests.push(headers);
        if (mediaRequests.length === 1) {
          return mediaResponse(
            200,
            {
              'content-type': 'video/mp4',
              'content-length': `${CONTENT_SIZE}`,
            },
            streamOf([
              content.slice(0, RECEIVED_BEFORE_DROP),
              new Error('connection reset'),
            ]),
          );
        }
        if (mediaRequests.length === 2) {
          throw new TypeError('request failed before any byte');
        }
        return mediaResponse(
          206,
          {
            'content-type': 'video/mp4',
            'content-range': `bytes ${RECEIVED_BEFORE_DROP}-${CONTENT_SIZE - 1}/${CONTENT_SIZE}`,
          },
          streamOf([content.slice(RECEIVED_BEFORE_DROP)]),
        );
      },
    );

    await prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      createConsoleRequestPriorityGate({ backgroundLimit: 1 }),
      {
        whenImagesIdle: () => Promise.resolve(),
        isImagesIdle: () => true,
        storeAssembledVideo,
      },
    );

    expect(mediaRequests).toHaveLength(3);
    expect(mediaRequests[2]).toEqual({
      Range: `bytes=${RECEIVED_BEFORE_DROP}-`,
    });
    expect(storeAssembledVideo).toHaveBeenCalledTimes(1);
    const storedBytes = storeAssembledVideo.mock.calls[0]?.[1] ?? [];
    expect(
      storedBytes.reduce((total, chunk) => total + chunk.byteLength, 0),
    ).toBe(CONTENT_SIZE);
  });
});
