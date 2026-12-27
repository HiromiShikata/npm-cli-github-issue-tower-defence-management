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
    deps.showDiagram(deps.sanitizeSvg(svg), request.fillWidth);
    return {
      type: 'size',
      requestId: request.requestId,
      height: deps.measureHeight(),
    };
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

const naturalMaxWidthByDiagram = new WeakMap<SVGSVGElement, string>();

export const setMermaidFrameDiagramFill = (
  container: HTMLElement,
  fillWidth: boolean,
): boolean => {
  const diagram = container.querySelector('svg');
  if (diagram === null) {
    return false;
  }
  if (fillWidth) {
    if (!naturalMaxWidthByDiagram.has(diagram)) {
      naturalMaxWidthByDiagram.set(
        diagram,
        diagram.style.getPropertyValue('max-width'),
      );
    }
    diagram.style.setProperty('width', '100%');
    diagram.style.setProperty('height', 'auto');
    diagram.style.setProperty('max-width', 'none');
    return true;
  }
  const naturalMaxWidth = naturalMaxWidthByDiagram.get(diagram) ?? '';
  naturalMaxWidthByDiagram.delete(diagram);
  diagram.style.removeProperty('width');
  diagram.style.removeProperty('height');
  if (naturalMaxWidth === '') {
    diagram.style.removeProperty('max-width');
  } else {
    diagram.style.setProperty('max-width', naturalMaxWidth);
  }
  return true;
};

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
  if (fillWidth) {
    setMermaidFrameDiagramFill(container, true);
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
