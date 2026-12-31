import {
  buildMermaidFrameReceiverDocument,
  toInlineScriptText,
} from '../../../../../mermaidFrameInlineDocument';
import {
  loadMermaidFrameDocument,
  MERMAID_FRAME_SCRIPT_TIMEOUT_MS,
  MERMAID_FRAME_SCRIPT_URL,
  readLoadedMermaidFrameDocument,
  resetMermaidFrameDocumentLoaderForTest,
} from './mermaidFrameDocumentLoader';

const respond = (
  body: string,
  ok = true,
  contentType = 'text/javascript; charset=utf-8',
): Promise<Response> =>
  Promise.resolve({
    ok,
    headers: new Headers({ 'content-type': contentType }),
    text: () => Promise.resolve(body),
  } as Response);

describe('loadMermaidFrameDocument', () => {
  beforeEach(() => {
    resetMermaidFrameDocumentLoaderForTest();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('settles to no document when the frame script fetch never responds', async () => {
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn(() => new Promise<Response>(() => undefined));

      const pending = loadMermaidFrameDocument(fetcher);
      jest.advanceTimersByTime(MERMAID_FRAME_SCRIPT_TIMEOUT_MS);

      await expect(pending).resolves.toBeNull();
      expect(readLoadedMermaidFrameDocument()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles to no document when the frame script body never finishes after the headers arrive', async () => {
    jest.useFakeTimers();
    try {
      const fetcher = jest.fn(() =>
        Promise.resolve({
          ok: true,
          headers: new Headers({
            'content-type': 'text/javascript; charset=utf-8',
          }),
          text: () => new Promise<string>(() => undefined),
        } as Response),
      );

      const pending = loadMermaidFrameDocument(fetcher);
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
      jest.advanceTimersByTime(MERMAID_FRAME_SCRIPT_TIMEOUT_MS);

      await expect(pending).resolves.toBeNull();
      expect(readLoadedMermaidFrameDocument()).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns the receiver document and separately returns the inline body script', async () => {
    const script = 'window.frameLoaded = "</script>";\r\n';
    const fetcher = jest.fn(() => respond(script));

    const first = await loadMermaidFrameDocument(fetcher);
    const second = await loadMermaidFrameDocument(fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(MERMAID_FRAME_SCRIPT_URL);
    expect(first).toEqual({
      receiverDocument: buildMermaidFrameReceiverDocument(),
      script: toInlineScriptText(script),
    });
    expect(first?.receiverDocument).not.toContain(script);
    expect(second).toBe(first);
    expect(readLoadedMermaidFrameDocument()).toBe(first);
  });

  it('asks for the script of this build, so a copy cached by an older build is not used', async () => {
    const requests: string[] = [];
    const fetcher = (url: RequestInfo | URL): Promise<Response> => {
      requests.push(String(url));
      return respond('x');
    };

    await loadMermaidFrameDocument(fetcher);

    const requested = requests[0];
    expect(requested).toBe(MERMAID_FRAME_SCRIPT_URL);
    expect(requested).toMatch(
      /^\/assets\/mermaid-frame\.js\?v=[A-Za-z0-9_.-]{4,64}$/,
    );
  });

  it('gives null when only an older build copy is cached and the network is gone', async () => {
    jest.spyOn(console, 'warn').mockImplementation(() => {});
    const cacheKeyedByVersion = (url: string): Promise<Response> =>
      url === MERMAID_FRAME_SCRIPT_URL
        ? Promise.reject(new Error('offline'))
        : respond('old build script');

    const result = await loadMermaidFrameDocument((url) =>
      cacheKeyedByVersion(String(url)),
    );

    expect(result).toBeNull();
  });

  it('shares one request between concurrent callers', async () => {
    const fetcher = jest.fn(() => respond('x'));

    await Promise.all([
      loadMermaidFrameDocument(fetcher),
      loadMermaidFrameDocument(fetcher),
    ]);

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('gives null and keeps nothing when the script cannot be fetched', async () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = jest.fn(() => Promise.reject(new Error('offline')));

    expect(await loadMermaidFrameDocument(failing)).toBeNull();
    expect(readLoadedMermaidFrameDocument()).toBeNull();
    expect(warn).toHaveBeenCalled();
  });

  it('gives null when the server answers with an error status', async () => {
    const notFound = jest.fn(() => respond('missing', false));

    expect(await loadMermaidFrameDocument(notFound)).toBeNull();
    expect(readLoadedMermaidFrameDocument()).toBeNull();
  });

  it('gives null when the browser has no fetch', async () => {
    expect(await loadMermaidFrameDocument(undefined)).toBeNull();
  });

  it('gives null when the service worker answers with the cached HTML shell', async () => {
    const result = await loadMermaidFrameDocument(() =>
      respond('<html></html>', true, 'text/html; charset=utf-8'),
    );

    expect(result).toBeNull();
    expect(readLoadedMermaidFrameDocument()).toBeNull();
  });
});
