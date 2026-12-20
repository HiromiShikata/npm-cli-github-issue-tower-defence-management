import {
  inlineMermaidFrameScripts,
  listMermaidFrameScriptSources,
  loadMermaidFrameDocument,
  type MermaidFrameFetch,
} from './mermaidFrameDocument';

const FRAME_HTML =
  '<!doctype html><html><head><script src="/assets/mermaid-frame.js"></script></head><body></body></html>';

const respondWith =
  (bodies: Record<string, string>): MermaidFrameFetch =>
  (url) => {
    const body = bodies[url];
    return Promise.resolve({
      ok: body !== undefined,
      status: body !== undefined ? 200 : 404,
      text: () => Promise.resolve(body ?? ''),
    });
  };

describe('mermaidFrameDocument', () => {
  it('lists the script sources a frame document loads', () => {
    expect(listMermaidFrameScriptSources(FRAME_HTML)).toEqual([
      '/assets/mermaid-frame.js',
    ]);
    expect(listMermaidFrameScriptSources('<html><body></body></html>')).toEqual(
      [],
    );
  });

  it('replaces a script tag that has a source with the script text unchanged', () => {
    const inlined = inlineMermaidFrameScripts(
      FRAME_HTML,
      new Map([['/assets/mermaid-frame.js', 'window.answer = "$&" + 42;']]),
    );
    expect(inlined).toContain('<script>window.answer = "$&" + 42;</script>');
    expect(inlined).not.toContain('src=');
  });

  it('keeps a script tag whose source was not fetched', () => {
    expect(inlineMermaidFrameScripts(FRAME_HTML, new Map())).toBe(FRAME_HTML);
  });

  it('refuses a script text that would close its own tag', () => {
    expect(() =>
      inlineMermaidFrameScripts(
        FRAME_HTML,
        new Map([['/assets/mermaid-frame.js', 'var a = "</script>";']]),
      ),
    ).toThrow('Script /assets/mermaid-frame.js contains a closing script tag');
  });

  it('builds a self-contained document from the frame html and its scripts', async () => {
    const frameDocument = await loadMermaidFrameDocument(
      '/mermaid-frame.html',
      respondWith({
        '/mermaid-frame.html': FRAME_HTML,
        '/assets/mermaid-frame.js': 'window.loaded = true;',
      }),
    );
    expect(frameDocument).toContain('<script>window.loaded = true;</script>');
  });

  it('fails with the status and url when a resource cannot be fetched', async () => {
    await expect(
      loadMermaidFrameDocument(
        '/mermaid-frame.html',
        respondWith({ '/mermaid-frame.html': FRAME_HTML }),
      ),
    ).rejects.toThrow('HTTP 404 for /assets/mermaid-frame.js');
  });
});
