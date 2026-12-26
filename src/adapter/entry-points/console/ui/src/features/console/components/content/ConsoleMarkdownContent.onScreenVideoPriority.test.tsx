import { fireEvent, render } from '@testing-library/react';
import { buildAttachmentMediaUrl } from '../../lib/attachmentMedia';
import { sharedConsoleRequestPriorityGate } from '../../lib/consoleRequestPriorityGate';
import {
  retainStoredVideo,
  takeRetainedStoredVideo,
} from '../../lib/consoleVideoPrefetch';
import { ConsoleMarkdownContent } from './ConsoleMarkdownContent';
import { ConsoleMarkdownImage } from './ConsoleMarkdownImage';

const itemUrl = 'https://github.com/example/repository/issues/42';
const videoSources = Array.from(
  { length: 9 },
  (_, index) => `https://github.com/user-attachments/assets/video-${index}`,
);

const renderVideos = (body: string) =>
  render(
    <ConsoleMarkdownContent
      body={body}
      itemUrl={itemUrl}
      attachmentKinds={
        new Map(videoSources.map((source) => [source, 'video' as const]))
      }
    />,
  );

describe('console markdown content on-screen video priority', () => {
  beforeEach(() => {
    jest.spyOn(HTMLMediaElement.prototype, 'load').mockImplementation(() => {});
  });

  afterEach(() => {
    for (const source of videoSources) {
      takeRetainedStoredVideo(buildAttachmentMediaUrl(source, itemUrl));
    }
    jest.restoreAllMocks();
  });

  it('mounted videos hold background work until every video loads or errors', () => {
    const rendered = renderVideos(
      videoSources
        .map(
          (source) =>
            `<video src="${buildAttachmentMediaUrl(source, itemUrl)}" controls></video>`,
        )
        .join('\n'),
    );
    const videos = Array.from(rendered.container.querySelectorAll('video'));
    expect(videos).toHaveLength(videoSources.length);
    const firstRelease = sharedConsoleRequestPriorityGate.tryStartBackground();
    try {
      expect(firstRelease).toBeNull();
      for (const video of videos.slice(0, -1)) {
        fireEvent.loadedData(video);
      }
      expect(sharedConsoleRequestPriorityGate.tryStartBackground()).toBeNull();
      fireEvent.error(videos[videos.length - 1] as HTMLVideoElement);
      const release = sharedConsoleRequestPriorityGate.tryStartBackground();
      expect(release).not.toBeNull();
      release?.();
    } finally {
      firstRelease?.();
    }
  });

  it('a complete image releases its foreground media hold', () => {
    const complete = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      'complete',
    );
    const naturalWidth = Object.getOwnPropertyDescriptor(
      HTMLImageElement.prototype,
      'naturalWidth',
    );
    Object.defineProperty(HTMLImageElement.prototype, 'complete', {
      configurable: true,
      value: true,
    });
    Object.defineProperty(HTMLImageElement.prototype, 'naturalWidth', {
      configurable: true,
      value: 640,
    });
    try {
      render(
        <ConsoleMarkdownImage
          src="https://example.com/image.png"
          alt="image"
          width={null}
          height={null}
        />,
      );
      const release = sharedConsoleRequestPriorityGate.tryStartBackground();
      expect(release).not.toBeNull();
      release?.();
    } finally {
      if (complete === undefined)
        delete (HTMLImageElement.prototype as { complete?: boolean }).complete;
      else
        Object.defineProperty(HTMLImageElement.prototype, 'complete', complete);
      if (naturalWidth === undefined)
        delete (HTMLImageElement.prototype as { naturalWidth?: number })
          .naturalWidth;
      else
        Object.defineProperty(
          HTMLImageElement.prototype,
          'naturalWidth',
          naturalWidth,
        );
    }
  });

  it('stored videos reuse warm elements across a body refresh', () => {
    const retained = videoSources.map((source) =>
      retainStoredVideo(buildAttachmentMediaUrl(source, itemUrl)),
    );
    const first = renderVideos(
      videoSources
        .map(
          (source) =>
            `<video src="${buildAttachmentMediaUrl(source, itemUrl)}" controls></video>`,
        )
        .join('\n'),
    );
    const firstVideos = Array.from(first.container.querySelectorAll('video'));
    expect(firstVideos).toHaveLength(videoSources.length);
    expect(firstVideos.every((video) => retained.includes(video))).toBe(true);
    first.rerender(
      <ConsoleMarkdownContent
        body={`${videoSources.map((source) => `<video src="${buildAttachmentMediaUrl(source, itemUrl)}" controls></video>`).join('\n')}\n\nrefreshed`}
        itemUrl={itemUrl}
        attachmentKinds={
          new Map(videoSources.map((source) => [source, 'video' as const]))
        }
      />,
    );
    expect(Array.from(first.container.querySelectorAll('video'))).toEqual(
      firstVideos,
    );
  });
});
