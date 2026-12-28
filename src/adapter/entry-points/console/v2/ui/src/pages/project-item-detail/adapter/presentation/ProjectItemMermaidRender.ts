import { sanitizeProjectItemSvg } from './ProjectItemMarkdownSanitizer';

type MermaidModule = typeof import('mermaid');

let mermaidModule: Promise<MermaidModule> | null = null;
let renderCount = 0;

const loadMermaid = (): Promise<MermaidModule> => {
  if (mermaidModule === null) {
    mermaidModule = import('mermaid');
  }
  return mermaidModule;
};

export const renderProjectItemMermaid = async (
  code: string,
): Promise<string> => {
  const { default: mermaid } = await loadMermaid();
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    htmlLabels: false,
    flowchart: { htmlLabels: false },
  });
  renderCount += 1;
  const { svg } = await mermaid.render(
    `project-item-mermaid-${renderCount}`,
    code,
  );
  return sanitizeProjectItemSvg(svg);
};
