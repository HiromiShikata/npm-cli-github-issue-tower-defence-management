import { useEffect } from 'react';
import {
  type BoardImageGroup,
  sharedConsoleImagePrefetcher,
} from '../lib/consoleImagePrefetch';
import type { ConsoleListItem } from '../logic/types';

export const useConsoleImageProtection = (
  displayedTabItems: ConsoleListItem[] | string[],
  selectedItem: ConsoleListItem | null,
  boardGroups?: BoardImageGroup[],
): void => {
  useEffect(() => {
    const itemUrls = Array.from(
      new Set([
        ...(selectedItem !== null ? [selectedItem.url] : []),
        ...displayedTabItems.map((item) =>
          typeof item === 'string' ? item : item.url,
        ),
      ]),
    );
    if (boardGroups === undefined) {
      sharedConsoleImagePrefetcher.protectItems(itemUrls);
      return;
    }
    sharedConsoleImagePrefetcher.protectItems(itemUrls, boardGroups);
  }, [displayedTabItems, selectedItem, boardGroups]);
};
