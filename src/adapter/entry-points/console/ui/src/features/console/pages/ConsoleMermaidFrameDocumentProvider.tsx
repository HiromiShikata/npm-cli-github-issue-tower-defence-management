import { type ReactNode, useMemo } from 'react';
import { useMermaidFrameDocument } from '../hooks/useMermaidFrameDocument';
import { MermaidFrameDocumentContext } from '../lib/mermaidFrameDocumentContext';
import { loadMermaidFrameDocument } from '../lib/mermaidFrameDocumentLoader';

export type ConsoleMermaidFrameDocumentProviderProps = {
  children: ReactNode;
};

export const ConsoleMermaidFrameDocumentProvider = ({
  children,
}: ConsoleMermaidFrameDocumentProviderProps) => {
  const frameDocument = useMermaidFrameDocument();
  const value = useMemo(
    () => ({
      frameDocument,
      requestFrameDocument: () => {
        void loadMermaidFrameDocument();
      },
    }),
    [frameDocument],
  );
  return (
    <MermaidFrameDocumentContext.Provider value={value}>
      {children}
    </MermaidFrameDocumentContext.Provider>
  );
};
