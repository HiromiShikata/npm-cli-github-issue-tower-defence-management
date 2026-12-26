import { readCachedAttachmentKind } from '../hooks/useAttachmentKinds';
import type { AttachmentKind } from './attachmentMedia';
import {
  buildAttachmentMediaUrl,
  collectBareAttachmentUrls,
} from './attachmentMedia';
import { createConsoleLocalCopyReaders } from './consoleApi';
import { readStoredConsoleLists } from './consoleDeviceStore';
import { seedConsoleItemDetailMemory } from './consoleItemDetailMemory';
import { rememberStoredConsoleLists } from './consoleStoredListsMemory';
import { retainStoredVideo } from './consoleVideoPrefetch';

const STORAGE_KEY = 'console-direct-detail-video-urls';
const MAX_ITEM_RECORDS = 8;
const MAX_VIDEO_URLS_PER_ITEM = 8;

type StoredDirectDetailMedia = {
  itemKey: string;
  itemUrl: string;
  proxyUrls: string[];
};

const readStoredDirectDetailMedia = (): StoredDirectDetailMedia[] => {
  try {
    const value = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? 'null');
    if (!Array.isArray(value)) return [];
    return value.filter(
      (entry): entry is StoredDirectDetailMedia =>
        entry !== null &&
        typeof entry === 'object' &&
        typeof entry.itemKey === 'string' &&
        typeof entry.itemUrl === 'string' &&
        Array.isArray(entry.proxyUrls) &&
        entry.proxyUrls.every((url: unknown) => typeof url === 'string'),
    );
  } catch (cause: unknown) {
    console.warn('Failed to read stored direct detail media:', cause);
    return [];
  }
};

const writeStoredDirectDetailMedia = (
  records: StoredDirectDetailMedia[],
): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch (cause: unknown) {
    console.warn('Failed to write stored direct detail media:', cause);
  }
};

export const rememberConsoleDirectDetailMedia = (
  itemKey: string,
  itemUrl: string,
  markdownSources: readonly string[],
  attachmentKinds: ReadonlyMap<string, AttachmentKind> | undefined,
): void => {
  const sources = [
    ...new Set(markdownSources.flatMap(collectBareAttachmentUrls)),
  ].filter((source) => {
    const storedKind = readCachedAttachmentKind(itemUrl, source);
    return attachmentKinds !== undefined && storedKind === 'video';
  });
  const proxyUrls = sources
    .slice(0, MAX_VIDEO_URLS_PER_ITEM)
    .map((source) => buildAttachmentMediaUrl(source, itemUrl));
  if (proxyUrls.length === 0) return;
  const records = readStoredDirectDetailMedia().filter(
    (record) => record.itemKey !== itemKey,
  );
  records.unshift({ itemKey, itemUrl, proxyUrls });
  writeStoredDirectDetailMedia(records.slice(0, MAX_ITEM_RECORDS));
};

export const prepareStoredDirectDetail = (): Promise<void> | null => {
  if (!window.location.hash.startsWith('#item/')) return null;
  const itemKey = decodeURIComponent(
    window.location.hash.slice('#item/'.length),
  );
  const record = readStoredDirectDetailMedia().find(
    (entry) => entry.itemKey === itemKey,
  );
  const pjcode = window.location.pathname.split('/')[2];
  if (record === undefined || !pjcode) return null;
  record.proxyUrls.forEach((proxyUrl) => {
    retainStoredVideo(proxyUrl);
  });
  const readers = createConsoleLocalCopyReaders();
  return Promise.all([
    Promise.all([
      readers.readItemBody(record.itemUrl),
      readers.readComments(record.itemUrl),
    ])
      .then(([body, comments]) => {
        if (body !== undefined && comments !== undefined)
          seedConsoleItemDetailMemory(record.itemUrl, body, comments);
      })
      .catch((cause: unknown) => {
        console.warn('Failed to prepare the stored detail:', cause);
      }),
    readStoredConsoleLists(pjcode)
      .then((stored) => {
        if (stored !== null) rememberStoredConsoleLists(stored);
      })
      .catch((cause: unknown) => {
        console.warn('Failed to prepare the stored lists:', cause);
      }),
  ]).then(() => undefined);
};
