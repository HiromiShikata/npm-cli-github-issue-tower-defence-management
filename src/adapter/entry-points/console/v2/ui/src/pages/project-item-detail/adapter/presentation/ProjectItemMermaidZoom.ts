export const PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE = 1;
export const PROJECT_ITEM_MERMAID_ZOOM_MAX_SCALE = 6;
const PROJECT_ITEM_MERMAID_ZOOM_SCALE_STEP = 0.5;

export const clampProjectItemMermaidZoomScale = (scale: number): number => {
  if (Number.isNaN(scale)) {
    return PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE;
  }
  return Math.min(
    PROJECT_ITEM_MERMAID_ZOOM_MAX_SCALE,
    Math.max(PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE, scale),
  );
};

export const projectItemMermaidZoomScaleIn = (scale: number): number =>
  clampProjectItemMermaidZoomScale(
    clampProjectItemMermaidZoomScale(scale) +
      PROJECT_ITEM_MERMAID_ZOOM_SCALE_STEP,
  );

export const projectItemMermaidZoomScaleOut = (scale: number): number =>
  clampProjectItemMermaidZoomScale(
    clampProjectItemMermaidZoomScale(scale) -
      PROJECT_ITEM_MERMAID_ZOOM_SCALE_STEP,
  );

export const isProjectItemMermaidZoomScaleAtMinimum = (
  scale: number,
): boolean =>
  clampProjectItemMermaidZoomScale(scale) <=
  PROJECT_ITEM_MERMAID_ZOOM_MIN_SCALE;

export const isProjectItemMermaidZoomScaleAtMaximum = (
  scale: number,
): boolean =>
  clampProjectItemMermaidZoomScale(scale) >=
  PROJECT_ITEM_MERMAID_ZOOM_MAX_SCALE;

export const formatProjectItemMermaidZoomScale = (scale: number): string =>
  `${Math.round(clampProjectItemMermaidZoomScale(scale) * 100)}%`;

export const projectItemMermaidZoomCanvasWidth = (scale: number): string =>
  `${clampProjectItemMermaidZoomScale(scale) * 100}%`;
