import type {
  ConsoleOfflineStore,
  StoredItemDetail,
  StoredTabList,
} from './consoleOfflineStore';

export const readTabList = (
  store: ConsoleOfflineStore,
  pjcode: string,
  tab: string,
): Promise<StoredTabList | null> => store.readTabList(pjcode, tab);
export const readItemDetailByUrl = (
  store: ConsoleOfflineStore,
  pjcode: string,
  url: string,
): Promise<StoredItemDetail | null> => store.readItemDetailByUrl(pjcode, url);
