import { act, renderHook, waitFor } from '@testing-library/react';
import * as ReactModule from 'react';
import {
  resetAttachmentKindCacheForTests,
  useAttachmentKinds,
} from '../hooks/useAttachmentKinds';
import { renderMarkdownToSafeHtml } from './markdown';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';

describe('stored video first frame', () => {
  beforeEach(() => {
    resetAttachmentKindCacheForTests();
    localStorage.clear();
  });

  it('renders the stored video attachment before the kind request settles', async () => {
    const fetcher = jest.fn(() => new Promise<Response>(() => {}));
    global.fetch = fetcher as unknown as typeof fetch;
    const first = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));

    await act(async () => undefined);
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    const html = renderMarkdownToSafeHtml(
      videoUrl,
      undefined,
      0,
      { itemUrl, kinds: new Map([[videoUrl, 'video']]) },
    );

    expect(html).toContain(
      `<video controls preload="metadata" src="/api/media?url=${encodeURIComponent(videoUrl)}&itemUrl=${encodeURIComponent(itemUrl)}"></video>`,
    );
    first.unmount();
  });

  it('hydrates a stored video kind without waiting for a network response', async () => {
    const fetcher = jest.fn(() => new Promise<Response>(() => {}));
    global.fetch = fetcher as unknown as typeof fetch;
    const first = renderHook(() => useAttachmentKinds([videoUrl], itemUrl));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(1));
    first.unmount();

    jest.resetModules();
    jest.doMock('react', () => ReactModule);
    const reloadedModule =
      require('../hooks/useAttachmentKinds') as typeof import('../hooks/useAttachmentKinds');
    const secondFetcher = jest.fn(() => new Promise<Response>(() => {}));
    global.fetch = secondFetcher as unknown as typeof fetch;
    const second = renderHook(() =>
      reloadedModule.useAttachmentKinds([videoUrl], itemUrl),
    );

    const storedKinds = second.result.current;
    const html = renderMarkdownToSafeHtml(videoUrl, undefined, 0, {
      itemUrl,
      kinds: storedKinds,
    });

    expect(html).toContain('<video');
    expect(html).toContain(`/api/media?url=${encodeURIComponent(videoUrl)}`);
    expect(secondFetcher).not.toHaveBeenCalled();
    second.unmount();
    jest.dontMock('react');
  });
});
