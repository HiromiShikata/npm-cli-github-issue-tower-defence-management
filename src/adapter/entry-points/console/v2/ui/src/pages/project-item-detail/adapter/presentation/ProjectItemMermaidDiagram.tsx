import { useEffect, useState } from 'react';
import { renderProjectItemMermaid } from './ProjectItemMermaidRender';
import {
  formatProjectItemMermaidZoomScale,
  isProjectItemMermaidZoomScaleAtMaximum,
  isProjectItemMermaidZoomScaleAtMinimum,
  PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE,
  projectItemMermaidZoomCanvasWidth,
  projectItemMermaidZoomScaleIn,
  projectItemMermaidZoomScaleOut,
} from './ProjectItemMermaidZoom';
import { ProjectItemSanitizedHtml } from './ProjectItemSanitizedHtml';

type MermaidRenderState =
  | { status: 'pending' }
  | { status: 'rendered'; svg: string }
  | { status: 'failed' };

export const ProjectItemMermaidDiagram = ({ code }: { code: string }) => {
  const [renderState, setRenderState] = useState<MermaidRenderState>({
    status: 'pending',
  });
  const [isEnlarged, setIsEnlarged] = useState(false);
  const [scale, setScale] = useState(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE);

  useEffect(() => {
    let isCurrent = true;
    setRenderState({ status: 'pending' });
    renderProjectItemMermaid(code).then(
      (svg) => {
        if (isCurrent) setRenderState({ status: 'rendered', svg });
      },
      () => {
        if (isCurrent) setRenderState({ status: 'failed' });
      },
    );
    return () => {
      isCurrent = false;
    };
  }, [code]);

  useEffect(() => {
    if (!isEnlarged) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setScale(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE);
        setIsEnlarged(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isEnlarged]);

  const closeEnlarged = () => {
    setScale(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE);
    setIsEnlarged(false);
  };

  if (renderState.status === 'pending') {
    return <div aria-busy="true" className="console-mermaid-diagram" />;
  }

  if (renderState.status === 'failed') {
    return (
      <div className="console-mermaid-failed">
        <p role="alert">Diagram could not be rendered.</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  const { svg } = renderState;

  return (
    <div className="console-mermaid">
      <ProjectItemSanitizedHtml
        className="console-mermaid-diagram"
        html={svg}
      />
      <button
        className="console-mermaid-enlarge"
        onClick={() => setIsEnlarged(true)}
        type="button"
      >
        Enlarge diagram
      </button>
      {isEnlarged && (
        <div
          aria-label="Enlarged diagram"
          aria-modal="true"
          className="console-mermaid-modal"
          role="dialog"
        >
          <div className="console-mermaid-modal-bar">
            <button
              aria-label="Zoom out"
              className="console-mermaid-modal-button"
              disabled={isProjectItemMermaidZoomScaleAtMinimum(scale)}
              onClick={() => setScale(projectItemMermaidZoomScaleOut(scale))}
              type="button"
            >
              −
            </button>
            <span className="console-mermaid-modal-scale">
              {formatProjectItemMermaidZoomScale(scale)}
            </span>
            <button
              aria-label="Zoom in"
              className="console-mermaid-modal-button"
              disabled={isProjectItemMermaidZoomScaleAtMaximum(scale)}
              onClick={() => setScale(projectItemMermaidZoomScaleIn(scale))}
              type="button"
            >
              +
            </button>
            <button
              aria-label="Close enlarged diagram"
              className="console-mermaid-modal-close"
              onClick={closeEnlarged}
              type="button"
            >
              ✕
            </button>
          </div>
          <div className="console-mermaid-modal-viewport">
            <ProjectItemSanitizedHtml
              className="console-mermaid-modal-canvas"
              html={svg}
              style={{ width: projectItemMermaidZoomCanvasWidth(scale) }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
