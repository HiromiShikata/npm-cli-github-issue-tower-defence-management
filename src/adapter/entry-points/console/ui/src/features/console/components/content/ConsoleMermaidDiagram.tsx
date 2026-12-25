import { useState } from 'react';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import { ConsoleMermaidDiagramModalScreen } from './ConsoleMermaidDiagramModalScreen';
import { ConsoleMermaidFrame } from './ConsoleMermaidFrame';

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
    <div className="console-mermaid-diagram">
      <ConsoleMermaidFrame
        code={code}
        fillWidth={false}
        frameSource={frameSource}
        frameDocument={frameDocument}
      />
      <button
        type="button"
        className="console-mermaid-enlarge"
        onClick={() => setIsEnlarged(true)}
      >
        Enlarge diagram
      </button>
      {isEnlarged && (
        <ConsoleMermaidDiagramModalScreen
          code={code}
          frameSource={frameSource}
          frameDocument={frameDocument}
          onClose={() => setIsEnlarged(false)}
        />
      )}
    </div>
  );
};
