import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';
import { retainStoredVideo } from './consoleVideoPrefetch';
import {
  CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY,
  type ConsoleOpenedItemMedia,
  type ConsoleOpenedItemMediaPageRecord,
} from './consoleOpenedItemMediaPreview';

const MAX_RECORDED_PAGE_LOCATIONS = 20;

const readRecords = (storage: Storage): ConsoleOpenedItemMediaPageRecord[] => {
  const storedValue = storage.getItem(CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY);
  if (storedValue === null) return [];
  const parsedValue: unknown = JSON.parse(storedValue);
  if (!Array.isArray(parsedValue)) throw new Error('Invalid media records');
  return parsedValue as ConsoleOpenedItemMediaPageRecord[];
};

export const recordConsoleOpenedItemMedia = (
  storage: Storage,
  record: ConsoleOpenedItemMediaPageRecord,
): void => {
  try {
    const records = readRecords(storage).filter(
      (storedRecord) => storedRecord.pageLocation !== record.pageLocation,
    );
    records.push(record);
    storage.setItem(
      CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY,
      JSON.stringify(records.slice(-MAX_RECORDED_PAGE_LOCATIONS)),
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
