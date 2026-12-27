import { renderHook, waitFor } from '@testing-library/react';
import { recordConsoleOpenedItemVideo } from '../lib/consoleOpenedItemVideoRecord';
import { useConsoleOpenedItemVideoRecord } from './useConsoleOpenedItemVideoRecord';

jest.mock('../lib/consoleOpenedItemVideoRecord', () => ({
  recordConsoleOpenedItemVideo: jest.fn(),
}));

describe('useConsoleOpenedItemVideoRecord', () => {
  const itemUrl = 'https://github.com/example/repository/issues/42';
  const otherItemUrl = 'https://github.com/example/repository/issues/43';
  const pageLocation = window.location.pathname + window.location.hash;

  const appendVideo = (source: string): HTMLVideoElement => {
    const video = document.createElement('video');
    video.src = source;
    document.querySelector('.console-detail-body')?.append(video);
    return video;
  };

  beforeEach(() => {
    document.body.innerHTML = '<div class="console-detail-body"></div>';
    jest.clearAllMocks();
  });

  it('records a matching video that is already present when mounted', async () => {
    const videoSource = `https://cdn.example/video.mp4?itemUrl=${encodeURIComponent(itemUrl)}`;
    appendVideo(videoSource);

    renderHook(() => useConsoleOpenedItemVideoRecord(itemUrl));

    await waitFor(() => {
      expect(recordConsoleOpenedItemVideo).toHaveBeenCalledWith(
        window.localStorage,
        pageLocation,
        videoSource,
      );
    });
  });

  it('records a matching video appended after mount', async () => {
    renderHook(() => useConsoleOpenedItemVideoRecord(itemUrl));
    const videoSource = `https://cdn.example/video.mp4?itemUrl=${encodeURIComponent(itemUrl)}`;
    appendVideo(videoSource);

    await waitFor(() => {
      expect(recordConsoleOpenedItemVideo).toHaveBeenCalledWith(
        window.localStorage,
        pageLocation,
        videoSource,
      );
    });
  });

  it('does not record a video for another item', async () => {
    renderHook(() => useConsoleOpenedItemVideoRecord(itemUrl));
    const otherVideoSource = `https://cdn.example/other.mp4?itemUrl=${encodeURIComponent(otherItemUrl)}`;
    appendVideo(otherVideoSource);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recordConsoleOpenedItemVideo).not.toHaveBeenCalled();
  });

  it('does not record a matching video outside the detail body', async () => {
    renderHook(() => useConsoleOpenedItemVideoRecord(itemUrl));
    const videoSource = `https://cdn.example/video.mp4?itemUrl=${encodeURIComponent(itemUrl)}`;
    const video = document.createElement('video');
    video.src = videoSource;
    document.body.append(video);

    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recordConsoleOpenedItemVideo).not.toHaveBeenCalled();
  });

  it('records each page location and source only once', async () => {
    const videoSource = `https://cdn.example/video.mp4?itemUrl=${encodeURIComponent(itemUrl)}`;
    const { unmount } = renderHook(() =>
      useConsoleOpenedItemVideoRecord(itemUrl),
    );

    appendVideo(videoSource);
    await waitFor(() => {
      expect(recordConsoleOpenedItemVideo).toHaveBeenCalledTimes(1);
    });

    appendVideo(videoSource);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recordConsoleOpenedItemVideo).toHaveBeenCalledTimes(1);

    unmount();
  });

  it('disconnects when unmounted or when the item changes', () => {
    const disconnect = jest.spyOn(MutationObserver.prototype, 'disconnect');
    const { rerender, unmount } = renderHook(
      ({ currentItemUrl }) => useConsoleOpenedItemVideoRecord(currentItemUrl),
      { initialProps: { currentItemUrl: itemUrl as string | null } },
    );

    rerender({ currentItemUrl: otherItemUrl });
    expect(disconnect).toHaveBeenCalledTimes(1);

    unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
    disconnect.mockRestore();
  });
});
