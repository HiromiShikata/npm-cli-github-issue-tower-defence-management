import { useEffect, useState } from 'react';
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
    let unsubscribe: (() => void) | null = null;

    const unsubscribeWhenSettled = (): void => {
      if (pendingItems.length === 0 && inFlight === 0) {
        unsubscribe?.();
        unsubscribe = null;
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
        const settle = (): void => {
          release();
          inFlight -= 1;
          startPending();
          unsubscribeWhenSettled();
        };
        void commentsCache
          .load(key, item.url)
          .then((comments) => {
            settle();
            summarize(item, comments);
          })
          .catch(() => {
            settle();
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
      unsubscribe = priorityGate.onBackgroundMayStart(startPending, 'visible');
      startPending();
    }

    return () => {
      cancelled = true;
      unsubscribe?.();
      pendingItems.length = 0;
    };
  }, [items, commentsCache, enabled, priorityGate]);

  return summaries;
};
