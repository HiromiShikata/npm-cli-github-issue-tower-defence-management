import { render } from '@testing-library/react';
import { buildAttachmentMediaUrl } from '../../lib/attachmentMedia';
import { recordConsoleOpenedItemVideo } from '../../lib/consoleOpenedItemVideoRecord';
import { ConsoleMarkdownContent } from './ConsoleMarkdownContent';

jest.mock('../../lib/consoleOpenedItemVideoRecord', () => ({
  recordConsoleOpenedItemVideo: jest.fn(),
}));

describe('ConsoleMarkdownContent opened item video', () => {
  it('records the first video source in a console detail body', () => {
    const itemUrl = 'https://github.com/example/repository/issues/42';
    const videoSource = 'https://github.com/user-attachments/assets/video-file';
    const rendered = render(
      <div className="console-detail-body">
        <ConsoleMarkdownContent
          body={videoSource}
          itemUrl={itemUrl}
          attachmentKinds={new Map([[videoSource, 'video' as const]])}
        />
      </div>,
    );

    expect(recordConsoleOpenedItemVideo).toHaveBeenCalledWith(
      window.localStorage,
      window.location.pathname + window.location.hash,
      buildAttachmentMediaUrl(videoSource, itemUrl),
    );
    expect(rendered.container.querySelector('video')).not.toBeNull();
  });
});
