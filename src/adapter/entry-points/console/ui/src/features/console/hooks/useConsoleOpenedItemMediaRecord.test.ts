import { renderHook, waitFor } from '@testing-library/react';
import { recordConsoleOpenedItemMedia } from '../lib/consoleOpenedItemMediaRecord';
import { CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID } from '../lib/consoleOpenedItemMediaPreview';
import { useConsoleOpenedItemMediaRecord } from './useConsoleOpenedItemMediaRecord';

jest.mock('../lib/consoleOpenedItemMediaRecord', () => ({
  recordConsoleOpenedItemMedia: jest.fn(),
}));

describe('useConsoleOpenedItemMediaRecord', () => {
  const itemUrl = 'https://github.com/example/repository/issues/42';
  const otherItemUrl = 'https://github.com/example/repository/issues/43';

  const appendMedia = (
    tagName: 'video' | 'img',
    source: string,
    parent = document.querySelector('.console-detail-body'),
  ) => {
    const media = document.createElement(tagName);
    media.src = source;
    jest
      .spyOn(media, 'getBoundingClientRect')
      .mockReturnValue({
        left: 12,
        top: 24,
        width: 320,
        height: 180,
        right: 332,
        bottom: 204,
        x: 12,
        y: 24,
        toJSON: () => ({}),
      });
    parent?.append(media);
    return media;
  };

  beforeEach(() => {
    document.body.innerHTML = `<div class="console-detail-body"><div id="${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID}"><video src="/api/media?url=preview"></video></div></div><div class="console-comment"></div>`;
    jest.clearAllMocks();
  });

  it('records matching proxied videos and images with document rectangles', async () => {
    const videoSource = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    const imageSource = `/api/img?url=image&itemUrl=${encodeURIComponent(itemUrl)}`;
    renderHook(() => useConsoleOpenedItemMediaRecord(itemUrl));
    appendMedia('video', videoSource);
    appendMedia('img', imageSource, document.querySelector('.console-comment'));
    await waitFor(() =>
      expect(recordConsoleOpenedItemMedia).toHaveBeenCalledWith(
        window.localStorage,
        expect.objectContaining({
          media: expect.arrayContaining([
            expect.objectContaining({
              kind: 'video',
              source: videoSource,
              left: 12,
              top: 24,
              width: 320,
              height: 180,
            }),
            expect.objectContaining({ kind: 'image', source: imageSource }),
          ]),
        }),
      ),
    );
  });

  it('records media loaded or resized after mounting', async () => {
    renderHook(() => useConsoleOpenedItemMediaRecord(itemUrl));
    const videoSource = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    const media = appendMedia('video', videoSource);
    await waitFor(() =>
      expect(recordConsoleOpenedItemMedia).toHaveBeenCalled(),
    );
    jest
      .mocked(media.getBoundingClientRect)
      .mockReturnValue({
        left: 20,
        top: 30,
        width: 400,
        height: 220,
        right: 420,
        bottom: 250,
        x: 20,
        y: 30,
        toJSON: () => ({}),
      });
    media.dispatchEvent(new Event('load'));
    await waitFor(() =>
      expect(recordConsoleOpenedItemMedia).toHaveBeenCalledWith(
        window.localStorage,
        expect.objectContaining({
          media: [
            expect.objectContaining({
              left: 20,
              top: 30,
              width: 400,
              height: 220,
            }),
          ],
        }),
      ),
    );
  });

  it.each([
    [
      `/api/media?url=other&itemUrl=${encodeURIComponent(otherItemUrl)}`,
      'other item',
    ],
    ['https://cdn.example/video.mp4', 'non-proxied video'],
    [
      `/api/img?url=preview&itemUrl=${encodeURIComponent(itemUrl)}`,
      'preview source',
    ],
  ])('ignores %s', async (source, _name) => {
    renderHook(() => useConsoleOpenedItemMediaRecord(itemUrl));
    appendMedia(
      source.includes('/api/img') ? 'img' : 'video',
      source,
      source.includes('preview')
        ? document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID)
        : undefined,
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(recordConsoleOpenedItemMedia).not.toHaveBeenCalled();
  });

  it('disconnects when unmounted or when the item changes', () => {
    const disconnect = jest.spyOn(MutationObserver.prototype, 'disconnect');
    const { rerender, unmount } = renderHook(
      ({ currentItemUrl }) => useConsoleOpenedItemMediaRecord(currentItemUrl),
      { initialProps: { currentItemUrl: itemUrl as string | null } },
    );
    rerender({ currentItemUrl: otherItemUrl });
    expect(disconnect).toHaveBeenCalledTimes(1);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
    disconnect.mockRestore();
  });
});
