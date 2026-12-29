import { MERMAID_FRAME_SCRIPT_URL } from './mermaidFrameDocumentLoader';

export const MERMAID_FRAME_PRELOAD_DELAY_MS = 2000;

export type MermaidFramePreloadEnvironment = {
  document: Document;
  isOnline: () => boolean;
  schedule: (callback: () => void, delayMs: number) => void;
};

export const preloadMermaidFrame = ({
  document,
  isOnline,
  schedule,
}: MermaidFramePreloadEnvironment): void => {
  void document;
  const preload = (): void => {
    if (!isOnline()) {
      return;
    }
    void fetch(MERMAID_FRAME_SCRIPT_URL).catch((cause: unknown) => {
      console.warn('Loading the Mermaid frame script failed:', cause);
    });
  };
  schedule(preload, MERMAID_FRAME_PRELOAD_DELAY_MS);
};
