import {
  buildMermaidFrameDocument,
  MERMAID_FRAME_SCRIPT_PATH,
} from '../../../../../mermaidFrameInlineDocument';

export const MERMAID_FRAME_SCRIPT_URL = `${MERMAID_FRAME_SCRIPT_PATH}?v=${encodeURIComponent(__CONSOLE_BUNDLE_VERSION__)}`;

const isJavaScriptResponse = (response: Response): boolean =>
  (response.headers?.get('content-type') ?? '').includes('javascript');

let loadedDocument: string | null = null;
let pendingLoad: Promise<string | null> | null = null;
const listeners = new Set<(frameDocument: string | null) => void>();
export type MermaidFrameDocumentLoadStatus =
  'idle' | 'pending' | 'ready' | 'failed';
let loadStatus: MermaidFrameDocumentLoadStatus = 'idle';

export const subscribeMermaidFrameDocument = (
  listener: (frameDocument: string | null) => void,
): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const readLoadedMermaidFrameDocument = (): string | null =>
  loadedDocument;

export const readMermaidFrameDocumentLoadStatus =
  (): MermaidFrameDocumentLoadStatus => loadStatus;

const notifyLoadFailed = (): void => {
  loadStatus = 'failed';
  for (const listener of listeners) listener(null);
};

export const markMermaidFrameDocumentLoadPending = (): void => {
  if (loadedDocument === null && loadStatus === 'idle') loadStatus = 'pending';
};

export const loadMermaidFrameDocument = (
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<string | null> => {
  if (loadedDocument !== null) {
    loadStatus = 'ready';
    return Promise.resolve(loadedDocument);
  }
  if (pendingLoad !== null) {
    return pendingLoad;
  }
  if (typeof fetcher !== 'function') {
    notifyLoadFailed();
    return Promise.resolve(null);
  }
  loadStatus = 'pending';
  const load = fetcher(MERMAID_FRAME_SCRIPT_URL)
    .then((response) =>
      response.ok !== false &&
      (response.headers === undefined || isJavaScriptResponse(response))
        ? response.text()
        : null,
    )
    .then((scriptText) => {
      if (scriptText === null) {
        notifyLoadFailed();
        return null;
      }
      const builtDocument = buildMermaidFrameDocument(scriptText);
      loadedDocument = builtDocument;
      loadStatus = 'ready';
      for (const listener of listeners) {
        listener(builtDocument);
      }
      return builtDocument;
    })
    .catch((cause: unknown) => {
      console.warn('Loading the Mermaid frame script failed:', cause);
      notifyLoadFailed();
      return null;
    })
    .finally(() => {
      pendingLoad = null;
    });
  pendingLoad = load;
  return load;
};

export const resetMermaidFrameDocumentLoaderForTest = (): void => {
  loadedDocument = null;
  pendingLoad = null;
  loadStatus = 'idle';
  listeners.clear();
};
