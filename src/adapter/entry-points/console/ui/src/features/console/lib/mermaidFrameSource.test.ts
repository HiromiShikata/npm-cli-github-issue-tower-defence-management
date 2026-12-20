import {
  MERMAID_FRAME_SOURCE,
  versionedMermaidFrameSource,
} from './mermaidFrameSource';

describe('versionedMermaidFrameSource', () => {
  it('addresses the frame document by the console bundle version', () => {
    expect(versionedMermaidFrameSource('2.271.3')).toBe(
      '/mermaid-frame.html?v=2.271.3',
    );
  });

  it('encodes a version that is not URL safe', () => {
    expect(versionedMermaidFrameSource('1 2&3')).toBe(
      '/mermaid-frame.html?v=1%202%263',
    );
  });

  it('uses the version this bundle was built with', () => {
    expect(MERMAID_FRAME_SOURCE).toBe(
      versionedMermaidFrameSource(__CONSOLE_BUNDLE_VERSION__),
    );
  });
});
