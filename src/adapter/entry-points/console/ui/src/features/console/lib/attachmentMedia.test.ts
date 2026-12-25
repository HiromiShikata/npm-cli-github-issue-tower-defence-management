import {
  BARE_GITHUB_ATTACHMENT_URL_PATTERN,
  buildAttachmentKindUrl,
  buildAttachmentMediaUrl,
  collectBareAttachmentUrls,
  readStoredVideoAttachmentKind,
  storedMediaCacheKeyOf,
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

describe('readStoredVideoAttachmentKind', () => {
  it.each([
    {
      name: 'returns video for a stored video response',
      itemUrl,
      contentType: 'video/mp4',
      storeEntry: true,
      expected: 'video',
    },
    {
      name: 'returns undefined for a stored non-video response',
      itemUrl,
      contentType: 'image/png',
      storeEntry: true,
      expected: undefined,
    },
    {
      name: 'returns undefined when no response is stored',
      itemUrl,
      contentType: 'video/mp4',
      storeEntry: false,
      expected: undefined,
    },
    {
      name: 'returns undefined when the item URL has no repository',
      itemUrl: 'https://example.com/items/1',
      contentType: 'video/mp4',
      storeEntry: true,
      expected: undefined,
    },
  ])('$name', async ({ itemUrl, contentType, storeEntry, expected }) => {
    const entries = new Map<string, Response>();
    const cache = {
      match: async (key: string) => entries.get(key),
    };
    const cacheStorage = {
      open: async () => cache,
    } as unknown as Pick<CacheStorage, 'open'>;
    const proxyUrl = buildAttachmentMediaUrl(videoUrl, itemUrl);
    const cacheKey = storedMediaCacheKeyOf(proxyUrl);
    if (storeEntry && cacheKey !== null) {
      entries.set(cacheKey, {
        headers: { get: () => contentType },
      } as unknown as Response);
    }

    await expect(
      readStoredVideoAttachmentKind(videoUrl, itemUrl, cacheStorage),
    ).resolves.toBe(expected);
  });
});
