import { useEffect, useState } from 'react';
import {
  loadMermaidFrameDocument,
  markMermaidFrameDocumentLoadPending,
  readLoadedMermaidFrameDocument,
  subscribeMermaidFrameDocument,
} from '../lib/mermaidFrameDocumentLoader';

export const useMermaidFrameDocument = (): string | null => {
  markMermaidFrameDocumentLoadPending();
  const [frameDocument, setFrameDocument] = useState<{
    value: string | null;
  }>({ value: readLoadedMermaidFrameDocument() });

  useEffect(() => {
    setFrameDocument({ value: readLoadedMermaidFrameDocument() });
    return subscribeMermaidFrameDocument((value) =>
      setFrameDocument({ value }),
    );
  }, []);
  useEffect(() => {
    void loadMermaidFrameDocument();
  }, []);

  return frameDocument.value;
};
