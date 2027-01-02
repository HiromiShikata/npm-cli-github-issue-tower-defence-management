import {
  ATTACHMENT_UPLOAD_BROWSER_ABORT_MS,
  ConsoleNetworkError,
  postConsoleAttachment,
} from './consoleApi';

describe('postConsoleAttachment timeout', () => {
  it('reports an upload that passes the browser abort as a network failure', async () => {
    jest.useFakeTimers();
    const originalFetch = global.fetch;
    const uploadFetch = jest.fn(
      (_url: RequestInfo | URL, init?: RequestInit) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('aborted', 'AbortError'));
          });
        }),
    );
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(url, init)) as typeof fetch;
    try {
      const upload = postConsoleAttachment({
        pjcode: 'pj',
        url: 'https://github.com/owner/repo/issues/1',
        fileName: 'a.png',
        contentBase64: 'AA==',
      });
      const assertion =
        expect(upload).rejects.toBeInstanceOf(ConsoleNetworkError);
      await jest.advanceTimersByTimeAsync(ATTACHMENT_UPLOAD_BROWSER_ABORT_MS);
      await assertion;
    } finally {
      global.fetch = originalFetch;
      jest.useRealTimers();
    }
  });
});
