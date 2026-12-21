import { act, renderHook } from '@testing-library/react';
import {
  loadMermaidFrameDocument,
  resetMermaidFrameDocumentLoaderForTest,
} from '../lib/mermaidFrameDocumentLoader';
import { useMermaidFrameDocument } from './useMermaidFrameDocument';

describe('useMermaidFrameDocument', () => {
  beforeEach(() => {
    resetMermaidFrameDocumentLoaderForTest();
  });

  it('does not fetch by itself and picks up the document when it is loaded', async () => {
    const fetcher = jest.fn(() =>
      Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'text/javascript' }),
        text: () => Promise.resolve('window.a = 1;'),
      } as Response),
    );
    const { result } = renderHook(() => useMermaidFrameDocument());
    expect(fetcher).not.toHaveBeenCalled();
    expect(result.current).toBeNull();

    await act(async () => {
      await loadMermaidFrameDocument(fetcher);
    });

    expect(result.current).toContain('window.a = 1;');
  });

  it('starts with the document that was already loaded', async () => {
    await loadMermaidFrameDocument(() =>
      Promise.resolve({
        ok: true,
        headers: new Headers({ 'content-type': 'text/javascript' }),
        text: () => Promise.resolve('window.b = 2;'),
      } as Response),
    );

    const { result } = renderHook(() => useMermaidFrameDocument());

    expect(result.current).toContain('window.b = 2;');
  });
});
