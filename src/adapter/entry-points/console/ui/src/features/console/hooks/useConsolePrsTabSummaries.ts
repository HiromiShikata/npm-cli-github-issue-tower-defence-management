import { useEffect, useState } from 'react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { extractLastCommentDisplayText } from '../logic/executiveSummary';
import type { ConsoleListItem } from '../logic/types';

export const useConsolePrsTabSummaries = (
  items: ConsoleListItem[],
  store: ConsoleOfflineStore | null,
  pjcode: string | null,
  enabled: boolean,
): Record<string, string | null> => {
  const [summaries, setSummaries] = useState<Record<string, string | null>>({});

  useEffect(() => {
    if (!enabled) {
      return;
    }

    let cancelled = false;
    if (!enabled || store === null || pjcode === null) return;
    let latestRead = 0;
    const read = async (): Promise<void> => {
      latestRead += 1;
      const thisRead = latestRead;
      const next: Record<string, string | null> = {};
      await Promise.all(
        items.map(async (item) => {
          const detail = await store
            .readItemDetailByUrl(pjcode, item.url)
            .catch(() => null);
          if (detail === null) {
            next[item.projectItemId] = null;
            return;
          }
          sharedConsoleImagePrefetcher.enqueue(item.url, [
            detail.body,
            ...detail.comments.map((comment) => comment.body),
          ]);
          next[item.projectItemId] = extractLastCommentDisplayText(
            detail.comments.map((comment) => ({
              id: comment.id,
              author: comment.authorLogin,
              body: comment.body,
              createdAt: comment.createdAt,
            })),
          );
        }),
      );
      if (!cancelled && thisRead === latestRead) setSummaries(next);
    };
    void read();
    const unsubscribe = store.subscribe(() => void read());

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [items, store, pjcode, enabled]);

  return summaries;
};
