import {
  ConsoleAttachmentTransientFailureError,
  ConsoleNetworkError,
  isNetworkError,
} from '../lib/consoleApi';
import {
  loadHeldAttachmentRetryTime,
  saveHeldAttachmentRetryTime,
} from '../lib/heldAttachmentRetryStorage';
import { failedSubmitAutoRetryDelayMs } from '../logic/failedSubmitAutoRetry';
import {
  assertHeldUploadsDue,
  HeldUploadWaitingError,
  heldRetryFailureJson,
  heldRetryTimeFor,
  uploadHeldAttachmentsInText,
  uploadOrHoldAttachments,
} from './heldAttachments';

const file = new File(['image'], 'screenshot.png', { type: 'image/png' });
const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);

const heldStore = () => ({
  putAttachments: jest.fn(async () => undefined),
  loadAttachments: jest.fn(async () => [] as File[]),
  deleteAttachments: jest.fn(async () => undefined),
});

describe('uploadOrHoldAttachments rate-limit handling', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(retryNotBeforeEpochMs - 1_000);
    localStorage.clear();
  });

  afterEach(() => {
    localStorage.clear();
    jest.useRealTimers();
  });

  it('stores a retry time for a rate-limited held result, falling back to the backoff when the server sends none', () => {
    const nowEpochMs = Date.UTC(2026, 11, 13, 22, 0, 0);
    const fallbackRetryTime = nowEpochMs + failedSubmitAutoRetryDelayMs(0);
    const cases = [
      {
        reported: 1_700_000_000_000,
        expected: 1_700_000_000_000,
      },
      { reported: undefined, expected: fallbackRetryTime },
      { reported: null, expected: fallbackRetryTime },
      { reported: 'soon', expected: fallbackRetryTime },
    ];

    for (const { reported, expected } of cases) {
      expect(heldRetryTimeFor(reported, nowEpochMs)).toBe(expected);
    }
  });

  it('marks only server-permanent failed held retries as permanent', () => {
    const cases = [
      {
        cause: new ConsoleNetworkError('offline'),
        fileName: 'a.png',
        expected: [
          {
            fileName: 'a.png',
            status: 'failed',
            error: 'offline',
          },
        ],
      },
      {
        cause: new Error('file type is not accepted'),
        fileName: 'b.png',
        expected: [
          {
            fileName: 'b.png',
            status: 'failed',
            error: 'file type is not accepted',
          },
        ],
      },
      {
        cause: new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs: 123,
        }),
        fileName: 'c.png',
        expected: [
          {
            fileName: 'c.png',
            status: 'failed',
            error: 'HTTP 429',
            rateLimited: true,
            retryNotBeforeEpochMs: 123,
          },
        ],
      },
      {
        cause: new ConsoleAttachmentTransientFailureError('temporary', {
          rateLimited: false,
          retryNotBeforeEpochMs: null,
        }),
        fileName: 'd.png',
        expected: [
          {
            fileName: 'd.png',
            status: 'failed',
            error: 'temporary',
          },
        ],
      },
    ];

    for (const { cause, fileName, expected } of cases) {
      expect(JSON.parse(heldRetryFailureJson(fileName, cause))).toEqual(
        expected,
      );
    }
  });

  it('does not upload a held image before its stored retry time when it is sent', async () => {
    // Within the 300 s held-upload cap, so the stored time is not clamped on read.
    const retryTime = Date.now() + 4 * 60 * 1000;
    const store = heldStore();
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    store.loadAttachments.mockResolvedValue([file]);
    const uploadFile = jest.fn(async () =>
      JSON.stringify([
        {
          fileName: 'a.png',
          status: 'uploaded',
          markdown: '![a.png](https://github.com/user-attachments/assets/1)',
        },
      ]),
    );
    saveHeldAttachmentRetryTime('h-9', retryTime);

    await expect(
      uploadHeldAttachmentsInText({
        text: '![held upload a.png](held-attachment:h-9)',
        store,
        uploadFile,
      }),
    ).rejects.toMatchObject({
      rateLimited: true,
      retryNotBeforeEpochMs: retryTime,
    });
    expect(uploadFile).not.toHaveBeenCalled();
  });

  it('refuses to send a comment while a held image still waits for its retry time, as an offline hold', () => {
    saveHeldAttachmentRetryTime('h-7', Date.now() + 10 * 60 * 1000);

    expect(() =>
      assertHeldUploadsDue('![held upload a.png](held-attachment:h-7)'),
    ).toThrow(ConsoleNetworkError);
    expect(() =>
      assertHeldUploadsDue('![held upload a.png](held-attachment:h-7)'),
    ).toThrow('h-7');
  });

  it('allows a held image whose retry time has passed', () => {
    saveHeldAttachmentRetryTime('h-7', Date.now() - 60 * 1000);

    expect(() =>
      assertHeldUploadsDue('![held upload a.png](held-attachment:h-7)'),
    ).not.toThrow();
  });

  it('allows text without a held attachment marker', () => {
    expect(() =>
      assertHeldUploadsDue('a comment without an upload'),
    ).not.toThrow();
  });

  it('uploads a held image whose stored retry time has passed', async () => {
    const retryTime = Date.now() - 60 * 1000;
    const store = heldStore();
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    store.loadAttachments.mockResolvedValue([file]);
    const uploadFile = jest.fn(async () =>
      JSON.stringify([
        {
          fileName: 'a.png',
          status: 'uploaded',
          markdown: '![a.png](https://github.com/user-attachments/assets/1)',
        },
      ]),
    );
    saveHeldAttachmentRetryTime('h-9', retryTime);

    const result = await uploadHeldAttachmentsInText({
      text: '![held upload a.png](held-attachment:h-9)',
      store,
      uploadFile,
    });

    expect(uploadFile).toHaveBeenCalledTimes(1);
    expect(result.text).toContain(
      '![a.png](https://github.com/user-attachments/assets/1)',
    );
  });

  it('stores the reported retry time and refuses to upload again before it when the upload answers with a rate-limited result', async () => {
    // Within the 300 s held-upload cap, so the stored time is not clamped on read.
    const retryTime = Date.now() + 4 * 60 * 1000;
    const store = heldStore();
    store.loadAttachments.mockResolvedValue([
      new File(['image'], 'a.png', { type: 'image/png' }),
    ]);
    const uploadFile = jest.fn(async () =>
      JSON.stringify([
        {
          fileName: 'a.png',
          status: 'failed',
          rateLimited: true,
          retryNotBeforeEpochMs: retryTime,
          error: 'HTTP 429',
        },
      ]),
    );
    const options = {
      text: '![held upload a.png](held-attachment:h-10)',
      store,
      uploadFile,
    };

    await expect(uploadHeldAttachmentsInText(options)).rejects.toBeInstanceOf(
      HeldUploadWaitingError,
    );
    expect(loadHeldAttachmentRetryTime('h-10')).toBe(retryTime);

    await expect(uploadHeldAttachmentsInText(options)).rejects.toBeInstanceOf(
      HeldUploadWaitingError,
    );
    expect(uploadFile).toHaveBeenCalledTimes(1);
  });

  it('turns a rate-limited held upload into a held-waiting network error', async () => {
    const retryNotBeforeEpochMs = Date.now() + 10 * 60 * 1000;
    const store = heldStore();
    store.loadAttachments.mockResolvedValue([
      new File(['image'], 'a.png', { type: 'image/png' }),
    ]);
    const uploadFile = jest.fn(async () => {
      throw new ConsoleAttachmentTransientFailureError('HTTP 429', {
        rateLimited: true,
        retryNotBeforeEpochMs,
      });
    });

    let caught: unknown;
    try {
      await uploadHeldAttachmentsInText({
        text: '![held upload a.png](held-attachment:h-8)',
        store,
        uploadFile,
      });
    } catch (error: unknown) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(HeldUploadWaitingError);
    expect(isNetworkError(caught)).toBe(true);
  });

  it('keeps a network failure held for later delivery', async () => {
    const store = heldStore();
    const result = await uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles: jest.fn(async () => {
        throw new ConsoleNetworkError('upload timed out');
      }),
      store,
      createId: () => 'held-image',
    });

    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'screenshot.png',
        status: 'held',
        markdown: '![held upload screenshot.png](held-attachment:held-image)',
      },
    ]);
    expect(store.putAttachments).toHaveBeenCalledWith('held-image', [file]);
  });

  it('holds a rate-limited file reported inside a successful upload result, keeping the uploaded files', async () => {
    const files = ['a.png', 'b.png'].map(
      (fileName) => new File(['image'], fileName, { type: 'image/png' }),
    );
    const store = heldStore();
    const uploadFiles = jest.fn(async () =>
      JSON.stringify([
        {
          fileName: 'a.png',
          status: 'uploaded',
          markdown: '![a.png](https://github.com/user-attachments/assets/1)',
        },
        {
          fileName: 'b.png',
          status: 'failed',
          rateLimited: true,
          retryNotBeforeEpochMs,
          error: 'HTTP 429',
        },
      ]),
    );

    const result = await uploadOrHoldAttachments({
      files,
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-b',
    });

    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'a.png',
        status: 'uploaded',
        markdown: '![a.png](https://github.com/user-attachments/assets/1)',
      },
      {
        fileName: 'b.png',
        status: 'held',
        markdown: '![held upload b.png](held-attachment:held-b)',
        retryNotBeforeEpochMs,
      },
    ]);
    const storedNames = (
      store.putAttachments.mock.calls as unknown as Array<[string, File[]]>
    )
      .filter(([id]) => id === 'held-b')
      .flatMap(([, heldFiles]) => heldFiles.map((file) => file.name));
    expect(storedNames).toEqual(['b.png']);
    expect(storedNames).not.toContain('a.png');
    expect(uploadFiles).toHaveBeenCalledTimes(1);
  });

  it('stores the reported retry time for the held file', async () => {
    const file = new File(['image'], 'a.png', { type: 'image/png' });
    const store = heldStore();
    const uploadFiles = jest.fn(async () =>
      JSON.stringify([
        {
          fileName: 'a.png',
          status: 'failed',
          rateLimited: true,
          retryNotBeforeEpochMs,
        },
      ]),
    );

    await uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-a',
    });

    expect(loadHeldAttachmentRetryTime('held-a')).toBe(retryNotBeforeEpochMs);
  });

  it('holds the second of two same-named files, not the first, when the second is rate limited', async () => {
    const firstFile = new File(['first'], 'a.png', { type: 'image/png' });
    const secondFile = new File(['second'], 'a.png', { type: 'image/png' });
    const store = heldStore();
    const uploadFiles = jest.fn(async () =>
      JSON.stringify([
        {
          fileName: 'a.png',
          status: 'uploaded',
          markdown: '![a.png](https://github.com/user-attachments/assets/1)',
        },
        {
          fileName: 'a.png',
          status: 'failed',
          rateLimited: true,
          retryNotBeforeEpochMs,
          error: 'HTTP 429',
        },
      ]),
    );

    await uploadOrHoldAttachments({
      files: [firstFile, secondFile],
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-second',
    });

    expect(store.putAttachments).toHaveBeenCalledTimes(1);
    const putCalls = store.putAttachments.mock.calls as unknown as Array<
      [string, File[]]
    >;
    expect(putCalls[0]?.[1][0]).toBe(secondFile);
    expect(putCalls[0]?.[1][0]).not.toBe(firstFile);
  });

  it('rethrows a transient failure that is not rate limited', async () => {
    const failure = new ConsoleAttachmentTransientFailureError('temporary', {
      rateLimited: false,
      retryNotBeforeEpochMs: null,
    });

    await expect(
      uploadOrHoldAttachments({
        files: file,
        online: true,
        uploadFiles: jest.fn(async () => {
          throw failure;
        }),
        store: heldStore(),
        createId: () => 'unused',
      }),
    ).rejects.toBe(failure);
  });

  it('holds a rate-limited throw immediately with its retry time and does not retry inside the helper', async () => {
    const store = heldStore();
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      );

    const result = await uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-image',
    });

    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'screenshot.png',
        status: 'held',
        markdown: '![held upload screenshot.png](held-attachment:held-image)',
        retryNotBeforeEpochMs,
      },
    ]);
    expect(store.putAttachments).toHaveBeenCalledWith('held-image', [file]);
    expect(uploadFiles).toHaveBeenCalledTimes(1);
  });

  it('reports the retry time when the upload is rate limited', async () => {
    const store = heldStore();
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      );

    const result = await uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-image',
    });

    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'screenshot.png',
        status: 'held',
        markdown: '![held upload screenshot.png](held-attachment:held-image)',
        retryNotBeforeEpochMs,
      },
    ]);
    expect(store.putAttachments).toHaveBeenCalledWith('held-image', [file]);
    expect(uploadFiles).toHaveBeenCalledTimes(1);
  });

  it('holds the files with the reported retry time when the upload is rate limited', async () => {
    const store = heldStore();
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      );

    const result = await uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-image',
    });

    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'screenshot.png',
        status: 'held',
        markdown: '![held upload screenshot.png](held-attachment:held-image)',
        retryNotBeforeEpochMs,
      },
    ]);
    expect(store.putAttachments).toHaveBeenCalledWith('held-image', [file]);
    expect(uploadFiles).toHaveBeenCalledTimes(1);
  });

  it('keeps a permanent upload failure as an error', async () => {
    const failure = new Error('policy rejected');

    await expect(
      uploadOrHoldAttachments({
        files: file,
        online: true,
        uploadFiles: jest.fn(async () => {
          throw failure;
        }),
        store: heldStore(),
        createId: () => 'unused',
      }),
    ).rejects.toBe(failure);
  });
});
