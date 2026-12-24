import {
  retainStoredVideo,
  takeRetainedStoredVideo,
} from './consoleVideoPrefetch';

describe('stored video retention', () => {
  const retainedProxyUrls = new Set<string>();
  beforeEach(() => {
    jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    for (const proxyUrl of retainedProxyUrls) {
      takeRetainedStoredVideo(proxyUrl);
    }
    retainedProxyUrls.clear();
    jest.restoreAllMocks();
  });

  it('prepares and reuses a stored video element', () => {
    const proxyUrl = '/api/media/prepared-video';
    retainedProxyUrls.add(proxyUrl);

    const firstVideo = retainStoredVideo(proxyUrl);
    const secondVideo = retainStoredVideo(proxyUrl);

    expect(firstVideo).toBeInstanceOf(HTMLVideoElement);
    expect(firstVideo).toHaveAttribute('preload', 'auto');
    expect(firstVideo).toHaveAttribute('src', proxyUrl);
    expect(secondVideo).toBe(firstVideo);
  });

  it('drops the oldest video when retention reaches nine videos', () => {
    const proxyUrls = Array.from(
      { length: 9 },
      (_, index) => `/api/media/video-${index}`,
    );
    proxyUrls.forEach((proxyUrl) => {
      retainedProxyUrls.add(proxyUrl);
    });

    const retainedVideos = proxyUrls.map((proxyUrl) =>
      retainStoredVideo(proxyUrl),
    );

    expect(retainedVideos[0]).not.toHaveAttribute('src');
    expect(takeRetainedStoredVideo(proxyUrls[0])).toBeNull();

    for (const [index, proxyUrl] of proxyUrls.slice(1).entries()) {
      expect(takeRetainedStoredVideo(proxyUrl)).toBe(retainedVideos[index + 1]);
      expect(takeRetainedStoredVideo(proxyUrl)).toBeNull();
    }
  });

  it('keeps no more than eight videos when retained videos are ready', () => {
    jest
      .spyOn(HTMLMediaElement.prototype, 'readyState', 'get')
      .mockReturnValue(4);
    const proxyUrls = Array.from(
      { length: 9 },
      (_, index) => `/api/media/ready-video-${index}`,
    );
    proxyUrls.forEach((proxyUrl) => {
      retainedProxyUrls.add(proxyUrl);
    });

    const retainedVideos = proxyUrls.map((proxyUrl) =>
      retainStoredVideo(proxyUrl),
    );

    expect(retainedVideos[0]).not.toHaveAttribute('src');
    expect(takeRetainedStoredVideo(proxyUrls[0])).toBeNull();

    for (const [index, proxyUrl] of proxyUrls.slice(1).entries()) {
      expect(takeRetainedStoredVideo(proxyUrl)).toBe(retainedVideos[index + 1]);
      expect(takeRetainedStoredVideo(proxyUrl)).toBeNull();
    }
  });
});
