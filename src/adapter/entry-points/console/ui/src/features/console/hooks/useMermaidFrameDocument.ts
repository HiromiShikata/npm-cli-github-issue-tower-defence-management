import { useEffect, useState } from 'react';
import {
  readLoadedMermaidFrameDocument,
  subscribeMermaidFrameDocument,
} from '../lib/mermaidFrameDocumentLoader';

export const useMermaidFrameDocument = (): string | null => {
  const [frameDocument, setFrameDocument] = useState<string | null>(
    readLoadedMermaidFrameDocument(),
  );

  useEffect(() => subscribeMermaidFrameDocument(setFrameDocument), []);

  return frameDocument;
};
