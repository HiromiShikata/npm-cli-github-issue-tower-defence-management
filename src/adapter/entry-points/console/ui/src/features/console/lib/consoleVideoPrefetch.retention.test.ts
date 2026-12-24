import {
  retainStoredVideo,
  takeRetainedStoredVideo,
} from './consoleVideoPrefetch';

describe('stored video retention', () => {
  let load: jest.SpyInstance<void, []>;

  beforeEach(() => {
    load = jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('retains at most eight videos and releases a dropped video', () => {
    const retainedVideos = Array.from({ length: 9 }, (_, index) =>
      retainStoredVideo(`/api/media/video-${index}`),
    );

    expect(retainedVideos[0]).toHaveAttribute('src', '/api/media/video-0');
    expect(retainedVideos[0]).toBeInstanceOf(HTMLVideoElement);
    expect(retainedVideos.slice(1).every((video) => video !== null)).toBe(true);
    expect(load).toHaveBeenCalledTimes(9);
    expect(retainedVideos[0]).not.toHaveAttribute('src');
    expect(load).toHaveBeenCalledTimes(10);
    expect(takeRetainedStoredVideo('/api/media/video-0')).toBeNull();
    expect(
      retainedVideos
        .slice(1)
        .map((_, index) =>
          takeRetainedStoredVideo(`/api/media/video-${index + 1}`),
        ),
    ).toEqual(retainedVideos.slice(1));
  });

  it('reuses one retained element for the same URL', () => {
    const proxyUrl = '/api/media/repeated-video';

    const firstVideo = retainStoredVideo(proxyUrl);
    const secondVideo = retainStoredVideo(proxyUrl);

    expect(secondVideo).toBe(firstVideo);
    expect(load).toHaveBeenCalledTimes(1);
    expect(takeRetainedStoredVideo(proxyUrl)).toBe(firstVideo);
    expect(takeRetainedStoredVideo(proxyUrl)).toBeNull();
  });
});
