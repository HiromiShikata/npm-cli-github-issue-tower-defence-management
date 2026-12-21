import { createContext } from 'react';

export type MermaidFrameDocumentSource = {
  frameDocument: string | null;
  requestFrameDocument: () => void;
};

export const MermaidFrameDocumentContext =
  createContext<MermaidFrameDocumentSource>({
    frameDocument: null,
    requestFrameDocument: () => {},
  });
