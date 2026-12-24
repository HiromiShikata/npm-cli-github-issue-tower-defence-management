import { prefetchAttachmentVideos } from './consoleVideoPrefetch';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoSource = 'https://github.com/user-attachments/assets/clip-1';
const commentVideoSource =
  'https://github.com/user-attachments/assets/comment-clip-1';
const imageSource = 'https://github.com/user-attachments/assets/diagram-1';

const fakeResponse = (body: unknown, status = 200): Response =>
  ({
    ok: status >= 200 && status < 300,
    status,
    body: null,
    json: async () => body,
  }) as unknown as Response;

const kindResponse = (kind: string): Response => fakeResponse({ kind });

describe('prefetchAttachmentVideos', () => {
  it('fetches the full media of every video attachment and nothing else', async () => {
    const requested: string[] = [];
    const fetchUrl = jest.fn(async (url: string) => {
      requested.push(url);
      if (url.startsWith('/api/attachment-kind')) {
        const source = new URL(url, 'http://localhost').searchParams.get('url');
        return kindResponse(
          source === videoSource || source === commentVideoSource
            ? 'video'
            : 'image',
        );
      }
      return fakeResponse(null);
    });

    await prefetchAttachmentVideos(
      itemUrl,
      [imageSource, videoSource, commentVideoSource],
      fetchUrl,
    );

    const mediaRequests = requested.filter((url) =>
      url.startsWith('/api/media?'),
    );
    expect(mediaRequests).toHaveLength(2);
    expect(mediaRequests[0]).toContain(encodeURIComponent(videoSource));
    expect(mediaRequests[1]).toContain(encodeURIComponent(commentVideoSource));
    expect(mediaRequests.join('\n')).not.toContain(
      encodeURIComponent(imageSource),
    );
    expect(fetchUrl).toHaveBeenCalledTimes(5);
  });

  it('keeps going after a failed attachment kind lookup', async () => {
    const fetchUrl = jest.fn(async (url: string) => {
      if (url.startsWith('/api/attachment-kind')) {
        throw new TypeError('network down');
      }
      return fakeResponse(null);
    });

    await expect(
      prefetchAttachmentVideos(itemUrl, [videoSource], fetchUrl),
    ).resolves.toBeUndefined();
  });
});
