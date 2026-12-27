import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';
import {
  CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY,
  type ConsoleOpenedItemMedia,
  type ConsoleOpenedItemMediaPageRecord,
} from './consoleOpenedItemMediaPreview';
import { retainStoredVideo } from './consoleVideoPrefetch';

const MAX_RECORDED_PAGE_LOCATIONS = 20;

const isMediaSource = (value: unknown): value is string =>
  typeof value === 'string' &&
  (value.startsWith('/api/media?') || value.startsWith('/api/img?'));

const isMedia = (value: unknown): value is ConsoleOpenedItemMedia => {
  if (typeof value !== 'object' || value === null) return false;
  const media = value as Record<string, unknown>;
  if (
    (media.kind === 'video' || media.kind === 'image') &&
    isMediaSource(media.source) &&
    ['left', 'top', 'width', 'height'].every(
      (key) =>
        typeof media[key] === 'number' &&
        Number.isFinite(media[key]) &&
        (key === 'width' || key === 'height'
          ? (media[key] as number) > 0
          : true),
    )
  ) {
    if (media.visibleInset === undefined) return true;
    if (typeof media.visibleInset !== 'object' || media.visibleInset === null)
      return false;
    const visibleInset = media.visibleInset as Record<string, unknown>;
    return ['top', 'right', 'bottom', 'left'].every(
      (key) =>
        typeof visibleInset[key] === 'number' &&
        Number.isFinite(visibleInset[key]) &&
        (visibleInset[key] as number) >= 0 &&
        (key === 'top' || key === 'bottom'
          ? (visibleInset[key] as number) <= (media.height as number)
          : (visibleInset[key] as number) <= (media.width as number)),
    );
  }
  return false;
};

const isPageRecord = (
  value: unknown,
): value is ConsoleOpenedItemMediaPageRecord => {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.pageLocation === 'string' &&
    typeof record.viewportWidth === 'number' &&
    Number.isFinite(record.viewportWidth) &&
    Array.isArray(record.media) &&
    record.media.every(isMedia)
  );
};

const readRecords = (storage: Storage): ConsoleOpenedItemMediaPageRecord[] => {
  const storedValue = storage.getItem(CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY);
  if (storedValue === null) return [];
  const parsedValue: unknown = JSON.parse(storedValue);
  if (!Array.isArray(parsedValue)) throw new Error('Invalid media records');
  return parsedValue.filter(isPageRecord);
};

export const recordConsoleOpenedItemMedia = (
  storage: Storage,
  record: ConsoleOpenedItemMediaPageRecord,
): void => {
  try {
    if (!isPageRecord(record)) throw new Error('Invalid media record');
    const records = readRecords(storage);
    const previousRecord = records.find(
      (storedRecord) => storedRecord.pageLocation === record.pageLocation,
    );
    if (
      previousRecord !== undefined &&
      JSON.stringify(previousRecord) === JSON.stringify(record)
    ) {
      return;
    }
    const nextRecords = records.filter(
      (storedRecord) => storedRecord.pageLocation !== record.pageLocation,
    );
    nextRecords.push(record);
    storage.setItem(
      CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY,
      JSON.stringify(nextRecords.slice(-MAX_RECORDED_PAGE_LOCATIONS)),
    );
  } catch (cause: unknown) {
    console.warn('Failed to record the opened item media:', cause);
  }
};

export const readConsoleOpenedItemMedia = (
  storage: Storage,
  pageLocation: string,
): ConsoleOpenedItemMediaPageRecord | null => {
  try {
    return (
      readRecords(storage).find(
        (record) => record.pageLocation === pageLocation,
      ) ?? null
    );
  } catch (cause: unknown) {
    console.warn('Failed to read the opened item media:', cause);
    return null;
  }
};

export const warmConsoleOpenedItemMedia = (
  storage: Storage,
  pageLocation: string,
): void => {
  const record = readConsoleOpenedItemMedia(storage, pageLocation);
  const video = record?.media.find(
    (media): media is ConsoleOpenedItemMedia => media.kind === 'video',
  );
  if (video === undefined) return;
  retainStoredVideo(video.source);
  const itemUrl = new URL(video.source, window.location.href).searchParams.get(
    'itemUrl',
  );
  if (itemUrl === null) return;
  void warmStoredPendingConsoleItemVideos([itemUrl]).catch((cause: unknown) => {
    console.warn('Failed to warm the opened item:', cause);
  });
};
