import { useEffect, useState } from 'react';
import { buildMermaidStaticFrameDocument } from '../../../../../../mermaidFrameInlineDocument';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import {
  formatMermaidZoomScale,
  isMermaidZoomScaleAtMaximum,
  isMermaidZoomScaleAtMinimum,
  MERMAID_ZOOM_MIN_SCALE,
  mermaidSvgHeightForWidth,
  mermaidZoomCanvasWidth,
  mermaidZoomScaleIn,
  mermaidZoomScaleOut,
} from '../../lib/mermaidZoom';
import type { MermaidFrameSnapshot } from './ConsoleMermaidFrame';
import { ConsoleMermaidFrame } from './ConsoleMermaidFrame';

export type ConsoleMermaidDiagramModalScreenProps = {
  code: string;
  frameSource?: string;
  frameDocument?: MermaidFrameDocumentState;
  onClose: () => void;
  frameSnapshot?: MermaidFrameSnapshot | null;
};

export const ConsoleMermaidDiagramModalScreen = ({
  code,
  frameSource,
  frameDocument,
  onClose,
  frameSnapshot,
}: ConsoleMermaidDiagramModalScreenProps) => {
  const [scale, setScale] = useState<number>(MERMAID_ZOOM_MIN_SCALE);
  const staticHeight =
    frameSnapshot === undefined || frameSnapshot === null
      ? null
      : mermaidSvgHeightForWidth(
          frameSnapshot.svg,
          document.documentElement.clientWidth * scale,
        );
  const staticDocument =
    frameSnapshot !== undefined &&
    frameSnapshot !== null &&
    staticHeight !== null
      ? buildMermaidStaticFrameDocument(
          frameSnapshot.svg,
          frameSnapshot.cssText,
          true,
        )
      : undefined;

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [onClose]);

  return (
    <div
      className="console-mermaid-modal"
      role="dialog"
      aria-modal="true"
      aria-label="Enlarged diagram"
    >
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
          onClick={onClose}
        >
          ✕
        </button>
      </div>
      <div className="console-mermaid-modal-viewport">
        <div
          className="console-mermaid-modal-canvas"
          style={{ width: mermaidZoomCanvasWidth(scale) }}
        >
          <ConsoleMermaidFrame
            code={code}
            fillWidth
            frameSource={frameSource}
            frameDocument={frameDocument}
            staticDocument={staticDocument}
            staticHeight={staticHeight ?? undefined}
            renderOnLoad={
              frameSnapshot !== null && staticDocument === undefined
            }
          />
        </div>
      </div>
    </div>
  );
};
