import type { ConsoleTabSnapshot } from '../hooks/useConsoleTabData';
import type { ConsoleTabName } from '../logic/types';
import { sendConsoleImageProtectionToServiceWorker } from './consoleImageProtection';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from './consoleRequestPriorityGate';
import { buildImageProxyUrl, isProxyableImageUrl } from './imageProxy';

const markdownImagePattern =
  /!\[[^\]\n]{0,300}\]\(\s{0,20}(?:<([^<>\n]{1,2000})>|((?:[^\s()<>]|\([^\s()<>]{0,200}\)){1,2000}))/g;
const referenceDefinitionPattern =
  /^ {0,3}\[[^\]\n]{1,200}\]:[ \t]{0,20}(?:<([^<>\n]{1,2000})>|(\S{1,2000}))/gm;
const htmlImagePattern = /<img(\s[^>]{0,2000})>/gi;
const htmlImageSourcePattern =
  /(?:^|\s)src\s{0,20}=\s{0,20}(?:"([^"]{0,2000})"|'([^']{0,2000})'|([^\s"'=<>`]{1,2000}))/;
const htmlEntityPattern =
  /&(?:amp|lt|gt|quot|apos|#\d{1,7}|#x[0-9a-fA-F]{1,6});/g;

type ImageUrlCandidate = {
  index: number;
  end: number;
  raw: string;
  encodeUri: boolean;
};

const decodeHtmlEntities = (value: string): string =>
  value.replace(htmlEntityPattern, (entity) => {
    const namedEntities: Record<string, string> = {
      '&amp;': '&',
      '&lt;': '<',
      '&gt;': '>',
      '&quot;': '"',
      '&apos;': "'",
    };
    const namedValue = namedEntities[entity];
    if (namedValue !== undefined) return namedValue;
    const hexadecimal = entity.startsWith('&#x');
    const digits = entity.slice(hexadecimal ? 3 : 2, -1);
    const codePoint = Number.parseInt(digits, hexadecimal ? 16 : 10);
    return codePoint <= 0x10ffff ? String.fromCodePoint(codePoint) : entity;
  });

const imageUrlCandidatesFromMarkdown = (markdown: string): ImageUrlCandidate[] => {
  const candidates: ImageUrlCandidate[] = [];
  markdownImagePattern.lastIndex = 0;
  for (let searchIndex = 0; ; ) {
    const prefixIndex = markdown.indexOf('![', searchIndex);
    if (prefixIndex < 0) break;
    const closingIndex = markdown.indexOf(')', prefixIndex + 2);
    if (closingIndex < 0) break;
    if (closingIndex - prefixIndex > 2200) {
      searchIndex = prefixIndex + 2;
      continue;
    }
    markdownImagePattern.lastIndex = prefixIndex;
    const match = markdownImagePattern.exec(markdown);
    if (match === null) {
      searchIndex = prefixIndex + 2;
      continue;
    }
    {
      const raw = match[1] ?? match[2];
      if (raw !== undefined && match.index !== undefined) {
        candidates.push({
          index: match.index,
          end: match.index + match[0].length,
          raw,
          encodeUri: true,
        });
      }
      searchIndex = match.index + match[0].length;
    }
  }
  referenceDefinitionPattern.lastIndex = 0;
  for (const match of markdown.matchAll(referenceDefinitionPattern)) {
    const raw = match[1] ?? match[2];
    if (raw !== undefined && match.index !== undefined) {
      candidates.push({
        index: match.index,
        end: match.index + match[0].length,
        raw,
        encodeUri: true,
      });
    }
  }
  htmlImagePattern.lastIndex = 0;
  const lowercaseMarkdown = markdown.toLowerCase();
  for (let searchIndex = 0; ; ) {
    const prefixIndex = lowercaseMarkdown.indexOf('<img', searchIndex);
    if (prefixIndex < 0) break;
    if (markdown.indexOf('>', prefixIndex) < 0) break;
    htmlImagePattern.lastIndex = prefixIndex;
    const match = htmlImagePattern.exec(markdown);
    if (match === null) {
      searchIndex = prefixIndex + 4;
      continue;
    }
    const attributes = match[1];
    if (attributes === undefined || match.index === undefined) {
      searchIndex = prefixIndex + 4;
      continue;
    }
    const sourceMatch = htmlImageSourcePattern.exec(attributes);
    const raw = sourceMatch?.[1] ?? sourceMatch?.[2] ?? sourceMatch?.[3];
    if (raw !== undefined) {
      candidates.push({
        index: match.index + (sourceMatch?.index ?? 0),
        end: match.index + match[0].length,
        raw,
        encodeUri: false,
      });
    }
    searchIndex = match.index + match[0].length;
  }
  candidates.sort((left, right) => left.index - right.index);
  let lastEnd = -1;
  return candidates.filter((candidate) => {
    if (candidate.index < lastEnd) return false;
    lastEnd = candidate.end;
    return true;
  });
};

export const buildBoardItemUrls = (
  snapshotsByProject: Record<
    string,
    Record<ConsoleTabName, ConsoleTabSnapshot | null>
  >,
): string[] => {
  const itemUrls = new Set<string>();
  for (const snapshots of Object.values(snapshotsByProject)) {
    for (const snapshot of Object.values(snapshots)) {
      if (snapshot === null) continue;
      for (const item of snapshot.items) {
        if (typeof item.url === 'string') itemUrls.add(item.url);
      }
      for (const story of snapshot.stories) {
        for (const item of story.items) {
          if (typeof item.url === 'string') itemUrls.add(item.url);
        }
      }
    }
  }
  return Array.from(itemUrls);
};

export type BoardImageGroup = {
  boardKey: string;
  itemUrls: string[];
};

export type BoardImageProtectionGroup = {
  boardKey: string;
  imageProxyUrls: string[];
  releasedImageProxyUrls: string[];
};

export const buildBoardImageGroups = (
  snapshotsByProject: Record<
    string,
    Record<ConsoleTabName, ConsoleTabSnapshot | null>
  >,
): BoardImageGroup[] =>
  Object.entries(snapshotsByProject).map(([boardKey, snapshots]) => ({
    boardKey,
    itemUrls: buildBoardItemUrls({ [boardKey]: snapshots }),
  }));

export const extractProxyableImageUrlsFromMarkdown = (
  markdown: string,
): string[] => {
  if (markdown.trim() === '') return [];
  const urls: string[] = [];
  const seen = new Set<string>();
  for (const candidate of imageUrlCandidatesFromMarkdown(markdown)) {
    let value: string;
    try {
      value = candidate.encodeUri
        ? encodeURI(candidate.raw).replace(/%25/g, '%')
        : candidate.raw;
    } catch {
      continue;
    }
    value = decodeHtmlEntities(value);
    if (isProxyableImageUrl(value) && !seen.has(value)) {
      seen.add(value);
      urls.push(value);
    }
  }
  return urls;
};

export const createImagePrefetcher = (options: {
  fetchImage: (proxyUrl: string, signal: AbortSignal) => Promise<void>;
  buildProxyUrl: (src: string, itemUrl: string) => string;
  dedupeKeyOf?: (src: string, itemUrl: string) => string;
  concurrency: number;
  maxAttempts?: number;
  timeoutMs?: number;
  gate?: ConsoleRequestPriorityGate;
  protectImages?: (
    proxyUrls: string[],
    boardGroups?: BoardImageProtectionGroup[],
  ) => void;
}): {
  enqueue: (itemUrl: string, markdownSources: string[]) => void;
  prioritize: (itemUrl: string) => void;
  protectItems: (itemUrls: string[], boardGroups?: BoardImageGroup[]) => void;
  setBackgroundBoardItemUrls: (boardKey: string, itemUrls: string[]) => void;
  addBackgroundBoardItemUrls: (boardKey: string, itemUrls: string[]) => void;
  pendingCount: () => number;
  retryFailed: () => void;
} => {
  const queue: Array<{
    src: string;
    itemUrl: string;
    itemUrls: Set<string>;
    attempts: number;
  }> = [];
  const seen = new Set<string>();
  const failed = new Map<string, (typeof queue)[number]>();
  const queuedBySrc = new Map<string, (typeof queue)[number]>();
  const keyOf = (src: string, itemUrl: string): string =>
    options.dedupeKeyOf ? options.dedupeKeyOf(src, itemUrl) : src;
  let inFlight = 0;
  let priorityItemUrl: string | undefined;
  let protectedItemUrls = new Set<string>();
  let boardGroups: BoardImageGroup[] | undefined;
  let proxyUrlsByBoardKey = new Map<string, Set<string>>();
  const backgroundBoardItemUrls = new Map<string, string[]>();
  const isBackgroundItemUrl = (itemUrl: string): boolean =>
    Array.from(backgroundBoardItemUrls.values()).some((itemUrls) =>
      itemUrls.includes(itemUrl),
    );
  const effectiveBoardGroups = (): BoardImageGroup[] | undefined => {
    if (boardGroups === undefined) return undefined;
    const merged = new Map<string, string[]>();
    for (const group of boardGroups) {
      merged.set(group.boardKey, [...group.itemUrls]);
    }
    for (const [boardKey, itemUrls] of backgroundBoardItemUrls) {
      merged.set(boardKey, [...(merged.get(boardKey) ?? []), ...itemUrls]);
    }
    return Array.from(merged, ([boardKey, itemUrls]) => ({
      boardKey,
      itemUrls: Array.from(new Set(itemUrls)),
    }));
  };
  const imageSrcsByItemUrl = new Map<string, Set<string>>();
  const gate = options.gate;
  const running = new Set<{
    item: (typeof queue)[number];
    controller: AbortController;
    release: () => void;
    abortedByForeground: boolean;
    settled: boolean;
  }>();
  const maxAttempts = options.maxAttempts ?? 1;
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
      queuedBySrc.delete(keyOf(item.src, item.itemUrl));
      inFlight += 1;
      const runningItem = {
        item,
        controller: new AbortController(),
        release,
        abortedByForeground: false,
        settled: false,
      };
      item.attempts += 1;
      running.add(runningItem);
      const finish = (): boolean => {
        if (runningItem.settled) return false;
        runningItem.settled = true;
        running.delete(runningItem);
        inFlight -= 1;
        runningItem.release();
        return true;
      };
      const timeoutId =
        options.timeoutMs === undefined
          ? undefined
          : setTimeout(() => {
              if (!finish()) return;
              runningItem.controller.abort();
              const key = keyOf(item.src, item.itemUrl);
              if (item.attempts < maxAttempts) {
                queue.push(item);
                queuedBySrc.set(key, item);
              } else {
                seen.delete(key);
                failed.set(key, item);
              }
              pump();
            }, options.timeoutMs);
      void options
        .fetchImage(
          options.buildProxyUrl(item.src, item.itemUrl),
          runningItem.controller.signal,
        )
        .then(
          () => {
            if (timeoutId !== undefined) clearTimeout(timeoutId);
            if (runningItem.abortedByForeground || !finish()) return;
            pump();
          },
          (error: unknown) => {
            if (timeoutId !== undefined) clearTimeout(timeoutId);
            if (runningItem.abortedByForeground || !finish()) return;
            const key = keyOf(item.src, item.itemUrl);
            seen.delete(keyOf(item.src, item.itemUrl));
            failed.set(key, item);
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
        runningItem.settled = true;
        running.delete(runningItem);
        queue.unshift(runningItem.item);
        queuedBySrc.set(
          keyOf(runningItem.item.src, runningItem.item.itemUrl),
          runningItem.item,
        );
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
  const proxyUrlsOf = (itemUrls: Iterable<string>): Set<string> => {
    const proxyUrls = new Set<string>();
    for (const itemUrl of itemUrls) {
      imageSrcsByItemUrl.get(itemUrl)?.forEach((src) => {
        proxyUrls.add(options.buildProxyUrl(src, itemUrl));
      });
    }
    return proxyUrls;
  };
  const reportProtectedImages = (): void => {
    const proxyUrls = Array.from(proxyUrlsOf(protectedItemUrls));
    const groups = effectiveBoardGroups();
    if (groups === undefined) {
      options.protectImages?.(proxyUrls);
      return;
    }
    const nextProxyUrlsByBoardKey = new Map(
      groups.map((group) => [group.boardKey, proxyUrlsOf(group.itemUrls)]),
    );
    const boardKeys = new Set([
      ...proxyUrlsByBoardKey.keys(),
      ...nextProxyUrlsByBoardKey.keys(),
    ]);
    const payload: BoardImageProtectionGroup[] = Array.from(boardKeys).map(
      (boardKey) => {
        const next = nextProxyUrlsByBoardKey.get(boardKey) ?? new Set<string>();
        const previous = proxyUrlsByBoardKey.get(boardKey) ?? new Set<string>();
        return {
          boardKey,
          imageProxyUrls: Array.from(next),
          releasedImageProxyUrls: Array.from(previous).filter(
            (proxyUrl) => !next.has(proxyUrl),
          ),
        };
      },
    );
    proxyUrlsByBoardKey = nextProxyUrlsByBoardKey;
    options.protectImages?.(proxyUrls, payload);
  };
  const prioritize = (itemUrl: string): void => {
    priorityItemUrl = itemUrl;
    reorderQueue();
  };
  return {
    enqueue: (itemUrl, markdownSources) => {
      let queueChanged = false;
      for (const markdown of markdownSources) {
        for (const src of extractProxyableImageUrlsFromMarkdown(markdown)) {
          const itemSrcs = imageSrcsByItemUrl.get(itemUrl) ?? new Set<string>();
          itemSrcs.add(src);
          imageSrcsByItemUrl.set(itemUrl, itemSrcs);
          const key = keyOf(src, itemUrl);
          if (seen.has(key)) {
            const queuedItem = queuedBySrc.get(key);
            queuedItem?.itemUrls.add(itemUrl);
            continue;
          }
          seen.add(key);
          const item = {
            src,
            itemUrl,
            itemUrls: new Set([itemUrl]),
            attempts: 0,
          };
          queue.push(item);
          queuedBySrc.set(key, item);
          queueChanged = true;
        }
      }
      if (queueChanged) reorderQueue();
      if (
        queueChanged &&
        (protectedItemUrls.has(itemUrl) || isBackgroundItemUrl(itemUrl))
      ) {
        reportProtectedImages();
      }
      pump();
    },
    prioritize,
    retryFailed: () => {
      for (const [key, item] of failed) {
        if (
          queuedBySrc.has(key) ||
          Array.from(running).some(
            ({ item: runningItem }) =>
              keyOf(runningItem.src, runningItem.itemUrl) === key,
          )
        ) {
          continue;
        }
        failed.delete(key);
        item.attempts = 0;
        seen.add(key);
        queue.push(item);
        queuedBySrc.set(key, item);
      }
      reorderQueue();
      pump();
    },
    protectItems: (itemUrls, nextBoardGroups) => {
      boardGroups = nextBoardGroups;
      const nextProtectedItemUrls = new Set(itemUrls);
      const retainedImageSources = new Set<string>();
      nextProtectedItemUrls.forEach((itemUrl) => {
        imageSrcsByItemUrl.get(itemUrl)?.forEach((src) => {
          retainedImageSources.add(keyOf(src, itemUrl));
        });
      });
      protectedItemUrls.forEach((itemUrl) => {
        if (nextProtectedItemUrls.has(itemUrl)) return;
        imageSrcsByItemUrl.get(itemUrl)?.forEach((src) => {
          const key = keyOf(src, itemUrl);
          if (!retainedImageSources.has(key)) seen.delete(key);
        });
      });
      protectedItemUrls = nextProtectedItemUrls;
      reorderQueue();
      if (protectedItemUrls.size > 0) {
        reportProtectedImages();
      }
    },
    setBackgroundBoardItemUrls: (boardKey, itemUrls) => {
      backgroundBoardItemUrls.set(boardKey, itemUrls);
      if (boardGroups !== undefined) {
        reportProtectedImages();
      }
    },
    addBackgroundBoardItemUrls: (boardKey, itemUrls) => {
      backgroundBoardItemUrls.set(boardKey, [
        ...(backgroundBoardItemUrls.get(boardKey) ?? []),
        ...itemUrls,
      ]);
      if (boardGroups !== undefined) {
        reportProtectedImages();
      }
    },
    pendingCount: () => queue.length + inFlight,
  };
};

export const sharedConsoleImagePrefetcher = createImagePrefetcher({
  concurrency: 3,
  maxAttempts: 3,
  timeoutMs: 30000,
  gate: sharedConsoleRequestPriorityGate,
  buildProxyUrl: buildImageProxyUrl,
  dedupeKeyOf: buildImageProxyUrl,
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

if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    void Promise.resolve().then(() => {
      sharedConsoleImagePrefetcher.retryFailed();
    });
  });
}
