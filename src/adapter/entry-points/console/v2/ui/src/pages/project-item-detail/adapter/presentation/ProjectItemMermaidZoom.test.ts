import { describe, expect, it } from 'vitest';
import {
  clampProjectItemMermaidZoomScale,
  formatProjectItemMermaidZoomScale,
  isProjectItemMermaidZoomScaleAtMaximum,
  isProjectItemMermaidZoomScaleAtMinimum,
  projectItemMermaidZoomCanvasWidth,
  projectItemMermaidZoomScaleIn,
  projectItemMermaidZoomScaleOut,
} from './ProjectItemMermaidZoom';

describe('Mermaid zoom scale', () => {
  it.each([
    { name: 'below the minimum', scale: 0.2, expected: 1 },
    { name: 'NaN', scale: Number.NaN, expected: 1 },
    { name: 'above the maximum', scale: 9, expected: 6 },
    { name: 'inside the range', scale: 2.5, expected: 2.5 },
  ])('clamps $name', ({ scale, expected }) => {
    expect(clampProjectItemMermaidZoomScale(scale)).toBe(expected);
  });

  it.each([
    { name: 'zoom in from the minimum', scale: 1, expected: 1.5 },
    { name: 'zoom in at the maximum', scale: 6, expected: 6 },
    { name: 'zoom out from the minimum', scale: 1, expected: 1 },
    { name: 'zoom out from 2', scale: 2, expected: 1.5 },
  ])('steps: $name', ({ name, scale, expected }) => {
    const next = name.startsWith('zoom in')
      ? projectItemMermaidZoomScaleIn(scale)
      : projectItemMermaidZoomScaleOut(scale);
    expect(next).toBe(expected);
  });

  it.each([
    { scale: 1, minimum: true, maximum: false, label: '100%', width: '100%' },
    { scale: 6, minimum: false, maximum: true, label: '600%', width: '600%' },
    { scale: 2, minimum: false, maximum: false, label: '200%', width: '200%' },
  ])(
    'reports bounds, label and width for $scale',
    ({ scale, minimum, maximum, label, width }) => {
      expect(isProjectItemMermaidZoomScaleAtMinimum(scale)).toBe(minimum);
      expect(isProjectItemMermaidZoomScaleAtMaximum(scale)).toBe(maximum);
      expect(formatProjectItemMermaidZoomScale(scale)).toBe(label);
      expect(projectItemMermaidZoomCanvasWidth(scale)).toBe(width);
    },
  );
});
