export const MERMAID_FRAME_SCRIPT_PATH = '/assets/mermaid-frame.js';

export const MERMAID_FRAME_DOCUMENT_POLICY = [
  "default-src 'none'",
  "script-src 'unsafe-inline'",
  "style-src 'unsafe-inline'",
  'img-src data:',
  "connect-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

export const toInlineScriptText = (scriptText: string): string =>
  scriptText
    .replace(/\r\n?/g, '\n')
    .replace(/<\/(?=script)/gi, '<\\/')
    .replace(/<!--/g, '<\\!--');

export const buildMermaidFrameDocument = (scriptText: string): string =>
  [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="UTF-8">',
    `<meta http-equiv="Content-Security-Policy" content="${MERMAID_FRAME_DOCUMENT_POLICY}">`,
    '<title>Mermaid diagram</title>',
    `<script>${toInlineScriptText(scriptText)}</script>`,
    '</head><body></body></html>',
  ].join('');

export const buildMermaidStaticFrameDocument = (
  svg: string,
  cssText: string,
  fillWidth: boolean,
): string => {
  const staticSvg = fillWidth
    ? svg.replace('<svg', '<svg style="width:100%;height:auto"')
    : svg;
  return [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="UTF-8">',
    `<meta http-equiv="Content-Security-Policy" content="${MERMAID_FRAME_DOCUMENT_POLICY}">`,
    '<title>Mermaid diagram</title>',
    '</head><body style="margin:0;padding:0;background:transparent">',
    `<style>${cssText.replace(/<\/style/gi, '<\\/style')}</style>`,
    staticSvg,
    '</body></html>',
  ].join('');
};
