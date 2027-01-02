import {
  attachmentMarkdownFromResult,
  ConsoleAttachmentPermanentFailureError,
  postConsoleAttachment,
} from './consoleApi';

describe('attachmentMarkdownFromResult', () => {
  it('returns the markdown link of a single uploaded file from the batch results', () => {
    expect(
      attachmentMarkdownFromResult(
        JSON.stringify([
          {
            fileName: 'A.png',
            status: 'uploaded',
            markdown: '![A.png](https://example.com/A.png)',
          },
        ]),
      ),
    ).toBe('![A.png](https://example.com/A.png)');
  });

  it('throws the error text of a single file that failed to upload', () => {
    expect(() =>
      attachmentMarkdownFromResult(
        JSON.stringify([
          {
            fileName: 'A.png',
            status: 'failed',
            error: 'distinctive helper failure reason',
          },
        ]),
      ),
    ).toThrow(new Error('distinctive helper failure reason'));
  });

  it('returns a non-JSON markdown string unchanged', () => {
    expect(
      attachmentMarkdownFromResult('![B.png](https://example.com/B.png)'),
    ).toBe('![B.png](https://example.com/B.png)');
  });

  it('uses the real single-file upload request end to end', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        ({
          ok: true,
          json: async () => ({
            ok: true,
            results: [
              {
                fileName: 'C.png',
                status: 'uploaded',
                markdown: '![C.png](https://example.com/C.png)',
              },
            ],
          }),
        }) as Response,
    );
    try {
      const rawResult = await postConsoleAttachment({
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'C.png',
        contentBase64: 'AAAA',
      });

      expect(attachmentMarkdownFromResult(rawResult)).toBe(
        '![C.png](https://example.com/C.png)',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('postConsoleAttachment', () => {
  it('does not abort an upload request at 300000 ms', async () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn(
      async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('upload request aborted'));
          });
        }),
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response(JSON.stringify({ receivedBytes: 0 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        : fetchMock(input, init)) as typeof fetch;
    try {
      const uploadPromise = postConsoleAttachment({
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'slow.png',
        contentBase64: 'AQI=',
      });
      void uploadPromise.catch(() => undefined);

      await jest.advanceTimersByTimeAsync(300000);

      const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(requestInit.signal?.aborted).toBe(false);
    } finally {
      globalThis.fetch = originalFetch;
      jest.useRealTimers();
    }
  });

  it('aborts an upload request at 360000 ms', async () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn(
      async (
        _input: RequestInfo | URL,
        init?: RequestInit,
      ): Promise<Response> =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new Error('upload request aborted'));
          });
        }),
    );
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response(JSON.stringify({ receivedBytes: 0 }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          })
        : fetchMock(input, init)) as typeof fetch;
    try {
      const uploadPromise = postConsoleAttachment({
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'slow.png',
        contentBase64: 'AQI=',
      });
      void uploadPromise.catch(() => undefined);

      await jest.advanceTimersByTimeAsync(360000);

      const requestInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(requestInit.signal?.aborted).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
      jest.useRealTimers();
    }
  });
});

