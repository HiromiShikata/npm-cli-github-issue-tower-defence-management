import {
  buildMermaidFrameReceiverDocument,
  MERMAID_FRAME_SCRIPT_PATH,
  toInlineScriptText,
} from '../../../../../mermaidFrameInlineDocument';

export const MERMAID_FRAME_SCRIPT_URL = `${MERMAID_FRAME_SCRIPT_PATH}?v=${encodeURIComponent(__CONSOLE_BUNDLE_VERSION__)}`;

export const MERMAID_FRAME_SCRIPT_TIMEOUT_MS = 15_000;

const settleWithin = <T>(promise: Promise<T>, timeoutMs: number): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(
        new Error(
          `Mermaid frame script did not respond within ${timeoutMs} ms`,
        ),
      );
    }, timeoutMs);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (cause: unknown) => {
        clearTimeout(timer);
        reject(cause);
      },
    );
  });

const isJavaScriptResponse = (response: Response): boolean =>
  (response.headers?.get('content-type') ?? '').includes('javascript');

export type MermaidFrameDocument = {
  receiverDocument: string;
  script: string;
};

let loadedDocument: MermaidFrameDocument | null = null;
let pendingLoad: Promise<MermaidFrameDocument | null> | null = null;
const listeners = new Set<(frameDocument: MermaidFrameDocument) => void>();

export const subscribeMermaidFrameDocument = (
  listener: (frameDocument: MermaidFrameDocument) => void,
): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const readLoadedMermaidFrameDocument = (): MermaidFrameDocument | null =>
  loadedDocument;

export const loadMermaidFrameDocument = (
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<MermaidFrameDocument | null> => {
  if (loadedDocument !== null) {
    return Promise.resolve(loadedDocument);
  }
  if (pendingLoad !== null) {
    return pendingLoad;
  }
  if (typeof fetcher !== 'function') {
    return Promise.resolve(null);
  }
  const load = settleWithin(
    fetcher(MERMAID_FRAME_SCRIPT_URL).then((response) =>
      response.ok && isJavaScriptResponse(response) ? response.text() : null,
    ),
    MERMAID_FRAME_SCRIPT_TIMEOUT_MS,
  )
    .then((scriptText) => {
      if (scriptText === null) {
        return null;
      }
      const builtDocument = {
        receiverDocument: buildMermaidFrameReceiverDocument(),
        script: toInlineScriptText(scriptText),
      };
      loadedDocument = builtDocument;
      for (const listener of listeners) {
        listener(builtDocument);
      }
      return builtDocument;
    })
    .catch((cause: unknown) => {
      console.warn('Loading the Mermaid frame script failed:', cause);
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
  listeners.clear();
};
