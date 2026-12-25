import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import type { MermaidFrameResponse } from '../../lib/mermaidFrameProtocol';
import {
  createMermaidFrameRenderRequest,
  MERMAID_FRAME_PATH,
  parseMermaidFrameResponse,
} from '../../lib/mermaidFrameProtocol';

export type MermaidFrameSnapshot = Extract<MermaidFrameResponse, { type: 'size' }> & {
  svg: string;
  cssText: string;
};

export const MERMAID_FRAME_RESPONSE_TIMEOUT_MS = 15_000;

const failedMermaidFrameDocument: MermaidFrameDocumentState = {
  status: 'failed',
};

export type ConsoleMermaidFrameProps = {
  code: string;
  fillWidth: boolean;
  frameSource?: string;
  frameDocument?: MermaidFrameDocumentState;
  onReady?: (snapshot: MermaidFrameSnapshot) => void;
  staticDocument?: string;
  staticHeight?: number;
  renderOnLoad?: boolean;
};

type MermaidFrameState =
  | { status: 'loading' }
  | { status: 'ready'; height: number }
  | { status: 'failed'; message: string };

const clearResponseTimer = (timerRef: MutableRefObject<number | null>) => {
  if (timerRef.current !== null) {
    window.clearTimeout(timerRef.current);
    timerRef.current = null;
  }
};

const TIMEOUT_MESSAGE = `Mermaid frame did not respond within ${MERMAID_FRAME_RESPONSE_TIMEOUT_MS / 1000} seconds`;

export const ConsoleMermaidFrame = ({
  code,
  fillWidth,
  frameSource = MERMAID_FRAME_PATH,
  frameDocument: providedDocument,
  onReady,
  staticDocument,
  staticHeight,
  renderOnLoad = true,
}: ConsoleMermaidFrameProps) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestIdRef = useRef<number>(0);
  const generationRef = useRef<number>(0);
  const responseTimerRef = useRef<number | null>(null);
  const usesFrameDocument = frameSource.startsWith(MERMAID_FRAME_PATH);
  const frameDocument =
    usesFrameDocument && providedDocument !== undefined
      ? providedDocument
      : failedMermaidFrameDocument;
  const shouldRenderFrame = staticDocument !== undefined ||
    !usesFrameDocument || frameDocument.status !== 'pending';
  const [isFrameLoaded, setIsFrameLoaded] = useState(false);
  const [state, setState] = useState<MermaidFrameState>(
    staticHeight === undefined
      ? { status: 'loading' }
      : { status: 'ready', height: staticHeight },
  );

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    if (staticHeight !== undefined) {
      clearResponseTimer(responseTimerRef);
      setState({ status: 'ready', height: staticHeight });
      return;
    }
    setState({ status: 'loading' });
    clearResponseTimer(responseTimerRef);
    responseTimerRef.current = window.setTimeout(() => {
      responseTimerRef.current = null;
      if (generationRef.current === generation) {
        setState({ status: 'failed', message: TIMEOUT_MESSAGE });
      }
    }, MERMAID_FRAME_RESPONSE_TIMEOUT_MS);
    const frameWindow = frameRef.current?.contentWindow;
    if (
      renderOnLoad &&
      staticDocument === undefined &&
      isFrameLoaded &&
      frameWindow !== null &&
      frameWindow !== undefined
    ) {
      requestIdRef.current += 1;
      frameWindow.postMessage(
        createMermaidFrameRenderRequest(requestIdRef.current, code, fillWidth),
        '*',
      );
    }
  }, [code, fillWidth, isFrameLoaded, renderOnLoad, staticDocument, staticHeight]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frameWindow = frameRef.current?.contentWindow;
      if (frameWindow === null || event.source !== frameWindow) {
        return;
      }
      const response = parseMermaidFrameResponse(event.data);
      if (response === null || response.requestId !== requestIdRef.current) {
        return;
      }
      clearResponseTimer(responseTimerRef);
      setState(
        response.type === 'size'
          ? { status: 'ready', height: response.height }
          : { status: 'failed', message: response.message },
      );
      if (
        response.type === 'size' &&
        response.svg !== undefined &&
        response.cssText !== undefined
      ) {
        onReady?.({ ...response, svg: response.svg, cssText: response.cssText });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      clearResponseTimer(responseTimerRef);
    };
  }, [onReady]);

  return (
    <div className="console-mermaid">
      {state.status === 'loading' && (
        <div className="console-mermaid-loading">Rendering diagram...</div>
      )}
      {state.status === 'failed' && (
        <div className="console-mermaid-error">
          Mermaid render error: {state.message}
        </div>
      )}
      {shouldRenderFrame && (
        <iframe
          ref={frameRef}
          src={
            staticDocument !== undefined
              ? undefined
              : frameDocument.status === 'ready'
                ? undefined
                : frameSource
          }
          srcDoc={
            staticDocument ??
            (frameDocument.status === 'ready' ? frameDocument.document : undefined)
          }
          title="Mermaid diagram"
          sandbox="allow-scripts"
          className="console-mermaid-frame"
          onLoad={() => {
            setIsFrameLoaded(true);
            if (staticDocument !== undefined) {
              frameRef.current?.contentWindow?.postMessage(
                { type: 'measure' },
                '*',
              );
            }
          }}
          style={{
            height:
              staticHeight ?? (state.status === 'ready' ? state.height : 0),
          }}
        />
      )}
      {state.status === 'failed' && (
        <pre className="console-mermaid-source">
          <code>{code}</code>
        </pre>
      )}
    </div>
  );
};
