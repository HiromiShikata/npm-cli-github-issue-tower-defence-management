import {
  ConsoleAttachmentTransientFailureError,
  ConsoleNetworkError,
} from '../lib/consoleApi';
import { loadHeldAttachmentRetryTime } from '../lib/heldAttachmentRetryStorage';
import { uploadOrHoldAttachments } from './heldAttachments';

const file = new File(['image'], 'screenshot.png', { type: 'image/png' });
const retryNotBeforeEpochMs = Date.UTC(2026, 11, 13, 16, 40, 0);

const heldStore = () => ({
  putAttachments: jest.fn(async () => undefined),
  loadAttachments: jest.fn(async () => []),
  deleteAttachments: jest.fn(async () => undefined),
});

describe('uploadOrHoldAttachments rate-limit handling', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(retryNotBeforeEpochMs - 1_000);
  });

  afterEach(() => {
    jest.useRealTimers();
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

  it('waits until the reported retry time and retries a rate-limited upload once', async () => {
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      )
      .mockResolvedValueOnce(
        JSON.stringify([
          {
            fileName: 'screenshot.png',
            status: 'uploaded',
            markdown:
              '![screenshot.png](https://github.com/user-attachments/1)',
          },
        ]),
      );

    const resultPromise = uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store: heldStore(),
      createId: () => 'unused',
    });
    await Promise.resolve();
    expect(uploadFiles).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(999);
    expect(uploadFiles).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await expect(resultPromise).resolves.toContain('user-attachments/1');
    expect(uploadFiles).toHaveBeenCalledTimes(2);
  });

  it('reports the retry time before waiting when the upload is rate limited', async () => {
    const onRetryScheduled = jest.fn();
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      )
      .mockResolvedValueOnce(JSON.stringify([]));

    const resultPromise = uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store: heldStore(),
      createId: () => 'unused',
      onRetryScheduled,
    } as Parameters<typeof uploadOrHoldAttachments>[0]);
    await Promise.resolve();

    expect(onRetryScheduled).toHaveBeenCalledTimes(1);
    expect(onRetryScheduled).toHaveBeenCalledWith(retryNotBeforeEpochMs);
    expect(uploadFiles).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(retryNotBeforeEpochMs - Date.now() - 1);
    expect(uploadFiles).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    await resultPromise;
    expect(uploadFiles).toHaveBeenCalledTimes(2);
  });

  it('holds the files with the reported retry time when the retried upload is rate limited again', async () => {
    const store = heldStore();
    const uploadFiles = jest
      .fn<Promise<string>, [File | File[]]>()
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      )
      .mockRejectedValueOnce(
        new ConsoleAttachmentTransientFailureError('HTTP 429', {
          rateLimited: true,
          retryNotBeforeEpochMs,
        }),
      );

    const resultPromise = uploadOrHoldAttachments({
      files: file,
      online: true,
      uploadFiles,
      store,
      createId: () => 'held-image',
    });
    await Promise.resolve();
    expect(uploadFiles).toHaveBeenCalledTimes(1);

    await jest.advanceTimersByTimeAsync(1_001);
    const result = await resultPromise;

    expect(JSON.parse(result)).toEqual([
      {
        fileName: 'screenshot.png',
        status: 'held',
        markdown: '![held upload screenshot.png](held-attachment:held-image)',
        retryNotBeforeEpochMs,
      },
    ]);
    expect(store.putAttachments).toHaveBeenCalledWith('held-image', [file]);
    expect(uploadFiles).toHaveBeenCalledTimes(2);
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
