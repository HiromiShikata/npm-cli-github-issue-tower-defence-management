import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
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
  fetchImage: (proxyUrl: string, signal: AbortSignal) => Promise<void>;
  buildProxyUrl: (src: string, itemUrl: string) => string;
  concurrency: number;
  gate: ConsoleRequestPriorityGate;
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
  const running = new Set<{
    item: (typeof queue)[number];
    controller: AbortController;
    release: () => void;
    abortedByForeground: boolean;
  }>();
  const pump = (): void => {
    while (inFlight < options.concurrency && queue.length > 0) {
      const release = options.gate.tryStartBackground();
      if (release === null) return;
      const item = queue.shift();
      if (item === undefined) {
        release();
        return;
      }
      queuedBySrc.delete(item.src);
      inFlight += 1;
      const runningItem = {
        item,
        controller: new AbortController(),
        release,
        abortedByForeground: false,
      };
      running.add(runningItem);
      void options
        .fetchImage(
          options.buildProxyUrl(item.src, item.itemUrl),
          runningItem.controller.signal,
        )
        .catch((error: unknown) => {
          if (!runningItem.abortedByForeground) {
            console.warn(
              `Failed to prefetch console image ${item.src}:`,
              error,
            );
          }
        })
        .finally(() => {
          running.delete(runningItem);
          if (!runningItem.abortedByForeground) {
            runningItem.release();
            inFlight -= 1;
            pump();
          }
        });
    }
  };
  options.gate.onForegroundStart(() => {
    const interrupted = Array.from(running);
    if (interrupted.length === 0) return;
    interrupted.forEach((runningItem) => {
      runningItem.abortedByForeground = true;
      running.delete(runningItem);
    });
    queue.unshift(...interrupted.map((runningItem) => runningItem.item));
    interrupted.forEach((runningItem) => {
      queuedBySrc.set(runningItem.item.src, runningItem.item);
      runningItem.controller.abort();
      runningItem.release();
      inFlight -= 1;
    });
    pump();
  });
  options.gate.onBackgroundMayStart(pump);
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
  gate: sharedConsoleRequestPriorityGate,
  concurrency: 3,
  buildProxyUrl: buildImageProxyUrl,
  fetchImage: async (proxyUrl, signal) => {
    const response = await fetch(proxyUrl, {
      credentials: 'same-origin',
      signal,
    });
    if (!response.ok)
      throw new Error(`image prefetch responded ${response.status}`);
    await response.blob();
  },
});
