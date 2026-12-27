import { useEffect, useState } from 'react';
import { runWhenConsoleForegroundIdle } from '../lib/consoleRequestPriorityGate';
import {
  loadMermaidFrameDocument,
  readLoadedMermaidFrameDocument,
  subscribeMermaidFrameDocument,
} from '../lib/mermaidFrameDocumentLoader';

export type MermaidFrameDocumentState =
  | { status: 'pending' }
  | { status: 'ready'; document: string }
  | { status: 'failed' };

export const useMermaidFrameDocument = (): MermaidFrameDocumentState => {
  const loadedDocument = readLoadedMermaidFrameDocument();
  const [frameDocument, setFrameDocument] = useState<MermaidFrameDocumentState>(
    loadedDocument === null
      ? { status: 'pending' }
      : { status: 'ready', document: loadedDocument },
  );

  useEffect(() => {
    const unsubscribe = subscribeMermaidFrameDocument((document) => {
      setFrameDocument((currentFrameDocument) =>
        currentFrameDocument.status === 'pending'
          ? { status: 'ready', document }
          : currentFrameDocument,
      );
    });
    const cancelLoad = runWhenConsoleForegroundIdle(() => {
      void loadMermaidFrameDocument().then((document) => {
        setFrameDocument((currentFrameDocument) => {
          if (currentFrameDocument.status !== 'pending') {
            return currentFrameDocument;
          }
          return document === null
            ? { status: 'failed' }
            : { status: 'ready', document };
        });
      });
    });
    return () => {
      cancelLoad();
      unsubscribe();
    };
  }, []);

  return frameDocument;
};
