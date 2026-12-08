import { useEffect } from 'react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleListItem } from '../logic/types';

export const useConsoleImageProtection = (
  displayedTabItems: ConsoleListItem[],
  selectedItem: ConsoleListItem | null,
): void => {
  useEffect(() => {
    const itemUrls = displayedTabItems.map((item) => item.url);
    if (selectedItem !== null) {
      itemUrls.push(selectedItem.url);
    }
    sharedConsoleImagePrefetcher.protectItems(itemUrls);
  }, [displayedTabItems, selectedItem]);
};
