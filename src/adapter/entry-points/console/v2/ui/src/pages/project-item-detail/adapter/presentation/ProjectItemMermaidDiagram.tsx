import { useCallback, useEffect, useRef, useState } from 'react';
import {
  formatProjectItemMermaidZoomScale,
  isProjectItemMermaidZoomScaleAtMaximum,
  isProjectItemMermaidZoomScaleAtMinimum,
  PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE,
  projectItemMermaidZoomCanvasWidth,
  projectItemMermaidZoomScaleIn,
  projectItemMermaidZoomScaleOut,
} from './ProjectItemMermaidZoom';

const MERMAID_FRAME_PATH = '/mermaid-frame.html';
const MERMAID_FRAME_RESPONSE_TIMEOUT_MS = 15_000;

type MermaidFrameResponse =
  | { type: 'size'; requestId: number; height: number }
  | { type: 'failed'; requestId: number; message: string };

type MermaidRenderState =
  | { status: 'loading'; height: number }
  | { status: 'ready'; height: number }
  | { status: 'failed' };

const isMermaidFrameResponse = (
  data: unknown,
): data is MermaidFrameResponse => {
  if (typeof data !== 'object' || data === null) return false;
  const response = data as Record<string, unknown>;
  if (
    typeof response.requestId !== 'number' ||
    !Number.isInteger(response.requestId)
  )
    return false;
  if (response.type === 'size') {
    return (
      typeof response.height === 'number' && Number.isFinite(response.height)
    );
  }
  return response.type === 'failed' && typeof response.message === 'string';
};

export const ProjectItemMermaidDiagram = ({
  code,
  framePath = MERMAID_FRAME_PATH,
}: {
  code: string;
  framePath?: string;
}) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestIdRef = useRef(0);
  const codeRef = useRef(code);
  const responseTimerRef = useRef<number | null>(null);
  const isFrameLoadedRef = useRef(false);
  const [renderState, setRenderState] = useState<MermaidRenderState>({
    status: 'loading',
    height: 0,
  });
  const [isEnlarged, setIsEnlarged] = useState(false);
  const [scale, setScale] = useState(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE);
  const isEnlargedRef = useRef(isEnlarged);
  isEnlargedRef.current = isEnlarged;

  const clearResponseTimer = useCallback(() => {
    if (responseTimerRef.current !== null) {
      window.clearTimeout(responseTimerRef.current);
      responseTimerRef.current = null;
    }
  }, []);

  const sendRenderRequest = useCallback(() => {
    const frameWindow = frameRef.current?.contentWindow;
    if (
      !isFrameLoadedRef.current ||
      frameWindow === null ||
      frameWindow === undefined
    ) {
      return;
    }
    const requestId = ++requestIdRef.current;
    setRenderState({ status: 'loading', height: 0 });
    clearResponseTimer();
    responseTimerRef.current = window.setTimeout(() => {
      responseTimerRef.current = null;
      setRenderState({ status: 'failed' });
    }, MERMAID_FRAME_RESPONSE_TIMEOUT_MS);
    frameWindow.postMessage(
      {
        type: 'render',
        requestId,
        code: codeRef.current,
        fillWidth: isEnlargedRef.current,
      },
      '*',
    );
  }, [clearResponseTimer]);

  useEffect(() => {
    codeRef.current = code;
    setRenderState({ status: 'loading', height: 0 });
    if (isFrameLoadedRef.current) sendRenderRequest();
    return () => clearResponseTimer();
  }, [code, clearResponseTimer, sendRenderRequest]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (event.source !== frameRef.current?.contentWindow) return;
      if (!isMermaidFrameResponse(event.data)) return;
      if (event.data.requestId !== requestIdRef.current) return;
      clearResponseTimer();
      setRenderState(
        event.data.type === 'size'
          ? { status: 'ready', height: event.data.height }
          : { status: 'failed' },
      );
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      clearResponseTimer();
    };
  }, [clearResponseTimer]);

  useEffect(() => {
    if (!isEnlarged) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setScale(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE);
        setIsEnlarged(false);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isEnlarged]);

  const closeEnlarged = () => {
    setScale(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE);
    setIsEnlarged(false);
  };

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

  const frame = (
    <iframe
      ref={frameRef}
      key={isEnlarged ? 'enlarged' : 'inline'}
      className="console-mermaid-frame"
      title="Mermaid diagram"
      sandbox="allow-scripts"
      src={framePath}
      tabIndex={-1}
      style={{ pointerEvents: 'none' }}
      width={isEnlarged ? projectItemMermaidZoomCanvasWidth(scale) : '100%'}
      height={renderState.height}
      onLoad={() => {
        isFrameLoadedRef.current = true;
        sendRenderRequest();
      }}
    />
  );

  return (
    <div className="console-mermaid">
      {!isEnlarged && <div className="console-mermaid-diagram">{frame}</div>}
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
            <div className="console-mermaid-modal-canvas">{frame}</div>
          </div>
        </div>
      )}
    </div>
  );
};
