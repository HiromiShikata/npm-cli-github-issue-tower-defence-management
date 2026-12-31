export const MERMAID_FRAME_SCRIPT_PATH = '/assets/mermaid-frame.js';

export const MERMAID_FRAME_SCRIPT_MESSAGE_TYPE = 'mermaid-frame-script';

export const MERMAID_FRAME_SCRIPT_READY_MESSAGE_TYPE =
  'mermaid-frame-script-ready';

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

export const MERMAID_FRAME_RECEIVER_SCRIPT = `
const mermaidFrameParent = window.parent;
let mermaidFrameScriptReceived = false;
window.addEventListener('message', (event) => {
  if (mermaidFrameScriptReceived || event.source !== mermaidFrameParent) return;
  const data = event.data;
  if (
    data === null ||
    typeof data !== 'object' ||
    data.type !== '${MERMAID_FRAME_SCRIPT_MESSAGE_TYPE}' ||
    typeof data.script !== 'string'
  ) return;
  mermaidFrameScriptReceived = true;
  const script = document.createElement('script');
  script.textContent = data.script;
  document.head.appendChild(script);
  mermaidFrameParent.postMessage(
    { type: '${MERMAID_FRAME_SCRIPT_READY_MESSAGE_TYPE}' },
    '*',
  );
});
`;

export const buildMermaidFrameReceiverDocument = (): string =>
  [
    '<!doctype html>',
    '<html lang="en"><head><meta charset="UTF-8">',
    `<meta http-equiv="Content-Security-Policy" content="${MERMAID_FRAME_DOCUMENT_POLICY}">`,
    '<title>Mermaid diagram</title>',
    `<script>${toInlineScriptText(MERMAID_FRAME_RECEIVER_SCRIPT)}</script>`,
    '</head><body></body></html>',
  ].join('');
