import { useState } from 'react';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import { ConsoleMermaidDiagramModalScreen } from './ConsoleMermaidDiagramModalScreen';

export type ConsoleMermaidDiagramProps = {
  code: string;
  frameSource?: string;
  frameDocument?: MermaidFrameDocumentState;
};

export const ConsoleMermaidDiagram = ({
  code,
  frameSource,
  frameDocument,
}: ConsoleMermaidDiagramProps) => {
  const [isEnlarged, setIsEnlarged] = useState<boolean>(false);

  return (
    <ConsoleMermaidDiagramModalScreen
      code={code}
      frameSource={frameSource}
      frameDocument={frameDocument}
      isEnlarged={isEnlarged}
      onEnlarge={() => setIsEnlarged(true)}
      onClose={() => setIsEnlarged(false)}
    />
  );
};
