import {
  buildMermaidFrameDocument,
  MERMAID_FRAME_DOCUMENT_POLICY,
  toInlineScriptText,
} from './mermaidFrameInlineDocument';

describe('toInlineScriptText', () => {
  it('keeps a plain script as it is', () => {
    expect(toInlineScriptText('const a = 1;')).toBe('const a = 1;');
  });

  it('breaks every script end tag whatever its case so the script cannot end early', () => {
    expect(toInlineScriptText('a = "</script>"; b = "</SCRIPT >";')).toBe(
      'a = "<\\/script>"; b = "<\\/SCRIPT >";',
    );
  });

  it('breaks an HTML comment opener', () => {
    expect(toInlineScriptText('a = "<!--";')).toBe('a = "<\\!--";');
  });

  it('uses the line endings an HTML parser produces', () => {
    expect(toInlineScriptText('a\r\nb\rc\nd')).toBe('a\nb\nc\nd');
  });
});

describe('buildMermaidFrameDocument', () => {
  it('wraps the script in a document with its own strict policy', () => {
    const frameDocument = buildMermaidFrameDocument('run();');

    expect(frameDocument).toContain('<script>run();</script>');
    expect(frameDocument).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${MERMAID_FRAME_DOCUMENT_POLICY}">`,
    );
    expect(MERMAID_FRAME_DOCUMENT_POLICY).toContain("connect-src 'none'");
    expect(MERMAID_FRAME_DOCUMENT_POLICY).toContain("default-src 'none'");
  });
});
