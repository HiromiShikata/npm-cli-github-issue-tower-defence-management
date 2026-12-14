import { useEffect, useState } from 'react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import {
  type ConsoleRequestPriorityGate,
  sharedConsoleRequestPriorityGate,
} from '../lib/consoleRequestPriorityGate';
import type { ResourceCache } from '../lib/resourceCache';
import { extractLastCommentDisplayText } from '../logic/executiveSummary';
import type { ConsoleComment, ConsoleListItem } from '../logic/types';

const cacheKey = (item: ConsoleListItem): string =>
  `${item.repo}#${item.number}`;

export const useConsolePrsTabSummaries = (
  items: ConsoleListItem[],
  commentsCache: ResourceCache<ConsoleComment[]>,
  enabled: boolean,
  priorityGate: ConsoleRequestPriorityGate = sharedConsoleRequestPriorityGate,
): Record<string, string | null> => {
  const [summaries, setSummaries] = useState<Record<string, string | null>>({});

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let cancelled = false;
    const pendingItems: ConsoleListItem[] = [];
    let inFlight = 0;
    const active = new Map<
      string,
      {
        item: ConsoleListItem;
        controller: AbortController;
        release: () => void;
      }
    >();
    let unsubscribe: (() => void) | null = null;
    let unsubscribeForeground: (() => void) | null = null;

    const unsubscribeWhenSettled = (): void => {
      if (pendingItems.length === 0 && inFlight === 0) {
        unsubscribe?.();
        unsubscribe = null;
        unsubscribeForeground?.();
        unsubscribeForeground = null;
      }
    };

    const summarize = (
      item: ConsoleListItem,
      comments: ConsoleComment[],
    ): void => {
      const summary = extractLastCommentDisplayText(comments);
      if (!cancelled) {
        setSummaries((prev) => {
          if (prev[item.projectItemId] === summary) return prev;
          return { ...prev, [item.projectItemId]: summary };
        });
      }
    };

    const itemsByKey = new Map(items.map((item) => [cacheKey(item), item]));
    const unsubscribeFromRefreshed = commentsCache.subscribeToRefreshed(
      (key) => {
        const item = itemsByKey.get(key);
        const comments = commentsCache.peek(key);
        if (item !== undefined && comments !== undefined) {
          sharedConsoleImagePrefetcher.enqueue(
            item.url,
            comments.map((comment) => comment.body),
          );
          summarize(item, comments);
        }
      },
    );

    const startPending = (): void => {
      if (cancelled) return;
      while (pendingItems.length > 0) {
        const release = priorityGate.tryStartBackground('visible');
        if (release === null) return;
        const item = pendingItems.shift();
        if (item === undefined) {
          release();
          return;
        }
        inFlight += 1;
        const key = cacheKey(item);
        const controller = new AbortController();
        active.set(key, { item, controller, release });
        const settle = (): void => {
          if (active.get(key)?.controller !== controller) return;
          active.delete(key);
          release();
          inFlight -= 1;
          startPending();
          unsubscribeWhenSettled();
        };
        void commentsCache
          .load(key, item.url, controller.signal)
          .then((comments) => {
            settle();
            summarize(item, commentsCache.peek(key) ?? comments);
          })
          .catch((cause: unknown) => {
            settle();
            if (cause instanceof Error && cause.name === 'AbortError') return;
            if (!cancelled) {
              setSummaries((prev) => ({ ...prev, [item.projectItemId]: null }));
            }
          });
      }
    };

    for (const item of items) {
      const key = cacheKey(item);
      const cached = commentsCache.peek(key);
      if (cached !== undefined) {
        const summary = extractLastCommentDisplayText(cached);
        if (!cancelled) {
          setSummaries((prev) => {
            if (prev[item.projectItemId] === summary) return prev;
            return { ...prev, [item.projectItemId]: summary };
          });
        }
        continue;
      }

      pendingItems.push(item);
    }

    if (pendingItems.length > 0) {
      unsubscribeForeground = priorityGate.onForegroundStart(() => {
        const interrupted = [...active.values()];
        for (const { controller } of interrupted) {
          controller.abort();
        }
        for (const { item } of interrupted.reverse()) {
          pendingItems.unshift(item);
        }
        for (const [key] of active) {
          active.delete(key);
          inFlight -= 1;
        }
        interrupted.forEach(({ release }) => {
          release();
        });
        startPending();
      });
      unsubscribe = priorityGate.onBackgroundMayStart(startPending, 'visible');
      startPending();
    }

    return () => {
      cancelled = true;
      unsubscribeFromRefreshed();
      unsubscribe?.();
      unsubscribeForeground?.();
      pendingItems.length = 0;
      for (const { controller } of active.values()) controller.abort();
    };
  }, [items, commentsCache, enabled, priorityGate]);

  return summaries;
};
