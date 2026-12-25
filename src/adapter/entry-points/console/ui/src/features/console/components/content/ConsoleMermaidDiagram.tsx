import { useState } from 'react';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import { ConsoleMermaidDiagramModalScreen } from './ConsoleMermaidDiagramModalScreen';
import {
  ConsoleMermaidFrame,
  type MermaidFrameSnapshot,
} from './ConsoleMermaidFrame';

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
  const [frameSnapshot, setFrameSnapshot] =
    useState<MermaidFrameSnapshot | null>(null);

  return (
    <div className="console-mermaid-diagram">
      <ConsoleMermaidFrame
        code={code}
        fillWidth={false}
        frameSource={frameSource}
        frameDocument={frameDocument}
        onReady={setFrameSnapshot}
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
          frameSnapshot={frameSnapshot}
          onClose={() => setIsEnlarged(false)}
        />
      )}
    </div>
  );
};
