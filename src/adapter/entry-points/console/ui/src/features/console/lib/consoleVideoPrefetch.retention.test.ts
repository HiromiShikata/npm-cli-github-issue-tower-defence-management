import {
  retainStoredVideo,
  takeRetainedStoredVideo,
} from './consoleVideoPrefetch';

describe('stored video retention', () => {
  const retainedProxyUrls = new Set<string>();
  beforeEach(() => {
    jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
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

  it('does not move a preview video that is already displayed', () => {
    const proxyUrl = '/api/media?url=preview-video';
    const preview = document.createElement('div');
    const video = document.createElement('video');
    video.src = proxyUrl;
    preview.append(video);
    document.body.append(preview);
    window.consoleOpenedItemStartedVideo = video;
    retainedProxyUrls.add(proxyUrl);

    const retainedVideo = retainStoredVideo(proxyUrl);

    expect(retainedVideo).toBe(video);
    expect(video.parentElement).toBe(preview);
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

  it('evicts another item before evicting a video of the item being warmed', () => {
    const firstItemUrl = encodeURIComponent(
      'https://github.com/example/repository/issues/1',
    );
    const secondItemUrl = encodeURIComponent(
      'https://github.com/example/repository/issues/2',
    );
    const firstItemProxyUrls = Array.from(
      { length: 8 },
      (_, index) => `/api/media?url=video-${index}&itemUrl=${firstItemUrl}`,
    );
    const secondItemProxyUrl = `/api/media?url=video-other&itemUrl=${secondItemUrl}`;
    firstItemProxyUrls.forEach((proxyUrl) => {
      retainedProxyUrls.add(proxyUrl);
    });
    retainedProxyUrls.add(secondItemProxyUrl);

    const firstItemVideos = firstItemProxyUrls.map((proxyUrl) =>
      retainStoredVideo(proxyUrl),
    );
    const secondItemVideo = retainStoredVideo(secondItemProxyUrl);

    expect(secondItemVideo).toHaveAttribute('src', secondItemProxyUrl);
    expect(firstItemVideos[0]).not.toHaveAttribute('src');
    expect(firstItemVideos.slice(1).some((video) => video.src === '')).toBe(
      false,
    );
  });
});
