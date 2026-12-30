import { resetAttachmentKindCacheForTests } from '../hooks/useAttachmentKinds';
import { createConsoleRequestPriorityGate } from './consoleRequestPriorityGate';
import {
  type ConsoleMediaFetch,
  prefetchAttachmentVideos,
} from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';

const flushMicrotasks = async (): Promise<void> => {
  for (let step = 0; step < 50; step += 1) {
    await Promise.resolve();
  }
};

const fakeJsonResponse = (body: unknown): Response =>
  ({
    ok: true,
    status: 200,
    body: null,
    json: async () => body,
  }) as unknown as Response;

describe('prefetchAttachmentVideos waits for pending image prefetch', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
  });

  it('starts no video download while the image prefetch is still pending', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    let releaseImages: () => void = () => undefined;
    const imagesIdle = new Promise<void>((resolve) => {
      releaseImages = resolve;
    });
    const mediaRequests: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind')) {
        return fakeJsonResponse({ kind: 'video' });
      }
      mediaRequests.push(url);
      return fakeJsonResponse(null);
    });

    const prefetchPromise = prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
      { whenImagesIdle: () => imagesIdle },
    );
    await flushMicrotasks();

    expect(mediaRequests).toHaveLength(0);

    releaseImages();
    await prefetchPromise;

    expect(mediaRequests).toHaveLength(1);
  });
});

describe('prefetchAttachmentVideos re-checks pending images after the background slot is granted', () => {
  afterEach(() => {
    resetAttachmentKindCacheForTests();
  });

  it('starts no video download when images were queued while the video waited for its slot', async () => {
    const gate = createConsoleRequestPriorityGate({ backgroundLimit: 1 });
    const heldSlot = gate.tryStartBackground('speculative', 'detail');
    expect(heldSlot).not.toBeNull();
    const idle = { current: true, waiters: [] as Array<() => void> };
    const whenImagesIdle = (): Promise<void> =>
      idle.current
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            idle.waiters.push(resolve);
          });
    const mediaRequests: string[] = [];
    const fetchUrl: ConsoleMediaFetch = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind')) {
        return fakeJsonResponse({ kind: 'video' });
      }
      mediaRequests.push(url);
      return fakeJsonResponse(null);
    });

    const prefetchPromise = prefetchAttachmentVideos(
      itemUrl,
      [videoSource],
      fetchUrl,
      gate,
      {
        whenImagesIdle,
        isImagesIdle: () => idle.current,
      },
    );
    await flushMicrotasks();
    idle.current = false;
    heldSlot?.();
    await flushMicrotasks();

    expect(mediaRequests).toHaveLength(0);

    idle.current = true;
    for (const resolve of idle.waiters.splice(0)) resolve();
    await prefetchPromise;

    expect(mediaRequests).toHaveLength(1);
  });
});
