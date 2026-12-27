import { useEffect } from 'react';
import { recordConsoleOpenedItemVideo } from '../lib/consoleOpenedItemVideoRecord';

const videoSelector = '.console-detail-body video';

const itemUrlFromVideoSource = (videoSource: string): string | null => {
  try {
    return new URL(videoSource, window.location.href).searchParams.get(
      'itemUrl',
    );
  } catch {
    return null;
  }
};

export const useConsoleOpenedItemVideoRecord = (
  itemUrl: string | null,
): void => {
  useEffect(() => {
    if (itemUrl === null) return;
    const detailBody = document.body;
    const recordedVideos = new Set<string>();
    const recordFirstMatchingVideo = (): void => {
      const firstVideo =
        detailBody.querySelector<HTMLVideoElement>(videoSelector) ??
        document.querySelector<HTMLVideoElement>('video');
      const videoSource = firstVideo?.getAttribute('src');
      if (
        videoSource === null ||
        videoSource === undefined ||
        itemUrlFromVideoSource(videoSource) !== itemUrl
      ) {
        return;
      }
      const pageLocation = window.location.pathname + window.location.hash;
      const recordKey = `${pageLocation}\u0000${videoSource}`;
      if (recordedVideos.has(recordKey)) return;
      recordedVideos.add(recordKey);
      recordConsoleOpenedItemVideo(
        window.localStorage,
        pageLocation,
        videoSource,
      );
    };

    recordFirstMatchingVideo();
    const observer = new MutationObserver(recordFirstMatchingVideo);
    observer.observe(detailBody, {
      attributes: true,
      attributeFilter: ['src'],
      childList: true,
      subtree: true,
    });
    return () => observer.disconnect();
  }, [itemUrl]);
};
