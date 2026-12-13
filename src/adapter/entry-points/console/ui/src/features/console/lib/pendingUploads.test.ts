import {
  markdownFromUploadResult,
  PendingUploadFailedError,
  registerPendingUpload,
  registerPendingUploadBatch,
  resolvePendingUploadPlaceholders,
  uploadingPlaceholderFor,
} from './pendingUploads';

const deferred = <T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (cause: unknown) => void;
} => {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
};

describe('resolvePendingUploadPlaceholders', () => {
  it('returns the body unchanged when it holds no upload placeholder', async () => {
    await expect(
      resolvePendingUploadPlaceholders('scope-plain', 'Plain comment'),
    ).resolves.toBe('Plain comment');
  });

  it('waits for the upload and substitutes its markdown for the placeholder', async () => {
    const upload = deferred<string>();
    registerPendingUpload('scope-wait', 'shot.png', upload.promise);
    const body = `See:\n\n${uploadingPlaceholderFor('shot.png')}\nThanks`;
    const resolved = resolvePendingUploadPlaceholders('scope-wait', body);
    upload.resolve('![shot](https://github.com/user-attachments/assets/abc)');
    await expect(resolved).resolves.toBe(
      'See:\n\n![shot](https://github.com/user-attachments/assets/abc)\nThanks',
    );
  });

  it('resolves again to the same markdown so a retried post still carries the image', async () => {
    registerPendingUpload(
      'scope-retry',
      'retry.png',
      Promise.resolve('![retry](https://example.test/retry.png)'),
    );
    const body = uploadingPlaceholderFor('retry.png');
    await resolvePendingUploadPlaceholders('scope-retry', body);
    await expect(
      resolvePendingUploadPlaceholders('scope-retry', body),
    ).resolves.toBe('![retry](https://example.test/retry.png)');
  });

  it('rejects with the file name when the upload fails, so nothing is posted', async () => {
    registerPendingUpload(
      'scope-fail',
      'broken.png',
      Promise.reject(new Error('No GitHub web session is available')),
    );
    const failure = resolvePendingUploadPlaceholders(
      'scope-fail',
      uploadingPlaceholderFor('broken.png'),
    );
    await expect(failure).rejects.toBeInstanceOf(PendingUploadFailedError);
    await expect(failure).rejects.toThrow(
      'Image upload failed for broken.png; the comment was not posted. No GitHub web session is available',
    );
  });

  it('rejects a placeholder that has no pending upload instead of posting it literally', async () => {
    await expect(
      resolvePendingUploadPlaceholders(
        'scope-missing',
        uploadingPlaceholderFor('lost.png'),
      ),
    ).rejects.toThrow('the upload is no longer pending; attach the image again');
  });

  it('does not resolve an upload registered under a different item scope', async () => {
    registerPendingUpload(
      'scope-owner',
      'same.png',
      Promise.resolve('![same](https://example.test/same.png)'),
    );
    await expect(
      resolvePendingUploadPlaceholders(
        'scope-other',
        uploadingPlaceholderFor('same.png'),
      ),
    ).rejects.toThrow('the upload is no longer pending');
  });
});

describe('markdownFromUploadResult', () => {
  const markdown = '![a](https://example.test/a.png)';
  const cases: {
    name: string;
    rawResult: string;
    fileIndex: number;
    fileCount: number;
    expected: string | { error: string };
  }[] = [
    {
      name: 'single file returns the response as markdown',
      rawResult: markdown,
      fileIndex: 0,
      fileCount: 1,
      expected: markdown,
    },
    {
      name: 'batch reads the markdown of its own slot',
      rawResult: JSON.stringify([
        { status: 'uploaded', markdown: '![x](x)' },
        { status: 'uploaded', markdown },
      ]),
      fileIndex: 1,
      fileCount: 2,
      expected: markdown,
    },
    {
      name: 'held result carries its markdown',
      rawResult: JSON.stringify([{ status: 'held', markdown }]),
      fileIndex: 0,
      fileCount: 1,
      expected: markdown,
    },
    {
      name: 'failed slot reports its own error',
      rawResult: JSON.stringify([
        { status: 'failed', error: 'too large' },
      ]),
      fileIndex: 0,
      fileCount: 1,
      expected: { error: 'too large' },
    },
    {
      name: 'batch without a slot for the file fails',
      rawResult: JSON.stringify([]),
      fileIndex: 0,
      fileCount: 2,
      expected: { error: 'failed to upload file' },
    },
    {
      name: 'non-JSON response for several files fails',
      rawResult: markdown,
      fileIndex: 0,
      fileCount: 2,
      expected: { error: 'Upload failed: a.png' },
    },
  ];
  it.each(cases)('$name', ({ rawResult, fileIndex, fileCount, expected }) => {
    if (typeof expected === 'string') {
      expect(
        markdownFromUploadResult(rawResult, fileIndex, fileCount, 'a.png'),
      ).toBe(expected);
      return;
    }
    expect(() =>
      markdownFromUploadResult(rawResult, fileIndex, fileCount, 'a.png'),
    ).toThrow(expected.error);
  });
});

describe('registerPendingUploadBatch', () => {
  it('registers each file of one request under its own markdown slot', async () => {
    const upload = Promise.resolve(
      JSON.stringify([
        { status: 'uploaded', markdown: '![one](https://example.test/1.png)' },
        { status: 'uploaded', markdown: '![two](https://example.test/2.png)' },
      ]),
    );
    registerPendingUploadBatch('scope-batch', ['1.png', '2.png'], upload);
    await expect(
      resolvePendingUploadPlaceholders(
        'scope-batch',
        `${uploadingPlaceholderFor('1.png')}\n${uploadingPlaceholderFor('2.png')}`,
      ),
    ).resolves.toBe(
      '![one](https://example.test/1.png)\n![two](https://example.test/2.png)',
    );
  });
});
