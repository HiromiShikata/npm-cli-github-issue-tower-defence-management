import { splitMarkdownSegments } from './markdown';

describe('splitMarkdownSegments tilde fences', () => {
  it('keeps a Mermaid example inside a tilde code fence as markdown code', () => {
    const segments = splitMarkdownSegments(
      '~~~markdown\n```mermaid\ngraph TD; A-->B;\n```\n~~~',
    );
    expect(segments).toEqual([
      {
        kind: 'markdown',
        key: expect.any(String),
        source: '~~~markdown\n```mermaid\ngraph TD; A-->B;\n```\n~~~',
      },
    ]);
  });
});
