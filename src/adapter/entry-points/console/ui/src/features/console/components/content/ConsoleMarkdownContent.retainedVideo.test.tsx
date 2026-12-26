import { render, waitFor } from '@testing-library/react';
import { buildAttachmentMediaUrl } from '../../lib/attachmentMedia';
import {
  retainStoredVideo,
  takeRetainedStoredVideo,
} from '../../lib/consoleVideoPrefetch';
import { ConsoleMarkdownContent } from './ConsoleMarkdownContent';

describe('ConsoleMarkdownContent retained video', () => {
  const attachmentUrl = 'https://github.com/user-attachments/assets/video-file';
  const itemUrl = 'https://github.com/example/repository/issues/42';
  const proxyUrl = buildAttachmentMediaUrl(attachmentUrl, itemUrl);
  const attachmentKinds = new Map([[attachmentUrl, 'video' as const]]);

  beforeEach(() => {
    jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(() => {
    takeRetainedStoredVideo(proxyUrl);
    jest.restoreAllMocks();
  });

  const renderVideo = async () => {
    const rendered = render(
      <ConsoleMarkdownContent
        body={attachmentUrl}
        itemUrl={itemUrl}
        attachmentKinds={attachmentKinds}
      />,
    );
    await waitFor(() => {
      expect(rendered.container.querySelector('video')).not.toBeNull();
    });
    return rendered;
  };

  it('uses the prepared video with exactly the normally rendered attributes', async () => {
    const normalRender = await renderVideo();
    const normalVideo = normalRender.container.querySelector('video');
    expect(normalVideo).not.toBeNull();
    const normalAttributes = new Set(
      Array.from(
        normalVideo?.attributes ?? [],
        ({ name, value }) => `${name}=${value}`,
      ),
    );
    const normalPreload = normalVideo?.getAttribute('preload');
    normalRender.unmount();

    const preparedVideo = retainStoredVideo(proxyUrl);
    const retainedRender = await renderVideo();
    const displayedVideo = retainedRender.container.querySelector('video');

    expect(displayedVideo).toBe(preparedVideo);
    expect(
      new Set(
        Array.from(
          displayedVideo?.attributes ?? [],
          ({ name, value }) => `${name}=${value}`,
        ),
      ),
    ).toEqual(normalAttributes);
    expect(displayedVideo?.getAttribute('preload')).toBe(normalPreload);
  });

  it('adds only the retained video when the markdown is rendered', async () => {
    const retainedVideo = retainStoredVideo(proxyUrl);
    const addedVideos: HTMLVideoElement[] = [];
    const createElement = jest.spyOn(document, 'createElement');
    const root = document.createElement('div');
    document.body.append(root);
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        mutation.addedNodes.forEach((node) => {
          if (node instanceof HTMLVideoElement) addedVideos.push(node);
        });
      });
    });
    observer.observe(root, { childList: true, subtree: true });
    const rendered = render(
      <ConsoleMarkdownContent
        body={attachmentUrl}
        itemUrl={itemUrl}
        attachmentKinds={attachmentKinds}
      />,
      { container: root },
    );

    await waitFor(() =>
      expect(rendered.container.querySelector('video')).toBe(retainedVideo),
    );
    observer.disconnect();

    expect(addedVideos).toEqual([retainedVideo]);
    expect(
      createElement.mock.calls.filter(([tagName]) => tagName === 'video'),
    ).toHaveLength(0);
    expect(
      rendered.container.querySelectorAll(`video[src="${proxyUrl}"]`),
    ).toHaveLength(1);
    rendered.unmount();
    root.remove();
    createElement.mockRestore();
  });
});
