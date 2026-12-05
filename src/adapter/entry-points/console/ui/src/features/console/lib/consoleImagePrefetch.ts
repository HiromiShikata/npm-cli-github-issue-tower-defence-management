import { buildImageProxyUrl, isProxyableImageUrl } from './imageProxy';
import { renderMarkdownToSafeHtml } from './markdown';

export const extractProxyableImageUrlsFromMarkdown = (
  markdown: string,
): string[] => {
  if (markdown.trim() === '' || typeof document === 'undefined') return [];
  const template = document.createElement('template');
  template.innerHTML = renderMarkdownToSafeHtml(markdown);
  const urls: string[] = [];
  const seen = new Set<string>();
  template.content.querySelectorAll('img[src]').forEach((image) => {
    const src = image.getAttribute('src');
    if (src !== null && isProxyableImageUrl(src) && !seen.has(src)) {
      seen.add(src);
      urls.push(src);
    }
  });
  return urls;
};

export const createImagePrefetcher = (options: {
  fetchImage: (proxyUrl: string) => Promise<void>;
  buildProxyUrl: (src: string, itemUrl: string) => string;
  concurrency: number;
}): {
  enqueue: (itemUrl: string, markdownSources: string[]) => void;
  prioritize: (itemUrl: string) => void;
  pendingCount: () => number;
} => {
  const queue: Array<{
    src: string;
    itemUrl: string;
    itemUrls: Set<string>;
  }> = [];
  const seen = new Set<string>();
  const queuedBySrc = new Map<string, (typeof queue)[number]>();
  let inFlight = 0;
  let priorityItemUrl: string | undefined;
  const pump = (): void => {
    while (inFlight < options.concurrency && queue.length > 0) {
      const item = queue.shift();
      if (item === undefined) return;
      queuedBySrc.delete(item.src);
      inFlight += 1;
      options.fetchImage(options.buildProxyUrl(item.src, item.itemUrl)).then(
        () => {
          inFlight -= 1;
          pump();
        },
        (error: unknown) => {
          console.warn(`Failed to prefetch console image ${item.src}:`, error);
          inFlight -= 1;
          pump();
        },
      );
    }
  };
  const prioritizeQueuedItems = (itemUrl: string): void => {
    const prioritized = queue.filter((item) => item.itemUrls.has(itemUrl));
    const remaining = queue.filter((item) => !item.itemUrls.has(itemUrl));
    queue.splice(0, queue.length, ...prioritized, ...remaining);
  };
  const prioritize = (itemUrl: string): void => {
    priorityItemUrl = itemUrl;
    prioritizeQueuedItems(itemUrl);
  };
  return {
    enqueue: (itemUrl, markdownSources) => {
      for (const markdown of markdownSources) {
        for (const src of extractProxyableImageUrlsFromMarkdown(markdown)) {
          if (seen.has(src)) {
            const queuedItem = queuedBySrc.get(src);
            queuedItem?.itemUrls.add(itemUrl);
            continue;
          }
          seen.add(src);
          const item = { src, itemUrl, itemUrls: new Set([itemUrl]) };
          queue.push(item);
          queuedBySrc.set(src, item);
        }
      }
      if (priorityItemUrl !== undefined) {
        prioritizeQueuedItems(priorityItemUrl);
      }
      pump();
    },
    prioritize,
    pendingCount: () => queue.length + inFlight,
  };
};

export const sharedConsoleImagePrefetcher = createImagePrefetcher({
  concurrency: 3,
  buildProxyUrl: buildImageProxyUrl,
  fetchImage: async (proxyUrl) => {
    const response = await fetch(proxyUrl, { credentials: 'same-origin' });
    if (!response.ok)
      throw new Error(`image prefetch responded ${response.status}`);
    await response.blob();
  },
});
