export const CONSOLE_OPENED_ITEM_VIDEO_STORAGE_KEY =
  'console-opened-item-videos';

export const consoleOpenedItemVideoStartBeforeBundle = (
  storageKey: string,
): void => {
  try {
    const pageLocation = window.location.pathname + window.location.hash;
    const records: unknown = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '[]',
    );
    if (!Array.isArray(records)) throw new Error('Invalid video records');
    for (const record of records as unknown[]) {
      if (
        typeof record !== 'object' ||
        record === null ||
        !('pageLocation' in record) ||
        record.pageLocation !== pageLocation ||
        !('videoSource' in record) ||
        typeof record.videoSource !== 'string'
      ) {
        continue;
      }
      const video = document.createElement('video');
      video.controls = true;
      video.preload = 'auto';
      video.src = record.videoSource;
      video.load();
      window.consoleOpenedItemStartedVideo = video;
      return;
    }
  } catch (cause: unknown) {
    console.warn('Failed to start the opened item video:', cause);
  }
};
