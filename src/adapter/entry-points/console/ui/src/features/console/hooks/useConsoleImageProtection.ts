import { useEffect } from 'react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleListItem } from '../logic/types';

export const useConsoleImageProtection = (
  displayedTabItems: ConsoleListItem[],
  selectedItem: ConsoleListItem | null,
): void => {
  useEffect(() => {
    const itemUrls = Array.from(
      new Set([
        ...(selectedItem !== null ? [selectedItem.url] : []),
        ...displayedTabItems.map((item) => item.url),
      ]),
    );
    sharedConsoleImagePrefetcher.protectItems(itemUrls);
  }, [displayedTabItems, selectedItem]);
};
