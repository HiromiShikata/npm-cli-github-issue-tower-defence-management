import {
  buildMermaidFrameDocument,
  MERMAID_FRAME_SCRIPT_PATH,
} from '../../../../../mermaidFrameInlineDocument';

// The version in the URL keeps a copy cached by an older build (a different
// script, so a different CSP hash) from ever being used as the frame document.
export const MERMAID_FRAME_SCRIPT_URL = `${MERMAID_FRAME_SCRIPT_PATH}?v=${encodeURIComponent(__CONSOLE_BUNDLE_VERSION__)}`;

let loadedDocument: string | null = null;
let pendingLoad: Promise<string | null> | null = null;
const listeners = new Set<(frameDocument: string) => void>();

export const subscribeMermaidFrameDocument = (
  listener: (frameDocument: string) => void,
): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const readLoadedMermaidFrameDocument = (): string | null =>
  loadedDocument;

export const loadMermaidFrameDocument = (
  fetcher: typeof fetch | undefined = globalThis.fetch,
): Promise<string | null> => {
  if (loadedDocument !== null) {
    return Promise.resolve(loadedDocument);
  }
  if (pendingLoad !== null) {
    return pendingLoad;
  }
  if (typeof fetcher !== 'function') {
    return Promise.resolve(null);
  }
  const load = fetcher(MERMAID_FRAME_SCRIPT_URL)
    .then((response) => (response.ok ? response.text() : null))
    .then((scriptText) => {
      if (scriptText === null) {
        return null;
      }
      const builtDocument = buildMermaidFrameDocument(scriptText);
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
