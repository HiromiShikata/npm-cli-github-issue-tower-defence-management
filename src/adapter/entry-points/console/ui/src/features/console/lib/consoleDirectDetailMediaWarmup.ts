import {
  buildAttachmentMediaUrl,
  collectBareAttachmentUrls,
  readStoredVideoAttachmentKind,
} from './attachmentMedia';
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
  } catch {
    return [];
  }
};

const writeStoredDirectDetailMedia = (
  records: StoredDirectDetailMedia[],
): void => {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(records));
  } catch {
    return;
  }
};

export const rememberConsoleDirectDetailMedia = (
  itemKey: string,
  itemUrl: string,
  markdownSources: readonly string[],
): void => {
  const sources = [
    ...new Set(markdownSources.flatMap(collectBareAttachmentUrls)),
  ];
  const proxyUrls = sources
    .slice(0, MAX_VIDEO_URLS_PER_ITEM)
    .map((source) => buildAttachmentMediaUrl(source, itemUrl));
  if (proxyUrls.length === 0) return;
  const records = readStoredDirectDetailMedia().filter(
    (record) => record.itemKey !== itemKey,
  );
  records.unshift({ itemKey, itemUrl, proxyUrls });
  writeStoredDirectDetailMedia(records.slice(0, MAX_ITEM_RECORDS));
  void Promise.all(
    sources.map((source) => readStoredVideoAttachmentKind(source, itemUrl)),
  )
    .then((kinds) => {
      const videoProxyUrls = sources
        .filter((_, index) => kinds[index] === 'video')
        .slice(0, MAX_VIDEO_URLS_PER_ITEM)
        .map((source) => buildAttachmentMediaUrl(source, itemUrl));
      const latestRecords = readStoredDirectDetailMedia().filter(
        (record) => record.itemKey !== itemKey,
      );
      if (videoProxyUrls.length > 0) {
        latestRecords.unshift({ itemKey, itemUrl, proxyUrls: videoProxyUrls });
      }
      writeStoredDirectDetailMedia(latestRecords.slice(0, MAX_ITEM_RECORDS));
    })
    .catch(() => undefined);
};

export const warmStoredDirectDetailMedia = (): void => {
  const itemKey = decodeURIComponent(window.location.hash.slice('#item/'.length));
  if (!window.location.hash.startsWith('#item/') || itemKey.length === 0) return;
  const record = readStoredDirectDetailMedia().find(
    (entry) => entry.itemKey === itemKey,
  );
  record?.proxyUrls.forEach((proxyUrl) => {
    retainStoredVideo(proxyUrl);
  });
};
