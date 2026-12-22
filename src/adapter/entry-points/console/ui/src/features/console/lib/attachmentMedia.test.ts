import {
  BARE_GITHUB_ATTACHMENT_URL_PATTERN,
  buildAttachmentKindUrl,
  buildAttachmentMediaUrl,
  collectBareAttachmentUrls,
} from './attachmentMedia';

const videoUrl = 'https://github.com/user-attachments/assets/video_1';
const itemUrl = 'https://github.com/example-owner/example-repo/issues/1';

describe('attachment media helpers', () => {
  it('matches only bare GitHub attachment URLs', () => {
    expect(BARE_GITHUB_ATTACHMENT_URL_PATTERN.test(videoUrl)).toBe(true);
    expect(BARE_GITHUB_ATTACHMENT_URL_PATTERN.test(`${videoUrl} `)).toBe(false);
    expect(
      BARE_GITHUB_ATTACHMENT_URL_PATTERN.test('https://example.com/x'),
    ).toBe(false);
  });

  it('collects distinct bare URLs in first-appearance order', () => {
    expect(
      collectBareAttachmentUrls(
        `sentence ${videoUrl}\n  ${videoUrl}\n${videoUrl}\nhttps://github.com/user-attachments/assets/image_1`,
      ),
    ).toEqual([videoUrl, 'https://github.com/user-attachments/assets/image_1']);
  });

  it('builds encoded kind and media request URLs', () => {
    expect(buildAttachmentKindUrl(videoUrl, itemUrl)).toBe(
      `/api/attachment-kind?url=${encodeURIComponent(videoUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
    );
    expect(buildAttachmentMediaUrl(videoUrl, itemUrl)).toBe(
      `/api/media?url=${encodeURIComponent(videoUrl)}&itemUrl=${encodeURIComponent(itemUrl)}`,
    );
  });
});
