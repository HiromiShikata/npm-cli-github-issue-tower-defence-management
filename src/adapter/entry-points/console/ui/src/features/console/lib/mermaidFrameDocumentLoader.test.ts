import {
  loadMermaidFrameDocument,
  MERMAID_FRAME_SCRIPT_URL,
  readLoadedMermaidFrameDocument,
  resetMermaidFrameDocumentLoaderForTest,
} from './mermaidFrameDocumentLoader';

const respond = (body: string, ok = true): Promise<Response> =>
  Promise.resolve({ ok, text: () => Promise.resolve(body) } as Response);

describe('loadMermaidFrameDocument', () => {
  beforeEach(() => {
    resetMermaidFrameDocumentLoaderForTest();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('builds the frame document from the frame script and keeps it for later frames', async () => {
    const fetcher = jest.fn(() => respond('window.frameLoaded = true;'));

    const first = await loadMermaidFrameDocument(fetcher);
    const second = await loadMermaidFrameDocument(fetcher);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(MERMAID_FRAME_SCRIPT_URL);
    expect(first).toContain('<script>window.frameLoaded = true;</script>');
    expect(second).toBe(first);
    expect(readLoadedMermaidFrameDocument()).toBe(first);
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
});
