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
