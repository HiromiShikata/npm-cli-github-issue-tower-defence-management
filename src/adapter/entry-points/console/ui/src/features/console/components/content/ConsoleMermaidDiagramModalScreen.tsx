import { useEffect, useState } from 'react';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import {
  formatMermaidZoomScale,
  isMermaidZoomScaleAtMaximum,
  isMermaidZoomScaleAtMinimum,
  MERMAID_ZOOM_MIN_SCALE,
  mermaidZoomCanvasWidth,
  mermaidZoomScaleIn,
  mermaidZoomScaleOut,
} from '../../lib/mermaidZoom';
import { ConsoleMermaidFrame } from './ConsoleMermaidFrame';

export type ConsoleMermaidDiagramModalScreenProps = {
  code: string;
  frameSource?: string;
  frameDocument?: MermaidFrameDocumentState;
  onClose: () => void;
  onEnlarge?: () => void;
  isEnlarged?: boolean;
};

// One frame serves both the inline and the enlarged view. The enlarged view
// only changes the frame's layout through a fill message, so the frame never
// reloads the Mermaid bundle or renders the diagram again on enlarge.
export const ConsoleMermaidDiagramModalScreen = ({
  code,
  frameSource,
  frameDocument,
  onClose,
  onEnlarge,
  isEnlarged = true,
}: ConsoleMermaidDiagramModalScreenProps) => {
  const [scale, setScale] = useState<number>(MERMAID_ZOOM_MIN_SCALE);

  const close = () => {
    setScale(MERMAID_ZOOM_MIN_SCALE);
    onClose();
  };

  useEffect(() => {
    if (!isEnlarged) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setScale(MERMAID_ZOOM_MIN_SCALE);
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isEnlarged, onClose]);

  return (
    <div
      className={
        isEnlarged ? 'console-mermaid-modal' : 'console-mermaid-diagram'
      }
      {...(isEnlarged
        ? {
            role: 'dialog',
            'aria-modal': 'true',
            'aria-label': 'Enlarged diagram',
          }
        : {})}
    >
      {isEnlarged && (
        <div className="console-mermaid-modal-bar">
          <button
            type="button"
            className="console-mermaid-modal-button"
            aria-label="Zoom out"
            disabled={isMermaidZoomScaleAtMinimum(scale)}
            onClick={() => setScale(mermaidZoomScaleOut(scale))}
          >
            −
          </button>
          <span className="console-mermaid-modal-scale">
            {formatMermaidZoomScale(scale)}
          </span>
          <button
            type="button"
            className="console-mermaid-modal-button"
            aria-label="Zoom in"
            disabled={isMermaidZoomScaleAtMaximum(scale)}
            onClick={() => setScale(mermaidZoomScaleIn(scale))}
          >
            +
          </button>
          <button
            type="button"
            className="console-mermaid-modal-close"
            aria-label="Close enlarged diagram"
            onClick={close}
          >
            ✕
          </button>
        </div>
      )}
      <div
        className={isEnlarged ? 'console-mermaid-modal-viewport' : undefined}
      >
        <div
          className={isEnlarged ? 'console-mermaid-modal-canvas' : undefined}
          style={
            isEnlarged ? { width: mermaidZoomCanvasWidth(scale) } : undefined
          }
        >
          <ConsoleMermaidFrame
            code={code}
            fillWidth={isEnlarged}
            frameSource={frameSource}
            frameDocument={frameDocument}
          />
        </div>
      </div>
      {!isEnlarged && onEnlarge !== undefined && (
        <button
          type="button"
          className="console-mermaid-enlarge"
          onClick={onEnlarge}
        >
          Enlarge diagram
        </button>
      )}
    </div>
  );
};
