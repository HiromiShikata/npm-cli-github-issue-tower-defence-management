import type { AttachmentKind } from './attachmentMedia';
import { renderMarkdownToSafeHtml } from './markdown';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';
const media = (kind: AttachmentKind) => ({
  itemUrl,
  kinds: new Map([[videoUrl, kind]]),
});

describe('renderMarkdownToSafeHtml attachment video handling', () => {
  it('preserves the current bare-link output without attachment context', () => {
    const html = renderMarkdownToSafeHtml(videoUrl);
    expect(html).toContain(`<a href="${videoUrl}"`);
    expect(html).not.toContain('<video');
  });

  it('replaces a bare video attachment with the exact media URL', () => {
    const html = renderMarkdownToSafeHtml(
      videoUrl,
      undefined,
      0,
      media('video'),
    );
    expect(html).toContain(
      `<video controls preload="metadata" src="/api/media?url=${encodeURIComponent(videoUrl)}&itemUrl=${encodeURIComponent(itemUrl)}"></video>`,
    );
  });

  it.each(['image', 'other'] as const)(
    'keeps a %s attachment as a link',
    (kind) => {
      expect(
        renderMarkdownToSafeHtml(videoUrl, undefined, 0, media(kind)),
      ).toContain(`<a href="${videoUrl}"`);
    },
  );

  it('keeps inline and markdown image attachments unchanged', () => {
    expect(
      renderMarkdownToSafeHtml(`see ${videoUrl}`, undefined, 0, media('video')),
    ).toContain(`<a href="${videoUrl}"`);
    expect(
      renderMarkdownToSafeHtml(
        `![alt](${videoUrl})`,
        undefined,
        0,
        media('video'),
      ),
    ).toContain('<img');
  });
});
