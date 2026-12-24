import { act, renderHook, waitFor } from '@testing-library/react';
import {
  resetAttachmentKindCacheForTests,
  useAttachmentKinds,
} from '../hooks/useAttachmentKinds';
import { renderMarkdownToSafeHtml } from './markdown';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';

const storeVideoKindFromPreviousPageLoad = async (): Promise<void> => {
  const fetcher = jest.fn(async () => ({
    ok: true,
    json: async () => ({ kind: 'video' }),
  }));
  global.fetch = fetcher as unknown as typeof fetch;
  const previousPage = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));
  await waitFor(() =>
    expect(previousPage.result.current.get(videoUrl)).toBe('video'),
  );
  previousPage.unmount();
};

describe('stored video first frame', () => {
  beforeEach(() => {
    resetAttachmentKindCacheForTests();
    localStorage.clear();
  });

  it('renders the stored video attachment before the kind request settles', async () => {
    await storeVideoKindFromPreviousPageLoad();
    resetAttachmentKindCacheForTests();
    const fetcher = jest.fn(() => new Promise<Response>(() => {}));
    global.fetch = fetcher as unknown as typeof fetch;
    const currentPage = renderHook(() =>
      useAttachmentKinds([videoUrl], itemUrl),
    );

    await act(async () => undefined);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const html = renderMarkdownToSafeHtml(
      videoUrl,
      undefined,
      0,
      { itemUrl, kinds: currentPage.result.current },
    );

    expect(html).toContain(
      `<video controls preload="metadata" src="/api/media?url=${encodeURIComponent(videoUrl)}&itemUrl=${encodeURIComponent(itemUrl)}"></video>`,
    );
    currentPage.unmount();
  });

  it('hydrates a stored video kind without waiting for a network response', async () => {
    await storeVideoKindFromPreviousPageLoad();
    resetAttachmentKindCacheForTests();
    const fetcher = jest.fn(() => new Promise<Response>(() => {}));
    global.fetch = fetcher as unknown as typeof fetch;
    const second = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));
    await act(async () => undefined);
    const storedKinds = second.result.current;
    const html = renderMarkdownToSafeHtml(videoUrl, undefined, 0, {
      itemUrl,
      kinds: storedKinds,
    });

    expect(html).toContain('<video');
    expect(html).toContain(`/api/media?url=${encodeURIComponent(videoUrl)}`);
    second.unmount();
  });
});
