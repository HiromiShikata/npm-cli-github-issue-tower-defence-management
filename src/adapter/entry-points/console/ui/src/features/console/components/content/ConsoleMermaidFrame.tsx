import { type MutableRefObject, useEffect, useRef, useState } from 'react';
import {
  MERMAID_FRAME_SCRIPT_MESSAGE_TYPE,
  MERMAID_FRAME_SCRIPT_READY_MESSAGE_TYPE,
} from '../../../../../../mermaidFrameInlineDocument';
import type { MermaidFrameDocumentState } from '../../hooks/useMermaidFrameDocument';
import {
  createMermaidFrameFillRequest,
  createMermaidFrameRenderRequest,
  MERMAID_FRAME_PATH,
  parseMermaidFrameResponse,
} from '../../lib/mermaidFrameProtocol';

export const MERMAID_FRAME_RESPONSE_TIMEOUT_MS = 15_000;

const failedMermaidFrameDocument: MermaidFrameDocumentState = {
  status: 'failed',
};

export type ConsoleMermaidFrameProps = {
  code: string;
  fillWidth: boolean;
  frameSource?: string;
  frameDocument?: MermaidFrameDocumentState;
};

type MermaidFrameState =
  | { status: 'loading' }
  | { status: 'resizing' }
  | { status: 'ready'; height: number }
  | { status: 'failed'; message: string };

type PendingFill = { requestId: number; fillWidth: boolean };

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
}: ConsoleMermaidFrameProps) => {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const requestIdRef = useRef<number>(0);
  const generationRef = useRef<number>(0);
  const responseTimerRef = useRef<number | null>(null);
  const fillWidthRef = useRef<boolean>(fillWidth);
  const shownFillWidthRef = useRef<boolean>(false);
  const pendingFillRef = useRef<PendingFill | null>(null);
  const usesFrameDocument = frameSource.startsWith(MERMAID_FRAME_PATH);
  const frameDocument =
    usesFrameDocument && providedDocument !== undefined
      ? providedDocument
      : failedMermaidFrameDocument;
  const frameDocumentRef = useRef({ usesFrameDocument, frameDocument });
  frameDocumentRef.current = { usesFrameDocument, frameDocument };
  const shouldRenderFrame =
    !usesFrameDocument || frameDocument.status !== 'pending';
  const [isFrameLoaded, setIsFrameLoaded] = useState(false);
  const [state, setState] = useState<MermaidFrameState>({ status: 'loading' });

  useEffect(() => {
    fillWidthRef.current = fillWidth;
  }, [fillWidth]);

  useEffect(() => {
    generationRef.current += 1;
    const generation = generationRef.current;
    setState({ status: 'loading' });
    clearResponseTimer(responseTimerRef);
    responseTimerRef.current = window.setTimeout(() => {
      responseTimerRef.current = null;
      if (generationRef.current === generation) {
        setState({ status: 'failed', message: TIMEOUT_MESSAGE });
      }
    }, MERMAID_FRAME_RESPONSE_TIMEOUT_MS);
    const frameWindow = frameRef.current?.contentWindow;
    if (isFrameLoaded && frameWindow !== null && frameWindow !== undefined) {
      requestIdRef.current += 1;
      pendingFillRef.current = null;
      shownFillWidthRef.current = fillWidthRef.current;
      frameWindow.postMessage(
        createMermaidFrameRenderRequest(
          requestIdRef.current,
          code,
          fillWidthRef.current,
        ),
        '*',
      );
    }
  }, [code, isFrameLoaded]);

  useEffect(() => {
    if (state.status !== 'ready') {
      return;
    }
    const frameWindow = frameRef.current?.contentWindow;
    if (
      frameWindow === null ||
      frameWindow === undefined ||
      pendingFillRef.current !== null ||
      shownFillWidthRef.current === fillWidth
    ) {
      return;
    }
    requestIdRef.current += 1;
    pendingFillRef.current = { requestId: requestIdRef.current, fillWidth };
    setState({ status: 'resizing' });
    frameWindow.postMessage(
      createMermaidFrameFillRequest(requestIdRef.current, fillWidth),
      '*',
    );
  }, [fillWidth, state.status]);

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      const frameWindow = frameRef.current?.contentWindow;
      if (frameWindow === null || event.source !== frameWindow) {
        return;
      }
      const { usesFrameDocument, frameDocument } = frameDocumentRef.current;
      if (
        usesFrameDocument &&
        frameDocument.status === 'ready' &&
        event.data?.type === MERMAID_FRAME_SCRIPT_READY_MESSAGE_TYPE
      ) {
        setIsFrameLoaded(true);
        return;
      }
      const response = parseMermaidFrameResponse(event.data);
      if (response === null || response.requestId !== requestIdRef.current) {
        return;
      }
      clearResponseTimer(responseTimerRef);
      const pendingFill = pendingFillRef.current;
      if (
        pendingFill !== null &&
        pendingFill.requestId === response.requestId
      ) {
        shownFillWidthRef.current = pendingFill.fillWidth;
        pendingFillRef.current = null;
      }
      setState(
        response.type === 'size'
          ? { status: 'ready', height: response.height }
          : { status: 'failed', message: response.message },
      );
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      clearResponseTimer(responseTimerRef);
    };
  }, []);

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
          src={frameDocument.status === 'ready' ? undefined : frameSource}
          srcDoc={
            frameDocument.status === 'ready'
              ? frameDocument.document
              : undefined
          }
          title="Mermaid diagram"
          sandbox="allow-scripts"
          className="console-mermaid-frame"
          onLoad={() => {
            if (usesFrameDocument && frameDocument.status === 'ready') {
              frameRef.current?.contentWindow?.postMessage(
                {
                  type: MERMAID_FRAME_SCRIPT_MESSAGE_TYPE,
                  script: frameDocument.script,
                },
                '*',
              );
              return;
            }
            setIsFrameLoaded(true);
          }}
          style={{
            height: state.status === 'ready' ? state.height : 0,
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
