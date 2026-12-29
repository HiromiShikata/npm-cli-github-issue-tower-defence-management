export const CONSOLE_OPENED_ITEM_MEDIA_STORAGE_KEY =
  'console-opened-item-media';
export const CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID =
  'console-opened-item-media-preview';

export type ConsoleOpenedItemMedia = {
  kind: 'video' | 'image';
  source: string;
  left: number;
  top: number;
  width: number;
  height: number;
  visibleInset?: {
    top: number;
    right: number;
    bottom: number;
    left: number;
  };
};

export type ConsoleOpenedItemMediaPageRecord = {
  pageLocation: string;
  viewportWidth: number;
  media: ConsoleOpenedItemMedia[];
};

export const consoleOpenedItemMediaPreviewBeforeBundle = (
  storageKey: string,
  previewId: string,
): void => {
  try {
    if (document.getElementById(previewId) !== null) return;
    const parsedRecords: unknown = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '[]',
    );
    if (!Array.isArray(parsedRecords)) throw new Error('Invalid media records');
    const records = parsedRecords.map((record) => {
      if (
        typeof record !== 'object' ||
        record === null ||
        typeof record.pageLocation !== 'string' ||
        typeof record.viewportWidth !== 'number' ||
        !Number.isFinite(record.viewportWidth) ||
        !Array.isArray(record.media)
      ) {
        throw new Error('Invalid media record');
      }
      const media = (record.media as unknown[]).flatMap((mediaRecord) => {
        const mediaRecordValue = mediaRecord as Record<string, unknown> | null;
        if (
          mediaRecordValue === null ||
          typeof mediaRecordValue !== 'object' ||
          (mediaRecordValue.kind !== 'video' &&
            mediaRecordValue.kind !== 'image') ||
          typeof mediaRecordValue.source !== 'string' ||
          typeof mediaRecordValue.left !== 'number' ||
          !Number.isFinite(mediaRecordValue.left) ||
          typeof mediaRecordValue.top !== 'number' ||
          !Number.isFinite(mediaRecordValue.top) ||
          typeof mediaRecordValue.width !== 'number' ||
          !Number.isFinite(mediaRecordValue.width) ||
          mediaRecordValue.width <= 0 ||
          typeof mediaRecordValue.height !== 'number' ||
          !Number.isFinite(mediaRecordValue.height) ||
          mediaRecordValue.height <= 0
        ) {
          throw new Error('Invalid media record');
        }
        if (mediaRecordValue.visibleInset !== undefined) {
          const visibleInset = mediaRecordValue.visibleInset as Record<
            string,
            unknown
          > | null;
          if (
            visibleInset === null ||
            typeof visibleInset !== 'object' ||
            !['top', 'right', 'bottom', 'left'].every(
              (key) =>
                typeof visibleInset[key] === 'number' &&
                Number.isFinite(visibleInset[key]) &&
                (visibleInset[key] as number) >= 0 &&
                (key === 'top' || key === 'bottom'
                  ? (visibleInset[key] as number) <=
                    (mediaRecordValue.height as number)
                  : (visibleInset[key] as number) <=
                    (mediaRecordValue.width as number)),
            )
          ) {
            throw new Error('Invalid media record');
          }
        }
        if (
          !mediaRecordValue.source.startsWith('/api/media?') &&
          !mediaRecordValue.source.startsWith('/api/img?')
        ) {
          return [];
        }
        return [
          {
            kind: mediaRecordValue.kind as 'video' | 'image',
            source: mediaRecordValue.source as string,
            left: mediaRecordValue.left as number,
            top: mediaRecordValue.top as number,
            width: mediaRecordValue.width as number,
            height: mediaRecordValue.height as number,
            ...(mediaRecordValue.visibleInset === undefined
              ? {}
              : {
                  visibleInset: mediaRecordValue.visibleInset as {
                    top: number;
                    right: number;
                    bottom: number;
                    left: number;
                  },
                }),
          },
        ];
      });
      return { ...record, media };
    });
    const record = records.find(
      (candidate) =>
        candidate.pageLocation === location.pathname + location.hash &&
        candidate.viewportWidth === window.innerWidth,
    );
    if (record === undefined || record.media.length === 0) return;
    const preview = document.createElement('div');
    preview.id = previewId;
    preview.className = 'console-detail-body';
    preview.style.position = 'absolute';
    preview.style.left = '0';
    preview.style.top = '0';
    preview.style.width = '0';
    preview.style.height = '0';
    preview.style.margin = '0';
    preview.style.padding = '0';
    preview.style.pointerEvents = 'none';
    preview.style.overflow = 'visible';
    preview.style.zIndex = '2147483647';
    let startedVideo: HTMLVideoElement | undefined;
    for (const mediaRecord of record.media) {
      const element = document.createElement(
        mediaRecord.kind === 'video' ? 'video' : 'img',
      );
      if (element instanceof HTMLVideoElement) {
        element.controls = true;
        element.preload = 'auto';
        startedVideo ??= element;
      }
      element.src = mediaRecord.source;
      element.style.position = 'absolute';
      element.style.left = `${mediaRecord.left}px`;
      element.style.top = `${mediaRecord.top}px`;
      element.style.width = `${mediaRecord.width}px`;
      element.style.height = `${mediaRecord.height}px`;
      element.style.maxWidth = 'none';
      element.style.maxHeight = 'none';
      element.style.margin = '0px';
      element.style.boxSizing = 'border-box';
      if (mediaRecord.visibleInset !== undefined) {
        const { top, right, bottom, left } = mediaRecord.visibleInset;
        element.style.clipPath = `inset(${top}px ${right}px ${bottom}px ${left}px)`;
      }
      preview.append(element);
    }
    document.documentElement.append(preview);
    if (startedVideo !== undefined)
      window.consoleOpenedItemStartedVideo = startedVideo;
    const remove = (): void => preview.remove();
    ['pointerdown', 'keydown', 'wheel'].forEach((eventName) => {
      document.addEventListener(eventName, remove, { once: true });
    });
    ['hashchange', 'popstate'].forEach((eventName) => {
      window.addEventListener(eventName, remove, { once: true });
    });
  } catch (cause) {
    console.warn('Failed to display the opened item media preview:', cause);
  }
};

export const removeConsoleOpenedItemMediaPreview = (): void => {
  document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID)?.remove();
};

export const removeConsoleOpenedItemMediaPreviewSources = (
  sources: readonly string[],
): void => {
  const sourceSet = new Set(sources);
  const preview = document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID);
  if (preview === null) return;
  preview
    .querySelectorAll<HTMLVideoElement | HTMLImageElement>('video, img')
    .forEach((media) => {
      if (sourceSet.has(media.getAttribute('src') ?? '')) media.remove();
    });
  if (preview.querySelector('video, img') === null) preview.remove();
};
