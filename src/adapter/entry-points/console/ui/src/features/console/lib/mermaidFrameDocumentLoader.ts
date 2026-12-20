import { buildMermaidFrameDocument } from '../../../../../mermaidFrameInlineDocument';

export const MERMAID_FRAME_SCRIPT_URL = '/assets/mermaid-frame.js';

let loadedDocument: string | null = null;
let pendingLoad: Promise<string | null> | null = null;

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
      loadedDocument = buildMermaidFrameDocument(scriptText);
      return loadedDocument;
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
};
