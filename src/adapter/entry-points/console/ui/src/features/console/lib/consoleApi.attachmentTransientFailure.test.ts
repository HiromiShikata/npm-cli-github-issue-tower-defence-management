import {
  attachmentMarkdownFromResult,
  ConsoleAttachmentPermanentFailureError,
  ConsoleAttachmentTransientFailureError,
  postConsoleAttachment,
} from './consoleApi';

const RETRY_NOT_BEFORE_EPOCH_MS = Date.UTC(2026, 11, 8, 3, 30, 0);

const catchError = (run: () => unknown): unknown => {
  try {
    run();
  } catch (error) {
    return error;
  }
  throw new Error('expected the call to throw');
};

describe('ConsoleAttachmentTransientFailureError', () => {
  it('carries its message and the two retry fields', () => {
    const error = new ConsoleAttachmentTransientFailureError('boom', {
      rateLimited: true,
      retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
    });

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect(error.message).toBe('boom');
    expect(error.rateLimited).toBe(true);
    expect(error.retryNotBeforeEpochMs).toBe(RETRY_NOT_BEFORE_EPOCH_MS);
    expect(error.hasPermanentFailure).toBe(false);
  });

  it('carries hasPermanentFailure when the option is true', () => {
    const error = new ConsoleAttachmentTransientFailureError('boom', {
      rateLimited: true,
      retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
      hasPermanentFailure: true,
    });

    expect(error.hasPermanentFailure).toBe(true);
  });
});

describe('attachmentMarkdownFromResult failed elements', () => {
  it.each<{
    name: string;
    element: Record<string, unknown>;
    expectedRateLimited: boolean;
    expectedRetryNotBeforeEpochMs: number | null;
  }>([
    {
      name: 'a rate-limited failure with a reported time',
      element: {
        fileName: 'A.png',
        status: 'failed',
        error: 'rate-limited (HTTP 429)',
        permanent: false,
        rateLimited: true,
        retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
    },
    {
      name: 'a rate-limited failure without a reported time',
      element: {
        fileName: 'A.png',
        status: 'failed',
        error: 'rate-limited (HTTP 429)',
        permanent: false,
        rateLimited: true,
      },
      expectedRateLimited: true,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'a transient failure carrying neither field',
      element: {
        fileName: 'A.png',
        status: 'failed',
        error: 'HTTP 500',
        permanent: false,
      },
      expectedRateLimited: false,
      expectedRetryNotBeforeEpochMs: null,
    },
    {
      name: 'a failure without an error text',
      element: { fileName: 'A.png', status: 'failed' },
      expectedRateLimited: false,
      expectedRetryNotBeforeEpochMs: null,
    },
  ])(
    'throws a ConsoleAttachmentTransientFailureError for $name',
    ({ element, expectedRateLimited, expectedRetryNotBeforeEpochMs }) => {
      const error = catchError(() =>
        attachmentMarkdownFromResult(JSON.stringify([element])),
      );

      expect(error).toBeInstanceOf(ConsoleAttachmentTransientFailureError);
      expect(error).not.toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
      const transient = error as ConsoleAttachmentTransientFailureError;
      expect(transient.message).toBe(
        typeof element.error === 'string'
          ? element.error
          : 'failed to upload file',
      );
      expect(transient.rateLimited).toBe(expectedRateLimited);
      expect(transient.retryNotBeforeEpochMs).toBe(
        expectedRetryNotBeforeEpochMs,
      );
    },
  );

  it('keeps throwing the permanent error for a permanent failed element, even when it also says rate limited', () => {
    const error = catchError(() =>
      attachmentMarkdownFromResult(
        JSON.stringify([
          {
            fileName: 'A.png',
            status: 'failed',
            error: 'HTTP 422',
            permanent: true,
            rateLimited: true,
          },
        ]),
      ),
    );

    expect(error).toBeInstanceOf(ConsoleAttachmentPermanentFailureError);
    expect(error).not.toBeInstanceOf(ConsoleAttachmentTransientFailureError);
  });

  it('carries the fields of the server response through the real upload request', async () => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = jest.fn(
      async () =>
        ({
          ok: true,
          json: async () => ({
            ok: true,
            results: [
              {
                fileName: 'C.png',
                status: 'failed',
                error: 'rate-limited (HTTP 429)',
                permanent: false,
                rateLimited: true,
                retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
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

      const error = catchError(() => attachmentMarkdownFromResult(rawResult));
      expect(error).toBeInstanceOf(ConsoleAttachmentTransientFailureError);
      expect(error).toMatchObject({
        rateLimited: true,
        retryNotBeforeEpochMs: RETRY_NOT_BEFORE_EPOCH_MS,
      });
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});
