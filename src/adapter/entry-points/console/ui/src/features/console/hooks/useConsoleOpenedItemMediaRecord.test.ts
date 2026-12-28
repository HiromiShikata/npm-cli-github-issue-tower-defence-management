import { renderHook, waitFor } from '@testing-library/react';
import { CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID } from '../lib/consoleOpenedItemMediaPreview';
import { recordConsoleOpenedItemMedia } from '../lib/consoleOpenedItemMediaRecord';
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
    rectangle = {
      left: 12,
      top: 24,
      width: 320,
      height: 180,
    },
  ) => {
    const media = document.createElement(tagName);
    media.src = source;
    jest.spyOn(media, 'getBoundingClientRect').mockReturnValue({
      ...rectangle,
      right: rectangle.left + rectangle.width,
      bottom: rectangle.top + rectangle.height,
      x: rectangle.left,
      y: rectangle.top,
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
              visibleInset: { top: 0, right: 0, bottom: 0, left: 0 },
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
    jest.mocked(media.getBoundingClientRect).mockReturnValue({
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

  it('records the visible inset from a clipped ancestor', async () => {
    const detailBody = document.querySelector<HTMLElement>(
      '.console-detail-body',
    );
    expect(detailBody).not.toBeNull();
    if (detailBody === null) {
      throw new Error('console detail body not found');
    }
    detailBody.style.overflow = 'auto';
    jest.spyOn(detailBody, 'getBoundingClientRect').mockReturnValue({
      left: 50,
      top: 40,
      width: 200,
      height: 100,
      right: 250,
      bottom: 140,
      x: 50,
      y: 40,
      toJSON: () => ({}),
    });
    renderHook(() => useConsoleOpenedItemMediaRecord(itemUrl));
    const source = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    appendMedia('video', source, detailBody);
    await waitFor(() =>
      expect(recordConsoleOpenedItemMedia).toHaveBeenCalledWith(
        window.localStorage,
        expect.objectContaining({
          media: [
            expect.objectContaining({
              left: 12,
              top: 24,
              width: 320,
              height: 180,
              visibleInset: { top: 16, right: 82, bottom: 64, left: 38 },
            }),
          ],
        }),
      ),
    );
  });

  it('records the visible inset from the viewport', async () => {
    renderHook(() => useConsoleOpenedItemMediaRecord(itemUrl));
    const source = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    appendMedia('video', source, document.querySelector('.console-comment'), {
      left: -12,
      top: -8,
      width: 100,
      height: 60,
    });
    await waitFor(() =>
      expect(recordConsoleOpenedItemMedia).toHaveBeenCalledWith(
        window.localStorage,
        expect.objectContaining({
          media: [
            expect.objectContaining({
              visibleInset: { top: 8, right: 0, bottom: 0, left: 12 },
            }),
          ],
        }),
      ),
    );
  });

  it('records fully hidden media with an inset covering its rectangle', async () => {
    const detailBody = document.querySelector<HTMLElement>(
      '.console-detail-body',
    );
    expect(detailBody).not.toBeNull();
    if (detailBody === null) {
      throw new Error('console detail body not found');
    }
    detailBody.style.overflow = 'auto';
    jest.spyOn(detailBody, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: 320,
      height: 100,
      right: 320,
      bottom: 100,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    renderHook(() => useConsoleOpenedItemMediaRecord(itemUrl));
    const source = `/api/media?url=video&itemUrl=${encodeURIComponent(itemUrl)}`;
    appendMedia('video', source, detailBody, {
      left: 0,
      top: 200,
      width: 320,
      height: 180,
    });
    await waitFor(() =>
      expect(recordConsoleOpenedItemMedia).toHaveBeenCalledWith(
        window.localStorage,
        expect.objectContaining({
          media: [
            expect.objectContaining({
              visibleInset: { top: 0, right: 0, bottom: 180, left: 0 },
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
