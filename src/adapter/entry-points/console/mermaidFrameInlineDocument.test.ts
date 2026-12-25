import {
  buildMermaidFrameDocument,
  buildMermaidStaticFrameDocument,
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

describe('buildMermaidStaticFrameDocument', () => {
  it('includes the strict CSP, SVG, and CSS in a style element without a script', () => {
    const frameDocument = buildMermaidStaticFrameDocument(
      '<svg viewBox="0 0 200 100"></svg>',
      '.node { color: red; }',
      false,
    );

    expect(frameDocument).toContain(
      `<meta http-equiv="Content-Security-Policy" content="${MERMAID_FRAME_DOCUMENT_POLICY}">`,
    );
    expect(frameDocument).toContain('<svg viewBox="0 0 200 100"></svg>');
    expect(frameDocument).toContain('<style>.node { color: red; }</style>');
    expect(frameDocument).not.toContain('<script');
  });

  it.each([
    [true, ' style="width:100%;height:auto"'],
    [false, ''],
  ])('applies fill-width=%s only when requested', (fillWidth, style) => {
    const frameDocument = buildMermaidStaticFrameDocument(
      '<svg viewBox="0 0 200 100"></svg>',
      '',
      fillWidth,
    );

    expect(frameDocument).toContain(`<svg${style} viewBox="0 0 200 100">`);
  });

  it('keeps a style-closing sequence inside the style element', () => {
    const frameDocument = buildMermaidStaticFrameDocument(
      '<svg id="diagram"></svg>',
      '.node { content: "</style><style>escaped"; }',
      false,
    );
    expect(frameDocument).toContain('<\\/style><style>escaped');
    const svgIndex = frameDocument.indexOf('<svg id="diagram">');
    expect(frameDocument.slice(0, svgIndex)).not.toContain('</style><style>');
  });
});
