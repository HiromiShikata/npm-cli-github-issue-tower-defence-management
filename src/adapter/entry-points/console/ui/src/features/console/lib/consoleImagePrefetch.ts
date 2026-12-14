import { sendConsoleImageProtectionToServiceWorker } from './consoleImageProtection';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
import { buildImageProxyUrl, isProxyableImageUrl } from './imageProxy';
import { renderMarkdownToSafeHtml } from './markdown';

const BOARD_IMAGE_URL =
  /https:\/\/(?:github\.com\/user-attachments\/|github\.com\/[^\s)"']+\/assets\/\d+\/|[a-z0-9][a-z0-9.-]*\.githubusercontent\.com\/)[^\s)"']+/g;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const markdownImageUrls = (value: unknown): string[] => {
  if (typeof value !== 'string') return [];
  return Array.from(value.matchAll(BOARD_IMAGE_URL), ([url]) => url);
};

export const buildBoardImageUrls = (snapshots: unknown): string[] => {
  const urls: string[] = [];
  const seen = new Set<string>();
  const addMarkdown = (value: unknown): void => {
    for (const url of markdownImageUrls(value)) {
      if (!seen.has(url)) {
        seen.add(url);
        urls.push(url);
      }
    }
  };
  const projects = isRecord(snapshots) ? snapshots.projects : undefined;
  if (!Array.isArray(projects)) return urls;
  for (const project of projects) {
    if (!isRecord(project) || !Array.isArray(project.tabs)) continue;
    for (const tab of project.tabs) {
      if (!isRecord(tab) || !Array.isArray(tab.items)) continue;
      for (const item of tab.items) {
        if (!isRecord(item)) continue;
        addMarkdown(item.body);
        if (Array.isArray(item.comments)) {
          item.comments.forEach(addMarkdown);
        }
      }
    }
  }
  return urls;
};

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
  gate?: ConsoleRequestPriorityGate;
  protectImages?: (proxyUrls: string[]) => void;
}): {
  enqueue: (itemUrl: string, markdownSources: string[]) => void;
  prioritize: (itemUrl: string) => void;
  protectItems: (itemUrls: string[]) => void;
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
  let protectedItemUrls = new Set<string>();
  const imageSrcsByItemUrl = new Map<string, Set<string>>();
  const gate = options.gate;
  const running = new Set<{
    item: (typeof queue)[number];
    controller: AbortController;
    release: () => void;
    abortedByForeground: boolean;
  }>();
  const pump = (): void => {
    while (inFlight < options.concurrency && queue.length > 0) {
      const release =
        gate === undefined ? () => undefined : gate.tryStartBackground();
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
        .then(
          () => {
            if (runningItem.abortedByForeground) return;
            running.delete(runningItem);
            inFlight -= 1;
            runningItem.release();
            pump();
          },
          (error: unknown) => {
            if (runningItem.abortedByForeground) return;
            running.delete(runningItem);
            inFlight -= 1;
            runningItem.release();
            console.warn(
              `Failed to prefetch console image ${item.src}:`,
              error,
            );
            pump();
          },
        );
    }
  };
  if (gate !== undefined) {
    gate.onForegroundStart(() => {
      Array.from(running).forEach((runningItem) => {
        runningItem.abortedByForeground = true;
        running.delete(runningItem);
        queue.unshift(runningItem.item);
        queuedBySrc.set(runningItem.item.src, runningItem.item);
        runningItem.controller.abort();
        runningItem.release();
        inFlight -= 1;
      });
      pump();
    });
    gate.onBackgroundMayStart(pump);
  }
  const queueRankOf = (item: (typeof queue)[number]): number => {
    if (priorityItemUrl !== undefined && item.itemUrls.has(priorityItemUrl)) {
      return 0;
    }
    return Array.from(item.itemUrls).some((itemUrl) =>
      protectedItemUrls.has(itemUrl),
    )
      ? 1
      : 2;
  };
  const reorderQueue = (): void => {
    const ranked = queue.map((item) => ({ item, rank: queueRankOf(item) }));
    ranked.sort((left, right) => left.rank - right.rank);
    queue.splice(0, queue.length, ...ranked.map(({ item }) => item));
  };
  const reportProtectedImages = (): void => {
    const proxyUrls = new Set<string>();
    protectedItemUrls.forEach((itemUrl) => {
      imageSrcsByItemUrl.get(itemUrl)?.forEach((src) => {
        proxyUrls.add(options.buildProxyUrl(src, itemUrl));
      });
    });
    options.protectImages?.(Array.from(proxyUrls));
  };
  const prioritize = (itemUrl: string): void => {
    priorityItemUrl = itemUrl;
    reorderQueue();
  };
  return {
    enqueue: (itemUrl, markdownSources) => {
      for (const markdown of markdownSources) {
        for (const src of extractProxyableImageUrlsFromMarkdown(markdown)) {
          const itemSrcs = imageSrcsByItemUrl.get(itemUrl) ?? new Set<string>();
          itemSrcs.add(src);
          imageSrcsByItemUrl.set(itemUrl, itemSrcs);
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
      reorderQueue();
      if (protectedItemUrls.has(itemUrl)) {
        reportProtectedImages();
      }
      pump();
    },
    prioritize,
    protectItems: (itemUrls) => {
      protectedItemUrls = new Set(itemUrls);
      reorderQueue();
      if (protectedItemUrls.size > 0) {
        reportProtectedImages();
      }
    },
    pendingCount: () => queue.length + inFlight,
  };
};

export const sharedConsoleImagePrefetcher = createImagePrefetcher({
  concurrency: 3,
  gate: sharedConsoleRequestPriorityGate,
  buildProxyUrl: buildImageProxyUrl,
  protectImages: sendConsoleImageProtectionToServiceWorker,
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
