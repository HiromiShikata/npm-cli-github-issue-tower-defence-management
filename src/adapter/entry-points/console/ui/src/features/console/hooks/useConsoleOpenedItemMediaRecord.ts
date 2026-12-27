import { useEffect } from 'react';
import { recordConsoleOpenedItemMedia } from '../lib/consoleOpenedItemMediaRecord';
import { CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID } from '../lib/consoleOpenedItemMediaPreview';
import type { ConsoleOpenedItemMedia } from '../lib/consoleOpenedItemMediaPreview';

const mediaSelector =
  '.console-detail-body video, .console-detail-body img, .console-comment video, .console-comment img';

export const useConsoleOpenedItemMediaRecord = (
  itemUrl: string | null,
): void => {
  useEffect(() => {
    if (itemUrl === null) return;
    const record = (): void => {
      const media: ConsoleOpenedItemMedia[] = [];
      document
        .querySelectorAll<HTMLVideoElement | HTMLImageElement>(mediaSelector)
        .forEach((element) => {
          if (
            element.closest(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID}`) !== null
          )
            return;
          const source = element.getAttribute('src');
          if (
            source === null ||
            (!source.startsWith('/api/media?') &&
              !source.startsWith('/api/img?'))
          )
            return;
          const sourceItemUrl = new URL(
            source,
            window.location.href,
          ).searchParams.get('itemUrl');
          if (sourceItemUrl !== null && sourceItemUrl !== itemUrl) return;
          const rectangle = element.getBoundingClientRect();
          media.push({
            kind: element instanceof HTMLVideoElement ? 'video' : 'image',
            source,
            left: rectangle.left + window.scrollX,
            top: rectangle.top + window.scrollY,
            width: rectangle.width,
            height: rectangle.height,
          });
        });
      if (media.length === 0) return;
      recordConsoleOpenedItemMedia(window.localStorage, {
        pageLocation: window.location.pathname + window.location.hash,
        viewportWidth: window.innerWidth,
        media,
      });
    };
    const observeMedia = (
      mediaElement: HTMLVideoElement | HTMLImageElement,
    ): void => {
      mediaElement.addEventListener('load', record);
      mediaElement.addEventListener('loadeddata', record);
    };
    document
      .querySelectorAll<HTMLVideoElement | HTMLImageElement>(mediaSelector)
      .forEach(observeMedia);
    record();
    const observer = new MutationObserver(() => {
      document
        .querySelectorAll<HTMLVideoElement | HTMLImageElement>(mediaSelector)
        .forEach(observeMedia);
      record();
    });
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['src'],
      childList: true,
      subtree: true,
    });
    const resizeObserver =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(record);
    document
      .querySelectorAll<HTMLVideoElement | HTMLImageElement>(mediaSelector)
      .forEach((element) => resizeObserver?.observe(element));
    return () => {
      observer.disconnect();
      resizeObserver?.disconnect();
      document
        .querySelectorAll<HTMLVideoElement | HTMLImageElement>(mediaSelector)
        .forEach((element) => {
          element.removeEventListener('load', record);
          element.removeEventListener('loadeddata', record);
        });
    };
  }, [itemUrl]);
};
