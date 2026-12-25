import { loadBundledMermaidApi } from './mermaidFrameBundledApi';
import type { MermaidApi } from './mermaidFrameLoader';
import {
  type MermaidFrameResponse,
  parseMermaidFrameFillRequest,
} from './mermaidFrameProtocol';
import {
  createMermaidFrameMessageHandler,
  handleMermaidFrameRequest,
  sanitizeMermaidFrameSvg,
  setMermaidFrameDiagramFill,
  showMermaidFrameDiagram,
} from './mermaidFrameRender';
import { installMermaidFrameStyleBridge } from './mermaidFrameStyleBridge';

installMermaidFrameStyleBridge((cssText) => {
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(cssText);
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
});

let mermaidApiPromise: Promise<MermaidApi> | null = null;

const loadMermaid = (): Promise<MermaidApi> => {
  if (mermaidApiPromise === null) {
    mermaidApiPromise = loadBundledMermaidApi();
  }
  return mermaidApiPromise;
};

const postToParent = (response: MermaidFrameResponse): void => {
  window.parent.postMessage(response, '*');
};

let displayedRequestId: number | null = null;

window.addEventListener(
  'message',
  createMermaidFrameMessageHandler({
    isParentSource: (source) => source === window.parent,
    handle: (request, isLatest) =>
      handleMermaidFrameRequest(request, {
        loadMermaid,
        isLatest,
        sanitizeSvg: sanitizeMermaidFrameSvg,
        showDiagram: (svg, fillWidth) =>
          showMermaidFrameDiagram(document.body, svg, fillWidth),
        measureHeight: () => document.documentElement.scrollHeight,
      }),
    post: postToParent,
    onSized: (requestId) => {
      displayedRequestId = requestId;
    },
  }),
);

window.addEventListener('message', (event: MessageEvent) => {
  if (event.source !== window.parent) {
    return;
  }
  const request = parseMermaidFrameFillRequest(event.data);
  if (
    request === null ||
    !setMermaidFrameDiagramFill(document.body, request.fillWidth)
  ) {
    return;
  }
  displayedRequestId = request.requestId;
  postToParent({
    type: 'size',
    requestId: request.requestId,
    height: document.documentElement.scrollHeight,
  });
});

if (typeof ResizeObserver !== 'undefined') {
  new ResizeObserver(() => {
    if (displayedRequestId !== null) {
      postToParent({
        type: 'size',
        requestId: displayedRequestId,
        height: document.documentElement.scrollHeight,
      });
    }
  }).observe(document.documentElement);
}
