import { loadMermaidFrameDocument } from './mermaidFrameDocumentLoader';
import { MERMAID_FRAME_SOURCE } from './mermaidFrameSource';

export const MERMAID_FRAME_PRELOAD_DELAY_MS = 2000;
export const MERMAID_FRAME_PRELOAD_TITLE = 'Mermaid frame preload';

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
  let inputSinceSchedule = false;
  const markInput = (): void => {
    inputSinceSchedule = true;
  };
  const removeInputListeners = (): void => {
    document.removeEventListener('pointerdown', markInput, true);
    document.removeEventListener('keydown', markInput, true);
  };
  const preload = (): void => {
    if (inputSinceSchedule) {
      inputSinceSchedule = false;
      schedule(preload, MERMAID_FRAME_PRELOAD_DELAY_MS);
      return;
    }
    if (!isOnline()) {
      return;
    }
    void loadMermaidFrameDocument();
    if (document.querySelector('.console-mermaid') !== null) {
      schedule(preload, MERMAID_FRAME_PRELOAD_DELAY_MS);
      return;
    }
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.setAttribute('src', MERMAID_FRAME_SOURCE);
    frame.setAttribute('title', MERMAID_FRAME_PRELOAD_TITLE);
    frame.setAttribute('aria-hidden', 'true');
    frame.tabIndex = -1;
    frame.hidden = true;
    document.body.appendChild(frame);
    removeInputListeners();
  };
  document.addEventListener('pointerdown', markInput, {
    capture: true,
    passive: true,
  });
  document.addEventListener('keydown', markInput, {
    capture: true,
    passive: true,
  });
  schedule(preload, MERMAID_FRAME_PRELOAD_DELAY_MS);
};
