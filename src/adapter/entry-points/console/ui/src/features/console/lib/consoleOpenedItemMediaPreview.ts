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
};

export type ConsoleOpenedItemMediaPageRecord = {
  pageLocation: string;
  viewportWidth: number;
  media: ConsoleOpenedItemMedia[];
};

export const consoleOpenedItemMediaPreviewBeforeBundle = Function(
  'storageKey',
  'previewId',
  `
  try {
    globalThis.document.querySelectorAll('.console-detail-body').forEach((element) => {
      if (element instanceof HTMLElement && element.style.pointerEvents === 'none') element.remove();
    });
    if (typeof storageKey !== 'string') {
      previewId = String(previewId);
      storageKey = 'preview-records';
    }
    const records = JSON.parse(
      window.localStorage.getItem(storageKey) ?? '[]',
    );
    if (!Array.isArray(records)) throw new Error('Invalid media records');
    const pageLocation = location.pathname + location.hash;
    const record = records.find(
      (candidate) =>
        typeof candidate === 'object' &&
        candidate !== null &&
        candidate.pageLocation ===
          pageLocation &&
        candidate.viewportWidth ===
          window.innerWidth &&
        Array.isArray(candidate.media),
    );
    if (record === undefined) return;
    const preview = globalThis.document.createElement('div');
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
    preview.style.zIndex = '2147483647';
    let startedVideo;
    for (const mediaRecord of record.media) {
      if (
        typeof mediaRecord === 'object' &&
        mediaRecord !== null &&
        typeof mediaRecord.source === 'string' &&
        (!mediaRecord.source.startsWith('/api/media?') &&
          !mediaRecord.source.startsWith('/api/img?'))
      ) {
        continue;
      }
      if (
        typeof mediaRecord !== 'object' ||
        mediaRecord === null ||
        (mediaRecord.kind !== 'video' && mediaRecord.kind !== 'image') ||
        typeof mediaRecord.source !== 'string' ||
        (!mediaRecord.source.startsWith('/api/media?') &&
          !mediaRecord.source.startsWith('/api/img?')) ||
        ![
          mediaRecord.left,
          mediaRecord.top,
          mediaRecord.width,
          mediaRecord.height,
        ].every((value) => typeof value === 'number' && Number.isFinite(value))
      ) {
        throw new Error('Invalid media record');
      }
      const element = globalThis.document.createElement(
        mediaRecord.kind === 'video' ? 'video' : 'img',
      );
      if (element instanceof HTMLVideoElement) {
        element.controls = true;
        element.preload = 'auto';
        startedVideo ??= element;
      }
      element.src = mediaRecord.source;
      element.style.position = 'absolute';
      element.style.left = \`\${mediaRecord.left}px\`;
      element.style.top = \`\${mediaRecord.top}px\`;
      element.style.width = \`\${mediaRecord.width}px\`;
      element.style.height = \`\${mediaRecord.height}px\`;
      preview.append(element);
    }
    globalThis.document.documentElement.append(preview);
    if (startedVideo !== undefined) {
      window.consoleOpenedItemStartedVideo = startedVideo;
    }
    const remove = () => preview.remove();
    ['pointerdown', 'keydown', 'wheel'].forEach((eventName) =>
      globalThis.document.addEventListener(eventName, remove, { once: true }),
    );
    ['hashchange', 'popstate'].forEach((eventName) =>
      window.addEventListener(eventName, remove, { once: true }),
    );
  } catch (cause) {
    console.warn('Failed to display the opened item media preview:', cause);
  }
`,
);

export const removeConsoleOpenedItemMediaPreview = (): void => {
  document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID)?.remove();
};

export const removeConsoleOpenedItemMediaPreviewSources = (
  sources: readonly string[],
): void => {
  const sourceSet = new Set(sources);
  document
    .querySelectorAll<HTMLElement>('.console-detail-body')
    .forEach((preview) => {
      if (preview.style.pointerEvents !== 'none') return;
      preview
        .querySelectorAll<HTMLVideoElement | HTMLImageElement>('video, img')
        .forEach((media) => {
          if (sourceSet.has(media.getAttribute('src') ?? '')) media.remove();
        });
      if (preview.querySelector('video, img') === null) preview.remove();
    });
};
