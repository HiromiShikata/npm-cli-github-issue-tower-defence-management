import { useEffect, useState } from 'react';
import {
  loadMermaidFrameDocument,
  readLoadedMermaidFrameDocument,
} from '../lib/mermaidFrameDocumentLoader';

export const useMermaidFrameDocument = (enabled: boolean): string | null => {
  const [frameDocument, setFrameDocument] = useState<string | null>(
    enabled ? readLoadedMermaidFrameDocument() : null,
  );

  useEffect(() => {
    if (!enabled || frameDocument !== null) {
      return;
    }
    let isCurrent = true;
    void loadMermaidFrameDocument().then((loaded) => {
      if (isCurrent && loaded !== null) {
        setFrameDocument(loaded);
      }
    });
    return () => {
      isCurrent = false;
    };
  }, [enabled, frameDocument]);

  return frameDocument;
};
