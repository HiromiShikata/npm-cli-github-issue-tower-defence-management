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

const appendConsoleBundleScript = (): void => {
  const bundleScript = document.querySelector<HTMLScriptElement>(
    'script[data-console-bundle]',
  );
  if (bundleScript === null) {
    throw new Error('Console bundle script was not found');
  }
  const bundlePath = bundleScript.getAttribute('src');
  if (bundlePath === null) {
    throw new Error('Console bundle script source was not found');
  }
  const moduleScript = document.createElement('script');
  moduleScript.type = 'module';
  moduleScript.setAttribute('crossorigin', '');
  moduleScript.setAttribute('src', bundlePath);
  document.body.append(moduleScript);
};

export const deferConsoleBundleUntilPreviewVideo = (html: string): string => {
  const moduleScriptPattern =
    /<script type="module" crossorigin src="(\/assets\/index-[A-Za-z0-9_-]+\.js)"><\/script>/;
  const moduleScript = html.match(moduleScriptPattern);
  if (moduleScript === null) return html;
  const [, bundlePath] = moduleScript;
  const inlineScript = `(${startConsoleBundleAfterPreviewVideo.toString()})(window.consoleOpenedItemStartedVideo, ${CONSOLE_PREVIEW_VIDEO_WAIT_LIMIT_MS}, ${appendConsoleBundleScript.toString()});`;
  return html
    .replace(
      moduleScriptPattern,
      '',
    )
    .replace(
      '</head>',
      `<link rel="modulepreload" crossorigin href="${bundlePath}"></head>`,
    )
    .replace(
      '</body>',
      `<script type="text/plain" data-console-bundle src="${bundlePath}"></script><script>${inlineScript}</script></body>`,
    );
};
