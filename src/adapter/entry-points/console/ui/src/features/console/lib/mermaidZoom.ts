export const MERMAID_ZOOM_MIN_SCALE = 1;
export const MERMAID_ZOOM_MAX_SCALE = 6;
export const MERMAID_ZOOM_SCALE_STEP = 0.5;

export const clampMermaidZoomScale = (scale: number): number => {
  if (Number.isNaN(scale)) {
    return MERMAID_ZOOM_MIN_SCALE;
  }
  if (scale < MERMAID_ZOOM_MIN_SCALE) {
    return MERMAID_ZOOM_MIN_SCALE;
  }
  if (scale > MERMAID_ZOOM_MAX_SCALE) {
    return MERMAID_ZOOM_MAX_SCALE;
  }
  return scale;
};

export const mermaidZoomScaleIn = (scale: number): number =>
  clampMermaidZoomScale(clampMermaidZoomScale(scale) + MERMAID_ZOOM_SCALE_STEP);

export const mermaidZoomScaleOut = (scale: number): number =>
  clampMermaidZoomScale(clampMermaidZoomScale(scale) - MERMAID_ZOOM_SCALE_STEP);

export const isMermaidZoomScaleAtMinimum = (scale: number): boolean =>
  clampMermaidZoomScale(scale) <= MERMAID_ZOOM_MIN_SCALE;

export const isMermaidZoomScaleAtMaximum = (scale: number): boolean =>
  clampMermaidZoomScale(scale) >= MERMAID_ZOOM_MAX_SCALE;

export const formatMermaidZoomScale = (scale: number): string =>
  `${Math.round(clampMermaidZoomScale(scale) * 100)}%`;

export const mermaidZoomCanvasWidth = (scale: number): string =>
  `${clampMermaidZoomScale(scale) * 100}%`;

export const mermaidSvgHeightForWidth = (
  svg: string,
  width: number,
): number | null => {
  if (!Number.isFinite(width) || width <= 0) {
    return null;
  }
  const rootSvg = svg.match(/<svg\b[^>]*>/i)?.[0];
  const viewBox = rootSvg?.match(/\bviewBox\s*=\s*["']([^"']+)["']/i)?.[1];
  if (viewBox === undefined) {
    return null;
  }
  const values = viewBox.trim().split(/[\s,]+/);
  if (values.length !== 4) {
    return null;
  }
  const [viewBoxX, viewBoxY, viewBoxWidth, viewBoxHeight] = values.map(Number);
  if (
    !Number.isFinite(viewBoxX) ||
    !Number.isFinite(viewBoxY) ||
    !Number.isFinite(viewBoxWidth) ||
    !Number.isFinite(viewBoxHeight) ||
    viewBoxWidth <= 0 ||
    viewBoxHeight <= 0
  ) {
    return null;
  }
  return (width * viewBoxHeight) / viewBoxWidth;
};
