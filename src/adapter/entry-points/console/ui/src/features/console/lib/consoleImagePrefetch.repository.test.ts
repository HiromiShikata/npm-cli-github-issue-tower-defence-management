import { createImagePrefetcher } from './consoleImagePrefetch';

const repositoryOfItemUrl = (itemUrl: string): string =>
  new URL(itemUrl).pathname.split('/').slice(1, 3).join('/');

describe('createImagePrefetcher with a per-repository dedupe key', () => {
  const setup = () => {
    const fetched: string[] = [];
    const prefetcher = createImagePrefetcher({
      concurrency: 3,
      buildProxyUrl: (src, itemUrl) =>
        `/api/img?url=${encodeURIComponent(src)}&repo=${encodeURIComponent(repositoryOfItemUrl(itemUrl))}`,
      dedupeKeyOf: (src, itemUrl) => `${repositoryOfItemUrl(itemUrl)}|${src}`,
      fetchImage: async (proxyUrl) => {
        fetched.push(proxyUrl);
      },
    });
    return { prefetcher, fetched };
  };
  const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
  const shared = 'https://github.com/user-attachments/assets/shared';

  it('fetches an image shared by items of two repositories once per repository', async () => {
    const { prefetcher, fetched } = setup();
    prefetcher.enqueue('https://github.com/o/repo-a/issues/1', [
      `![s](${shared})`,
    ]);
    prefetcher.enqueue('https://github.com/o/repo-b/issues/2', [
      `![s](${shared})`,
    ]);
    await flush();
    expect(fetched).toHaveLength(2);
    expect(fetched.some((url) => url.includes('repo=o%2Frepo-a'))).toBe(true);
    expect(fetched.some((url) => url.includes('repo=o%2Frepo-b'))).toBe(true);
  });

  it('fetches an image shared by two items of the same repository once', async () => {
    const { prefetcher, fetched } = setup();
    prefetcher.enqueue('https://github.com/o/repo-a/issues/1', [
      `![s](${shared})`,
    ]);
    prefetcher.enqueue('https://github.com/o/repo-a/issues/2', [
      `![s](${shared})`,
    ]);
    await flush();
    expect(fetched).toHaveLength(1);
  });
});
