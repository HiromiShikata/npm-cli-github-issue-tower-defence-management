import { waitFor } from '@testing-library/react';
import { recordClientDiagnostic } from './clientDiagnostics';
import { recordVideoShownWhenLoaded } from './consoleVideoPrefetch';

jest.mock('./clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
}));

const proxySrc =
  '/api/media?url=https%3A%2F%2Fgithub.com%2Fuser-attachments%2Fassets%2Fclip-1&itemUrl=https%3A%2F%2Fgithub.com%2Fowner%2Frepo%2Fissues%2F1';

describe('recordVideoShownWhenLoaded', () => {
  const recorded = recordClientDiagnostic as jest.Mock;

  afterEach(() => {
    recorded.mockReset();
  });

  it('records a media_shown event for a video once its first frame data loads', async () => {
    const video = document.createElement('video');
    video.setAttribute('src', proxySrc);

    recordVideoShownWhenLoaded(video);
    video.dispatchEvent(new Event('loadeddata'));

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recorded).toHaveBeenCalledTimes(1);
    expect(recorded.mock.calls[0][0]).toMatchObject({
      type: 'media_shown',
      mediaKind: 'video',
      cacheHit: false,
    });
  });

  it('records nothing for a video element without a source', () => {
    const video = document.createElement('video');

    recordVideoShownWhenLoaded(video);
    video.dispatchEvent(new Event('loadeddata'));

    expect(recorded).not.toHaveBeenCalled();
  });

  it('records a cache hit for a video whose device copy is already stored', async () => {
    Object.defineProperty(globalThis, 'caches', {
      configurable: true,
      value: {
        open: async () => ({ match: async () => new Response('video') }),
      },
    });
    const video = document.createElement('video');
    video.setAttribute('src', proxySrc);

    recordVideoShownWhenLoaded(video);
    video.dispatchEvent(new Event('loadeddata'));

    await waitFor(() => {
      expect(recorded).toHaveBeenCalledTimes(1);
    });
    expect(recorded.mock.calls[0][0]).toMatchObject({
      type: 'media_shown',
      mediaKind: 'video',
      cacheHit: true,
      elapsedMs: expect.any(Number),
    });
  });
});
