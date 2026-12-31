import { act, renderHook } from '@testing-library/react';
import { buildMermaidFrameReceiverDocument } from '../../../../../mermaidFrameInlineDocument';
import { sharedConsoleRequestPriorityGate } from '../lib/consoleRequestPriorityGate';
import {
  loadMermaidFrameDocument,
  resetMermaidFrameDocumentLoaderForTest,
} from '../lib/mermaidFrameDocumentLoader';
import { useMermaidFrameDocument } from './useMermaidFrameDocument';

const javascriptResponse = (body: string): Response => {
  const response = new Response(body);
  Object.assign(response, {
    ok: true,
    headers: new Headers({ 'content-type': 'text/javascript' }),
  });
  return response;
};

describe('useMermaidFrameDocument', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    resetMermaidFrameDocumentLoaderForTest();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  it('starts pending and resolves the document', async () => {
    const fetcher = jest.fn(() =>
      Promise.resolve(javascriptResponse('window.a = 1;')),
    );
    globalThis.fetch = fetcher;
    const { result } = renderHook(() => useMermaidFrameDocument());
    expect(result.current).toEqual({ status: 'pending' });
    expect(fetcher).toHaveBeenCalledTimes(1);

    await act(async () => {
      await Promise.resolve();
    });

    expect(result.current).toEqual({
      status: 'ready',
      document: buildMermaidFrameReceiverDocument(),
      script: 'window.a = 1;',
    });
  });

  it('starts with the document that was already loaded', async () => {
    await loadMermaidFrameDocument(() =>
      Promise.resolve(javascriptResponse('window.b = 2;')),
    );

    const { result } = renderHook(() => useMermaidFrameDocument());

    expect(result.current).toEqual({
      status: 'ready',
      document: buildMermaidFrameReceiverDocument(),
      script: 'window.b = 2;',
    });
  });

  it('defers loading while foreground media is pending', async () => {
    const fetcher = jest.fn(() =>
      Promise.resolve(javascriptResponse('window.c = 3;')),
    );
    globalThis.fetch = fetcher;
    const releaseMedia =
      sharedConsoleRequestPriorityGate.beginForegroundMedia();

    renderHook(() => useMermaidFrameDocument());
    expect(fetcher).not.toHaveBeenCalled();

    releaseMedia();
    await act(async () => {
      await Promise.resolve();
    });

    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not load after unmounting while foreground media is pending', () => {
    const fetcher = jest.fn(() =>
      Promise.resolve(javascriptResponse('window.d = 4;')),
    );
    globalThis.fetch = fetcher;
    const releaseMedia =
      sharedConsoleRequestPriorityGate.beginForegroundMedia();
    const { unmount } = renderHook(() => useMermaidFrameDocument());

    unmount();
    releaseMedia();

    expect(fetcher).not.toHaveBeenCalled();
  });
});
