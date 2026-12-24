import { render, waitFor } from '@testing-library/react';
import { buildAttachmentMediaUrl } from '../../lib/attachmentMedia';
import { retainStoredVideo } from '../../lib/consoleVideoPrefetch';
import { ConsoleMarkdownContent } from './ConsoleMarkdownContent';

describe('ConsoleMarkdownContent retained video', () => {
  let load: jest.SpyInstance<void, []>;

  beforeEach(() => {
    load = jest
      .spyOn(HTMLMediaElement.prototype, 'load')
      .mockImplementation(() => {});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('reuses a retained video with the rendered markdown video attributes', async () => {
    const attachmentUrl =
      'https://github.com/user-attachments/assets/video-file';
    const itemUrl = 'https://github.com/example/repository/issues/42';
    const proxyUrl = buildAttachmentMediaUrl(attachmentUrl, itemUrl);
    const retainedVideo = retainStoredVideo(proxyUrl);

    const { container } = render(
      <ConsoleMarkdownContent
        body={attachmentUrl}
        itemUrl={itemUrl}
        attachmentKinds={new Map([[attachmentUrl, 'video' as const]])}
      />,
    );

    await waitFor(() => {
      const displayedVideo = container.querySelector('video');
      expect(displayedVideo).toBe(retainedVideo);
      expect(displayedVideo).toHaveAttribute('controls');
      expect(displayedVideo).toHaveAttribute(
        'data-console-attachment-video',
      );
      expect(displayedVideo).toHaveAttribute('preload', 'metadata');
      expect(displayedVideo).toHaveAttribute('src', proxyUrl);
    });
    expect(load).toHaveBeenCalledTimes(1);
  });
});
