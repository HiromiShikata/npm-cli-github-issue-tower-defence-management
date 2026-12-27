import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import {
  CONSOLE_PREVIEW_VIDEO_WAIT_LIMIT_MS,
  deferConsoleBundleUntilPreviewVideo,
  startConsoleBundleAfterPreviewVideo,
} from './consoleBundleBoot';

const videoWithReadyState = (readyState: number): HTMLVideoElement => {
  const video = document.createElement('video');
  Object.defineProperty(video, 'readyState', {
    configurable: true,
    value: readyState,
  });
  return video;
};

const builtIndexHtml = (): string =>
  '<!doctype html><html><head><meta charset="utf-8"></head><body><div id="root"></div><script type="module" crossorigin src="/assets/index-HASH.js"></script></body></html>';

const uninstrumentedConsoleBundleBoot = (): {
  deferConsoleBundleUntilPreviewVideo: (html: string) => string;
} => {
  const source = fs.readFileSync(
    path.join(__dirname, 'consoleBundleBoot.ts'),
    'utf8',
  );
  const transpiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const exports: {
    deferConsoleBundleUntilPreviewVideo?: (html: string) => string;
  } = {};
  new Function('exports', transpiled)(exports);
  if (exports.deferConsoleBundleUntilPreviewVideo === undefined) {
    throw new Error('deferConsoleBundleUntilPreviewVideo was not exported');
  }
  return {
    deferConsoleBundleUntilPreviewVideo:
      exports.deferConsoleBundleUntilPreviewVideo,
  };
};

describe('console bundle boot', () => {
  afterEach(() => {
    jest.useRealTimers();
    delete window.consoleOpenedItemStartedVideo;
  });

  it('uses the 300ms preview wait limit', () => {
    expect(CONSOLE_PREVIEW_VIDEO_WAIT_LIMIT_MS).toBe(300);
  });

  it.each([
    ['without a preview video', undefined],
    ['when the preview video already has data', videoWithReadyState(2)],
  ])('starts synchronously %s', (_caseName, video) => {
    const startBundle = jest.fn();

    startConsoleBundleAfterPreviewVideo(video, 300, startBundle);

    expect(startBundle).toHaveBeenCalledTimes(1);
  });

  it.each(['loadeddata', 'error'])(
    'starts once on preview video %s',
    (eventName) => {
      jest.useFakeTimers();
      const video = videoWithReadyState(1);
      const startBundle = jest.fn();

      startConsoleBundleAfterPreviewVideo(video, 300, startBundle);
      video.dispatchEvent(new Event(eventName));
      video.dispatchEvent(new Event(eventName));
      jest.advanceTimersByTime(300);

      expect(startBundle).toHaveBeenCalledTimes(1);
    },
  );

  it('starts once when the preview wait limit elapses', () => {
    jest.useFakeTimers();
    const video = videoWithReadyState(1);
    const startBundle = jest.fn();

    startConsoleBundleAfterPreviewVideo(video, 300, startBundle);
    jest.advanceTimersByTime(299);
    expect(startBundle).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    video.dispatchEvent(new Event('loadeddata'));

    expect(startBundle).toHaveBeenCalledTimes(1);
  });

  it('executes the generated inline script only after preview video data is available', () => {
    const html =
      uninstrumentedConsoleBundleBoot().deferConsoleBundleUntilPreviewVideo(
        builtIndexHtml(),
      );
    const inlineScript = html.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
    const bundlePath = html.match(/(?:src|href)="(\/assets\/[^"]+)"/g);
    const video = videoWithReadyState(1);
    const startedBundles: string[] = [];

    expect(html).toContain(
      '<link rel="modulepreload" crossorigin href="/assets/index-HASH.js">',
    );
    expect(html).not.toContain(
      '<script type="module" crossorigin src="/assets/index-HASH.js"></script>',
    );
    expect(bundlePath).toEqual(['href="/assets/index-HASH.js"']);
    expect(inlineScript).toBeDefined();
    window.consoleOpenedItemStartedVideo = video;

    const executableScript = inlineScript!.replace(
      /import\(\s*(['"])\/assets\/index-HASH\.js\1\s*\)/,
      "recordBundleStart('/assets/index-HASH.js')",
    );
    new Function('recordBundleStart', executableScript)((bundlePath: string) =>
      startedBundles.push(bundlePath),
    );

    expect(startedBundles).toEqual([]);
    video.dispatchEvent(new Event('loadeddata'));
    expect(startedBundles).toEqual(['/assets/index-HASH.js']);
  });

  it('leaves development HTML without the built module script unchanged', () => {
    const html = '<!doctype html><html><head></head><body></body></html>';

    expect(deferConsoleBundleUntilPreviewVideo(html)).toBe(html);
  });

  it.each([
    [
      'the mermaid frame bundle',
      '<!doctype html><html><body><script type="module" crossorigin src="/assets/mermaid-frame.js"></script></body></html>',
    ],
    [
      'a module script path containing a quote',
      '<!doctype html><html><body><script type="module" crossorigin src="/assets/index-foo\"bar.js"></script></body></html>',
    ],
    [
      'a module script path containing a less-than sign',
      '<!doctype html><html><body><script type="module" crossorigin src="/assets/index-foo<bar.js"></script></body></html>',
    ],
  ])('leaves HTML with %s unchanged', (_caseName, html) => {
    expect(deferConsoleBundleUntilPreviewVideo(html)).toBe(html);
  });
});
