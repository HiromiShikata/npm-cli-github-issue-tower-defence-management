export const CONSOLE_PREVIEW_VIDEO_WAIT_LIMIT_MS = 300;

export const startConsoleBundleAfterPreviewVideo = (
  video: HTMLVideoElement | undefined,
  waitLimitMs: number,
  startBundle: () => void,
): void => {
  let started = false;

  const start = (): void => {
    if (started) return;
    started = true;
    startBundle();
  };

  if (video === undefined || video.readyState >= 2) {
    start();
    return;
  }

  const waitTimer = window.setTimeout(start, waitLimitMs);
  const startWhenPreviewVideoChanges = (): void => {
    window.clearTimeout(waitTimer);
    start();
  };
  video.addEventListener('loadeddata', startWhenPreviewVideoChanges, {
    once: true,
  });
  video.addEventListener('error', startWhenPreviewVideoChanges, { once: true });
};

export const deferConsoleBundleUntilPreviewVideo = (html: string): string => {
  const moduleScriptPattern =
    /<script type="module" crossorigin src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"><\/script>/;
  const moduleScript = html.match(moduleScriptPattern);
  if (moduleScript === null) return html;
  const [, bundlePath] = moduleScript;
  const inlineScript = `(${startConsoleBundleAfterPreviewVideo.toString()})(window.consoleOpenedItemStartedVideo, ${CONSOLE_PREVIEW_VIDEO_WAIT_LIMIT_MS}, () => import("${bundlePath}"));`;
  return html.replace(
    moduleScriptPattern,
    `<link rel="modulepreload" crossorigin href="${bundlePath}"><script>${inlineScript}</script>`,
  );
};
