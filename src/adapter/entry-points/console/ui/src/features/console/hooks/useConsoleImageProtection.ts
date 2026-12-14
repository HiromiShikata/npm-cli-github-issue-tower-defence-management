import { useEffect } from 'react';
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import type { ConsoleListItem } from '../logic/types';

export const useConsoleImageProtection = (
  boardItemUrls: string[],
  selectedItem: ConsoleListItem | null,
): void => {
  useEffect(() => {
    const itemUrls = Array.from(
      new Set([
        ...(selectedItem !== null ? [selectedItem.url] : []),
        ...boardItemUrls,
      ]),
    );
    sharedConsoleImagePrefetcher.protectItems(itemUrls);
  }, [boardItemUrls, selectedItem]);
};
