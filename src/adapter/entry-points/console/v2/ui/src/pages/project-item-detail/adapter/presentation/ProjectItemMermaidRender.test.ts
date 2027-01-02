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

  it('keeps Mermaid default HTML labels as V1 does', async () => {
    await renderProjectItemMermaid('flowchart LR\n  A --> B');
    const [config] = mermaid.initialize.mock.calls[0] as [
      Record<string, unknown>,
    ];
    expect(config).toEqual(
      expect.objectContaining({ securityLevel: 'strict' }),
    );
    expect(config).not.toHaveProperty('htmlLabels');
    expect(config).not.toHaveProperty('flowchart');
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

  it('returns the Mermaid SVG with its foreignObject label text kept', async () => {
    mermaid.render.mockResolvedValue({
      svg: '<svg><foreignObject><div><span class="nodeLabel">Start node</span></div></foreignObject></svg>',
    });
    const svg = await renderProjectItemMermaid('flowchart LR\n  A --> B');
    expect(svg).toContain('<foreignObject>Start node</foreignObject>');
  });
});
