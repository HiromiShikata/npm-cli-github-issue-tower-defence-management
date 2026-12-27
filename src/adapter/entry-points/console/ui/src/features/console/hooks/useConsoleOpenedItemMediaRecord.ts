import { useEffect } from 'react';
import type {
  ConsoleOpenedItemMedia,
  ConsoleOpenedItemMediaPageRecord,
} from '../lib/consoleOpenedItemMediaPreview';
import { CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID } from '../lib/consoleOpenedItemMediaPreview';
import { recordConsoleOpenedItemMedia } from '../lib/consoleOpenedItemMediaRecord';

const mediaSelector =
  '.console-detail-body video, .console-detail-body img, .console-comment video, .console-comment img';

export const useConsoleOpenedItemMediaRecord = (
  itemUrl: string | null,
): void => {
  useEffect(() => {
    if (itemUrl === null) return;
    let lastRecord: string | null = null;
    const resizeObserver =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => record());
    const record = (): void => {
      const media: ConsoleOpenedItemMedia[] = [];
      const clippingRectangles = new Map<Element, DOMRect | null>();
      const getClippingRectangle = (ancestor: Element): DOMRect | null => {
        const cachedRectangle = clippingRectangles.get(ancestor);
        if (cachedRectangle !== undefined) return cachedRectangle;
        const computedStyle = window.getComputedStyle(ancestor);
        const isClipping = [
          computedStyle.overflow,
          computedStyle.overflowX,
          computedStyle.overflowY,
        ].some((overflow) => overflow !== '' && overflow !== 'visible');
        const rectangle = isClipping ? ancestor.getBoundingClientRect() : null;
        clippingRectangles.set(ancestor, rectangle);
        return rectangle;
      };
      const getVisibleInset = (
        element: Element,
        rectangle: DOMRect,
      ): NonNullable<ConsoleOpenedItemMedia['visibleInset']> => {
        const clippingRectanglesToApply: DOMRect[] = [
          {
            left: 0,
            top: 0,
            right: window.innerWidth,
            bottom: window.innerHeight,
          } as DOMRect,
        ];
        let ancestor = element.parentElement;
        while (ancestor !== null) {
          const clippingRectangle = getClippingRectangle(ancestor);
          if (clippingRectangle !== null)
            clippingRectanglesToApply.push(clippingRectangle);
          ancestor = ancestor.parentElement;
        }
        return {
          top: Math.min(
            rectangle.height,
            Math.max(
              0,
              ...clippingRectanglesToApply.map(
                (clippingRectangle) => clippingRectangle.top - rectangle.top,
              ),
            ),
          ),
          right: Math.min(
            rectangle.width,
            Math.max(
              0,
              ...clippingRectanglesToApply.map(
                (clippingRectangle) =>
                  rectangle.right - clippingRectangle.right,
              ),
            ),
          ),
          bottom: Math.min(
            rectangle.height,
            Math.max(
              0,
              ...clippingRectanglesToApply.map(
                (clippingRectangle) =>
                  rectangle.bottom - clippingRectangle.bottom,
              ),
            ),
          ),
          left: Math.min(
            rectangle.width,
            Math.max(
              0,
              ...clippingRectanglesToApply.map(
                (clippingRectangle) => clippingRectangle.left - rectangle.left,
              ),
            ),
          ),
        };
      };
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
          if (rectangle.width <= 0 || rectangle.height <= 0) return;
          media.push({
            kind: element instanceof HTMLVideoElement ? 'video' : 'image',
            source,
            left: rectangle.left + window.scrollX,
            top: rectangle.top + window.scrollY,
            width: rectangle.width,
            height: rectangle.height,
            visibleInset: getVisibleInset(element, rectangle),
          });
        });
      if (media.length === 0) return;
      const nextRecord: ConsoleOpenedItemMediaPageRecord = {
        pageLocation: window.location.pathname + window.location.hash,
        viewportWidth: window.innerWidth,
        media,
      };
      const serializedRecord = JSON.stringify(nextRecord);
      if (serializedRecord === lastRecord) return;
      lastRecord = serializedRecord;
      recordConsoleOpenedItemMedia(window.localStorage, nextRecord);
    };
    const observeMedia = (element: Element): void => {
      if (
        (element instanceof HTMLVideoElement ||
          element instanceof HTMLImageElement) &&
        element.closest(`#${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID}`) === null
      ) {
        resizeObserver?.observe(element);
      }
    };
    const observeExistingMedia = (): void => {
      document
        .querySelectorAll<HTMLVideoElement | HTMLImageElement>(mediaSelector)
        .forEach(observeMedia);
    };
    const handleMediaLoad = (event: Event): void => {
      if (
        event.target instanceof HTMLVideoElement ||
        event.target instanceof HTMLImageElement
      ) {
        record();
      }
    };
    const observer = new MutationObserver(() => {
      observeExistingMedia();
      record();
    });
    document.addEventListener('load', handleMediaLoad, true);
    document.addEventListener('loadeddata', handleMediaLoad, true);
    observer.observe(document.body, {
      attributes: true,
      attributeFilter: ['src'],
      childList: true,
      subtree: true,
    });
    observeExistingMedia();
    record();
    return () => {
      observer.disconnect();
      resizeObserver?.disconnect();
      document.removeEventListener('load', handleMediaLoad, true);
      document.removeEventListener('loadeddata', handleMediaLoad, true);
    };
  }, [itemUrl]);
};
