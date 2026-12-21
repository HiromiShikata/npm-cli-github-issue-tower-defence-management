export const toClassicMermaidFrameHtml = (html: string): string =>
  html.replace(/<script\b([^>]*)>/gi, (tag: string, attributes: string) => {
    if (!/\stype="module"/i.test(attributes)) {
      return tag;
    }
    const classicAttributes = attributes
      .replace(/\stype="module"/i, '')
      .replace(/\scrossorigin(="[^"]*")?/i, '');
    return `<script${classicAttributes}>`;
  });

const MERMAID_FRAME_SCRIPT_SOURCE = 'src="/assets/mermaid-frame.js"';

export const toVersionedMermaidFrameHtml = (
  html: string,
  version: string,
): string =>
  html
    .split(MERMAID_FRAME_SCRIPT_SOURCE)
    .join(
      `src="/assets/mermaid-frame.js?v=${version}" crossorigin="anonymous"`,
    );