describe('attachmentMarkdownFromResult failure classes', () => {
  const failedResult = (extra: Record<string, unknown>): string =>
    JSON.stringify([
      {
        fileName: 'A.png',
        status: 'failed',
        error: 'distinctive failure reason',
        ...extra,
      },
    ]);

  it('throws a ConsoleAttachmentPermanentFailureError carrying the reason for a failed file flagged permanent', () => {
    let thrown: unknown;
    try {
      attachmentMarkdownFromResult(failedResult({ permanent: true }));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).name).toBe(
      'ConsoleAttachmentPermanentFailureError',
    );
    expect((thrown as Error).message).toBe('distinctive failure reason');
  });

  it.each([
    { name: 'flagged transient', extra: { permanent: false } },
    { name: 'without a permanent flag', extra: {} },
    {
      name: 'with a non-boolean permanent value',
      extra: { permanent: 'true' },
    },
  ])(
    'throws a plain Error with the reason for a failed file $name',
    ({ extra }) => {
      let thrown: unknown;
      try {
        attachmentMarkdownFromResult(failedResult(extra));
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
      expect((thrown as Error).message).toBe('distinctive failure reason');
    },
  );

  it('throws a plain Error with the default text when a failed permanent file has no reason', () => {
    let thrown: unknown;
    try {
      attachmentMarkdownFromResult(
        JSON.stringify([
          { fileName: 'A.png', status: 'failed', permanent: true },
        ]),
      );
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toBe('failed to upload file');
  });

  it('throws a plain Error with the default text for an empty results list', () => {
    let thrown: unknown;
    try {
      attachmentMarkdownFromResult('[]');
    } catch (error) {
      thrown = error;
    }
    expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toBe('failed to upload file');
  });
});

describe('postConsoleAttachment failure responses', () => {
  const respondWith = (status: number, payload: unknown): void => {
    const uploadFetch = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        ({
          ok: status >= 200 && status < 300,
          status,
          text: async () => JSON.stringify(payload),
          json: async () => payload,
        }) as Response,
    );
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(input, init)) as typeof fetch;
  };
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  const upload = (): Promise<string> =>
    postConsoleAttachment({
      pjcode: 'acme',
      url: 'https://github.com/o/r/issues/1',
      files: [{ fileName: 'empty.txt', contentBase64: '' }],
    });

  it('throws a ConsoleAttachmentPermanentFailureError with the server reason for HTTP 400', async () => {
    respondWith(400, {
      error: 'files must contain fileName and contentBase64',
    });

    const thrown = await upload().then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toBe(
      'files must contain fileName and contentBase64',
    );
  });

  it('throws the raw body as the reason for an HTTP 400 without a JSON error field', async () => {
    globalThis.fetch = jest.fn(
      async () =>
        ({
          ok: false,
          status: 400,
          text: async () => 'plain bad request',
        }) as Response,
    );

    const thrown = await upload().then(
      () => null,
      (error: unknown) => error,
    );

    expect(thrown).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect((thrown as Error).message).toBe('plain bad request');
  });

  it.each([401, 403, 404, 413, 422, 429, 500, 502, 503])(
    'throws a plain Error with the server reason for HTTP %s',
    async (status) => {
      respondWith(status, { error: `reason for ${status}` });

      const thrown = await upload().then(
        () => null,
        (error: unknown) => error,
      );

      expect(thrown).toBeInstanceOf(Error);
      expect(thrown).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
      expect((thrown as Error).message).toBe(`reason for ${status}`);
    },
  );

  it('throws the HTTP status text when the failure response has no body', async () => {
    globalThis.fetch = jest.fn(
      async () =>
        ({ ok: false, status: 503, text: async () => '' }) as Response,
    );

    await expect(upload()).rejects.toThrow('HTTP 503');
  });

  it('throws when a successful response carries no results', async () => {
    respondWith(200, { ok: true });

    await expect(upload()).rejects.toThrow(
      'attachment results were not returned',
    );
  });

  it('keeps the permanent flag of a failed file in the results returned for the batch', async () => {
    respondWith(200, {
      ok: true,
      results: [
        {
          fileName: 'huge.png',
          status: 'failed',
          error: 'policy failed with HTTP 422',
          permanent: true,
        },
      ],
    });

    const raw = await upload();

    expect(JSON.parse(raw)).toEqual([
      {
        fileName: 'huge.png',
        status: 'failed',
        error: 'policy failed with HTTP 422',
        permanent: true,
      },
    ]);
    expect(() => attachmentMarkdownFromResult(raw)).toThrow(
      ConsoleAttachmentPermanentFailureError,
    );
  });
});

describe('postConsoleAttachment single-file request shape', () => {
  it('sends a single-file request as a files array of length 1 without a top-level fileName', async () => {
    const originalFetch = globalThis.fetch;
    const fetchMock = jest.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        ({
          ok: true,
          json: async () => ({ ok: true, results: [] }),
        }) as Response,
    );
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : fetchMock(input, init)) as typeof fetch;
    try {
      await postConsoleAttachment({
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'single.png',
        contentBase64: 'AQI=',
      });

      const sentBody: unknown = JSON.parse(
        String(fetchMock.mock.calls[0]?.[1]?.body),
      );
      expect(sentBody).toEqual({
        pjcode: 'acme',
        url: 'https://github.com/o/r/issues/1',
        fileName: 'single.png',
        contentBase64: 'AQI=',
        files: [{ fileName: 'single.png', contentBase64: 'AQI=' }],
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
