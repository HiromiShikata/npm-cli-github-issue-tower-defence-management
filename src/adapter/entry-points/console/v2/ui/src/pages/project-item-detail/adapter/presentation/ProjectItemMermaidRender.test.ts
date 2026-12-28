/** @vitest-environment jsdom */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderProjectItemMermaid } from './ProjectItemMermaidRender';

const mermaid = vi.hoisted(() => ({
  initialize: vi.fn(),
  render: vi.fn(),
}));

vi.mock('mermaid', () => ({ default: mermaid }));

describe('renderProjectItemMermaid', () => {
  beforeEach(() => {
    mermaid.initialize.mockReset();
    mermaid.render.mockReset();
    mermaid.render.mockResolvedValue({ svg: '<svg></svg>' });
  });

  it('sets text labels at the top level of the Mermaid configuration', async () => {
    await renderProjectItemMermaid('flowchart LR\n  A --> B');
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({ securityLevel: 'strict', htmlLabels: false }),
    );
  });

  it('uses the dark theme that V1 uses for Mermaid diagrams', async () => {
    await renderProjectItemMermaid('flowchart LR\n  A --> B');
    expect(mermaid.initialize).toHaveBeenCalledWith(
      expect.objectContaining({
        theme: 'dark',
        themeVariables: expect.objectContaining({ background: '#0d1117' }),
      }),
    );
  });

  it('returns the Mermaid SVG with its text labels kept', async () => {
    mermaid.render.mockResolvedValue({
      svg: '<svg><g class="label"><text y="-10.1">Start node</text></g></svg>',
    });
    const svg = await renderProjectItemMermaid('flowchart LR\n  A --> B');
    expect(svg).toContain('<text y="-10.1">Start node</text>');
  });
});
