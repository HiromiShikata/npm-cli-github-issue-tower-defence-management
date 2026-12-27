import { prefetchAttachmentKinds } from '../hooks/useAttachmentKinds';
import {
  buildAttachmentMediaUrl,
  readStoredVideoAttachmentKind,
} from './attachmentMedia';
import { readLocalItemDetailCopies } from './consoleApi';
import { seedConsoleItemDetailMemory } from './consoleItemDetailMemory';
import { retainStoredVideo } from './consoleVideoPrefetch';

const OPENED_ITEM_STORAGE_KEY = 'console-opened-item-v1';

export type ConsoleOpenedItemAttachments = {
  locationHash: string;
  itemUrl: string;
  attachmentUrls: readonly string[];
};

export const rememberOpenedItemAttachments = (
  opened: ConsoleOpenedItemAttachments,
): void => {
  try {
    localStorage.setItem(OPENED_ITEM_STORAGE_KEY, JSON.stringify(opened));
  } catch (cause: unknown) {
    console.warn('Failed to remember the opened item:', cause);
  }
};

const readOpenedItemAttachments = (
  locationHash: string,
): ConsoleOpenedItemAttachments | null => {
  let stored: unknown;
  try {
    const raw = localStorage.getItem(OPENED_ITEM_STORAGE_KEY);
    if (raw === null) return null;
    stored = JSON.parse(raw);
  } catch (cause: unknown) {
    console.warn('Failed to read the opened item:', cause);
    return null;
  }
  if (
    typeof stored !== 'object' ||
    stored === null ||
    !('locationHash' in stored) ||
    !('itemUrl' in stored) ||
    !('attachmentUrls' in stored) ||
    stored.locationHash !== locationHash ||
    typeof stored.itemUrl !== 'string' ||
    !Array.isArray(stored.attachmentUrls)
  ) {
    return null;
  }
  return {
    locationHash,
    itemUrl: stored.itemUrl,
    attachmentUrls: stored.attachmentUrls.filter(
      (url): url is string => typeof url === 'string',
    ),
  };
};

const seedOpenedItemDetail = async (itemUrl: string): Promise<void> => {
  const copies = await readLocalItemDetailCopies(itemUrl);
  if (copies === null) return;
  seedConsoleItemDetailMemory(itemUrl, copies.body, copies.comments);
};

const retainOpenedItemStoredVideos = async (
  opened: ConsoleOpenedItemAttachments,
): Promise<void> => {
  await Promise.all(
    opened.attachmentUrls.map(async (source) => {
      const kind = await readStoredVideoAttachmentKind(source, opened.itemUrl);
      if (kind !== 'video') return;
      retainStoredVideo(buildAttachmentMediaUrl(source, opened.itemUrl));
      await prefetchAttachmentKinds(opened.itemUrl, [source]);
    }),
  );
};

export type OpenedItemStoredCopy = {
  detail: Promise<void>;
  media: Promise<void>;
};

export const loadOpenedItemStoredCopy = (
  locationHash: string,
): OpenedItemStoredCopy | null => {
  const opened = readOpenedItemAttachments(locationHash);
  if (opened === null) return null;
  return {
    detail: seedOpenedItemDetail(opened.itemUrl).then(
      () => undefined,
      (cause: unknown) => {
        console.warn(
          'Failed to load the stored detail of the opened item:',
          cause,
        );
      },
    ),
    media: retainOpenedItemStoredVideos(opened).then(
      () => undefined,
      (cause: unknown) => {
        console.warn(
          'Failed to load the stored copy of the opened item:',
          cause,
        );
      },
    ),
  };
};
