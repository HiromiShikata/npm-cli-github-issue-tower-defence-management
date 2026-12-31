import { useEffect, useState } from 'react';
import { runWhenConsoleForegroundIdle } from '../lib/consoleRequestPriorityGate';
import {
  loadMermaidFrameDocument,
  readLoadedMermaidFrameDocument,
  subscribeMermaidFrameDocument,
} from '../lib/mermaidFrameDocumentLoader';

export type MermaidFrameDocumentState =
  | { status: 'pending' }
  | { status: 'ready'; document: string; script: string }
  | { status: 'failed' };

export const useMermaidFrameDocument = (): MermaidFrameDocumentState => {
  const loadedDocument = readLoadedMermaidFrameDocument();
  const [frameDocument, setFrameDocument] = useState<MermaidFrameDocumentState>(
    loadedDocument === null
      ? { status: 'pending' }
      : {
          status: 'ready',
          document: loadedDocument.receiverDocument,
          script: loadedDocument.script,
        },
  );

  useEffect(() => {
    const unsubscribe = subscribeMermaidFrameDocument((frameDocument) => {
      setFrameDocument((currentFrameDocument) =>
        currentFrameDocument.status === 'pending'
          ? {
              status: 'ready',
              document: frameDocument.receiverDocument,
              script: frameDocument.script,
            }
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
            : {
                status: 'ready',
                document: document.receiverDocument,
                script: document.script,
              };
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
