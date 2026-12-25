import DOMPurify from 'dompurify';
import type { MermaidApi } from './mermaidFrameLoader';
import {
  type MermaidFrameRenderRequest,
  type MermaidFrameResponse,
  parseMermaidFrameRequest,
} from './mermaidFrameProtocol';

export type MermaidFrameRenderDeps = {
  renderDiagram: (id: string, code: string) => Promise<{ svg: string }>;
  sanitizeSvg: (svg: string) => string;
  showDiagram: (svg: string, fillWidth: boolean) => void;
  measureHeight: () => number;
  getCssText?: () => string;
  isLatest?: () => boolean;
};

export const renderMermaidFrameRequest = async (
  request: MermaidFrameRenderRequest,
  deps: MermaidFrameRenderDeps,
): Promise<MermaidFrameResponse> => {
  try {
    const { svg } = await deps.renderDiagram(
      `mermaid-frame-${request.requestId}`,
      request.code,
    );
    if (deps.isLatest !== undefined && !deps.isLatest()) {
      return {
        type: 'failed',
        requestId: request.requestId,
        message: 'superseded by a newer request',
      };
    }
    const sanitizedSvg = deps.sanitizeSvg(svg);
    deps.showDiagram(sanitizedSvg, request.fillWidth);
    const response: MermaidFrameResponse = {
      type: 'size',
      requestId: request.requestId,
      height: deps.measureHeight(),
    };
    if (deps.getCssText !== undefined) {
      return {
        ...response,
        svg: sanitizedSvg,
        cssText: deps.getCssText(),
      };
    }
    return response;
  } catch (cause) {
    return {
      type: 'failed',
      requestId: request.requestId,
      message: cause instanceof Error ? cause.message : String(cause),
    };
  }
};

export const sanitizeMermaidFrameSvg = (svg: string): string =>
  DOMPurify.sanitize(svg, {
    USE_PROFILES: { svg: true, svgFilters: true },
    ADD_TAGS: ['foreignObject'],
  });

export type MermaidFrameHandleDeps = Omit<
  MermaidFrameRenderDeps,
  'renderDiagram'
> & {
  loadMermaid: () => Promise<Pick<MermaidApi, 'render'>>;
};

export const handleMermaidFrameRequest = async (
  request: MermaidFrameRenderRequest,
  deps: MermaidFrameHandleDeps,
): Promise<MermaidFrameResponse> => {
  let mermaid: Pick<MermaidApi, 'render'>;
  try {
    mermaid = await deps.loadMermaid();
  } catch (cause) {
    return {
      type: 'failed',
      requestId: request.requestId,
      message: cause instanceof Error ? cause.message : String(cause),
    };
  }
  return renderMermaidFrameRequest(request, {
    ...deps,
    renderDiagram: (id, code) => mermaid.render(id, code),
  });
};

const DEFERRED_STYLE_ATTRIBUTE = 'data-inline-style';
const STYLE_ATTRIBUTE = /(\s)style=("[^"]*"|'[^']*')/g;

export const showMermaidFrameDiagram = (
  container: HTMLElement,
  svg: string,
  fillWidth: boolean,
): void => {
  container.style.margin = '0';
  container.style.padding = '0';
  container.style.background = 'transparent';
  container.innerHTML = svg.replace(
    STYLE_ATTRIBUTE,
    `$1${DEFERRED_STYLE_ATTRIBUTE}=$2`,
  );
  container
    .querySelectorAll(`[${DEFERRED_STYLE_ATTRIBUTE}]`)
    .forEach((element) => {
      const declarations = element.getAttribute(DEFERRED_STYLE_ATTRIBUTE);
      element.removeAttribute(DEFERRED_STYLE_ATTRIBUTE);
      if (
        declarations !== null &&
        (element instanceof HTMLElement || element instanceof SVGElement)
      ) {
        element.style.cssText = declarations;
      }
    });
  const diagram = container.querySelector('svg');
  if (diagram !== null && fillWidth) {
    diagram.style.setProperty('width', '100%');
    diagram.style.setProperty('height', 'auto');
  }
};

export type MermaidFrameMessageHandlerDeps = {
  isParentSource: (source: unknown) => boolean;
  handle: (
    request: MermaidFrameRenderRequest,
    isLatest: () => boolean,
  ) => Promise<MermaidFrameResponse>;
  post: (response: MermaidFrameResponse) => void;
  onSized: (requestId: number) => void;
};

export const createMermaidFrameMessageHandler = (
  deps: MermaidFrameMessageHandlerDeps,
) => {
  let latestRequestId: number | null = null;
  return (event: { source: unknown; data: unknown }): void => {
    if (!deps.isParentSource(event.source)) {
      return;
    }
    const request = parseMermaidFrameRequest(event.data);
    if (request === null) {
      return;
    }
    latestRequestId = request.requestId;
    const requestId = request.requestId;
    const isLatest = () => latestRequestId === requestId;
    void deps.handle(request, isLatest).then((response) => {
      if (response.type === 'size') {
        deps.onSized(response.requestId);
      }
      deps.post(response);
    });
  };
};
