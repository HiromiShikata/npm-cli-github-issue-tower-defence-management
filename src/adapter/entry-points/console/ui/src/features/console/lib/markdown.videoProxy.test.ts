import type { AttachmentKind } from './attachmentMedia';
import { renderMarkdownToSafeHtml } from './markdown';

const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';
const media = (url: string, kind: AttachmentKind) => ({
  itemUrl,
  kinds: new Map([[url, kind]]),
});

describe('markdown video attachment rendering', () => {
  it.each([
    'https://github.com/user-attachments/assets/video.mp4',
    'https://github.com/user-attachments/assets/video.mov',
    'https://github.com/user-attachments/assets/video.webm',
  ])(
    'renders a bare video attachment as a playable /api/img source: %s',
    (url) => {
      const html = renderMarkdownToSafeHtml(
        url,
        undefined,
        0,
        media(url, 'video'),
      );
      expect(html).toContain('<video controls');
      expect(html).toContain(`/api/img?url=${encodeURIComponent(url)}`);
    },
  );

  it('renders a GitHub user attachment as video only when the server classified it as video', () => {
    const url =
      'https://github.com/user-attachments/assets/123e4567-e89b-12d3-a456-426614174000';
    const html = renderMarkdownToSafeHtml(
      url,
      undefined,
      0,
      media(url, 'video'),
    );
    expect(html).toContain('<video controls');
    expect(html).toContain('/api/img');
  });
});
