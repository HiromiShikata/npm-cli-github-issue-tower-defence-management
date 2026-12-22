import {
  createImagePrefetcher,
  extractProxyableImageUrlsFromMarkdown,
  hasStoredImageCopy,
} from './consoleImagePrefetch';
import { buildImageProxyUrl } from './imageProxy';

describe('console image prefetch Markdown work', () => {
  it('does not call String.indexOf again when extracting the same Markdown body twice', () => {
    const markdown =
      '```\n![inside](https://github.com/user-attachments/assets/code)\n```\n![outside](https://github.com/user-attachments/assets/visible)';
    const indexOf = jest.spyOn(String.prototype, 'indexOf');

    const first = extractProxyableImageUrlsFromMarkdown(markdown);
    const callsAfterFirstExtraction = indexOf.mock.calls.length;
    const second = extractProxyableImageUrlsFromMarkdown(markdown);

    expect(second).toEqual(first);
    expect(indexOf.mock.calls.length - callsAfterFirstExtraction).toBe(0);
  });

  it.each([
    {
      name: 'a backtick fence',
      markdown:
        '```markdown\n![inside](https://github.com/user-attachments/assets/code)\n```',
    },
    {
      name: 'a tilde fence',
      markdown:
        '~~~markdown\n<img src="https://github.com/user-attachments/assets/code">\n~~~',
    },
  ])('returns no image candidate from $name', ({ markdown }) => {
    expect(extractProxyableImageUrlsFromMarkdown(markdown)).toEqual([]);
  });

  it('does not fetch a stored image copy from the network again', async () => {
    const imageUrl = 'https://github.com/user-attachments/assets/stored';
    const itemUrl = 'https://github.com/Acme/Repo/issues/7';
    const fetchImage = jest.fn(() => Promise.resolve());
    const cache = { match: jest.fn(() => Promise.resolve({})) };
    (globalThis as typeof globalThis & { caches: CacheStorage }).caches = {
      open: jest.fn(() => Promise.resolve(cache)),
    } as unknown as CacheStorage;
    const prefetcher = createImagePrefetcher({
      concurrency: 1,
      buildProxyUrl: buildImageProxyUrl,
      fetchImage,
      hasStoredCopy: hasStoredImageCopy,
    });

    prefetcher.enqueue(itemUrl, [`![stored](${imageUrl})`]);
    for (let round = 0; round < 8; round += 1) await Promise.resolve();

    expect(fetchImage).not.toHaveBeenCalled();
    Reflect.deleteProperty(globalThis, 'caches');
  });
});
