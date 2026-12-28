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
    theme: 'dark',
    themeVariables: {
      background: '#0d1117',
      primaryColor: '#161b22',
      primaryTextColor: '#e6edf3',
      primaryBorderColor: '#30363d',
      lineColor: '#8b949e',
      fontSize: '14px',
    },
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
