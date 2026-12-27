import { warmStoredPendingConsoleItemVideos } from './consoleItemDetailPrefetch';
import { CONSOLE_OPENED_ITEM_VIDEO_STORAGE_KEY } from './consoleOpenedItemVideoStart';
import { retainStoredVideo } from './consoleVideoPrefetch';

const MAX_RECORDED_PAGE_LOCATIONS = 20;

type OpenedItemVideoRecord = {
  pageLocation: string;
  videoSource: string;
};

const readRecords = (storage: Storage): OpenedItemVideoRecord[] => {
  const storedValue = storage.getItem(CONSOLE_OPENED_ITEM_VIDEO_STORAGE_KEY);
  if (storedValue === null) return [];
  const parsedValue: unknown = JSON.parse(storedValue);
  if (!Array.isArray(parsedValue)) throw new Error('Invalid video records');
  if (
    parsedValue.some(
      (record) =>
        typeof record !== 'object' ||
        record === null ||
        typeof (record as { pageLocation?: unknown }).pageLocation !==
          'string' ||
        typeof (record as { videoSource?: unknown }).videoSource !== 'string',
    )
  ) {
    throw new Error('Invalid video records');
  }
  return parsedValue as OpenedItemVideoRecord[];
};

export const recordConsoleOpenedItemVideo = (
  storage: Storage,
  pageLocation: string,
  videoSource: string,
): void => {
  try {
    const records = readRecords(storage).filter(
      (record) => record.pageLocation !== pageLocation,
    );
    records.push({ pageLocation, videoSource });
    storage.setItem(
      CONSOLE_OPENED_ITEM_VIDEO_STORAGE_KEY,
      JSON.stringify(records.slice(-MAX_RECORDED_PAGE_LOCATIONS)),
    );
  } catch (cause: unknown) {
    console.warn('Failed to record the opened item video:', cause);
  }
};

export const readConsoleOpenedItemVideo = (
  storage: Storage,
  pageLocation: string,
): string | null => {
  try {
    return (
      readRecords(storage).find(
        (record) => record.pageLocation === pageLocation,
      )?.videoSource ?? null
    );
  } catch (cause: unknown) {
    console.warn('Failed to read the opened item video:', cause);
    return null;
  }
};

export const warmConsoleOpenedItemVideo = (
  storage: Storage,
  pageLocation: string,
): void => {
  const videoSource = readConsoleOpenedItemVideo(storage, pageLocation);
  if (videoSource === null) return;
  retainStoredVideo(videoSource);
  const itemUrl = new URL(videoSource, window.location.href).searchParams.get(
    'itemUrl',
  );
  if (itemUrl === null) return;
  void warmStoredPendingConsoleItemVideos([itemUrl]).catch((cause: unknown) => {
    console.warn('Failed to warm the opened item:', cause);
  });
};
