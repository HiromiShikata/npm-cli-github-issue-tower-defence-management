import {
  allocateUploadDisplayName,
  assertNoUnfinishedUploadPlaceholder,
  assertNoUnfinishedUploadPlaceholderInRequest,
  claimPendingUploads,
  markdownFromUploadResult,
  PendingUploadFailedError,
  registerPendingUploadBatch,
  uploadDisplayNameFor,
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

const uploadedResult = (markdown: string): string =>
  JSON.stringify([{ status: 'uploaded', markdown }]);

describe('claimPendingUploads', () => {
  it('refuses only the failed same-name upload without returning the successful image', async () => {
    const failed = Promise.reject(new Error('failed image'));
    const succeeded = Promise.resolve(
      uploadedResult('![second](https://example.test/second.png)'),
    );
    registerPendingUploadBatch(
      'scope-same-name-failure',
      ['image.png'],
      failed,
    );
    registerPendingUploadBatch(
      'scope-same-name-failure',
      ['image.png (2)'],
      succeeded,
    );

    const body = [
      uploadingPlaceholderFor('image.png'),
      uploadingPlaceholderFor('image.png (2)'),
    ].join('\n');
    const failure = claimPendingUploads(
      'scope-same-name-failure',
      body,
    ).resolve();

    await expect(failure).rejects.toBeInstanceOf(PendingUploadFailedError);
    await expect(failure).rejects.toThrow(
      'Image upload failed for image.png; the comment was not posted. failed image',
    );
  });

  it('resolves the ordinal-1 upload when only its placeholder remains', async () => {
    const first = Promise.resolve(
      uploadedResult('![first](https://example.test/first.png)'),
    );
    const second = Promise.resolve(
      uploadedResult('![second](https://example.test/second.png)'),
    );
    const releaseFirst = registerPendingUploadBatch(
      'scope-only-first',
      ['image.png'],
      first,
    );
    const releaseSecond = registerPendingUploadBatch(
      'scope-only-first',
      ['image.png (2)'],
      second,
    );
    await Promise.all([first, second]);
    await Promise.resolve();
    await Promise.resolve();
    releaseFirst();
    releaseSecond();

    await expect(
      claimPendingUploads(
        'scope-only-first',
        uploadingPlaceholderFor('image.png'),
      ).resolve(),
    ).resolves.toBe('![first](https://example.test/first.png)');
  });

  it('resolves both same-name display placeholders in body order', async () => {
    registerPendingUploadBatch(
      'scope-both-same-name',
      ['image.png'],
      Promise.resolve(
        uploadedResult('![first](https://example.test/first.png)'),
      ),
    );
    registerPendingUploadBatch(
      'scope-both-same-name',
      ['image.png (2)'],
      Promise.resolve(
        uploadedResult('![second](https://example.test/second.png)'),
      ),
    );

    await expect(
      claimPendingUploads(
        'scope-both-same-name',
        `${uploadingPlaceholderFor('image.png')} then ${uploadingPlaceholderFor('image.png (2)')}`,
      ).resolve(),
    ).resolves.toBe(
      '![first](https://example.test/first.png) then ![second](https://example.test/second.png)',
    );
  });

  it('allocates the smallest unused display name across draft, pending, and received uploads', () => {
    const fileName = 'allocation-image.png';
    expect(uploadDisplayNameFor(fileName, 1)).toBe(fileName);
    expect(uploadDisplayNameFor(fileName, 2)).toBe(`${fileName} (2)`);
    registerPendingUploadBatch(
      'scope-allocation',
      [fileName],
      new Promise<string>(() => undefined),
    );
    expect(allocateUploadDisplayName(fileName, 'Draft')).toBe(
      `${fileName} (2)`,
    );
    expect(allocateUploadDisplayName(fileName, 'Draft')).toBe(
      `${fileName} (2)`,
    );
    expect(
      allocateUploadDisplayName(fileName, uploadingPlaceholderFor(fileName)),
    ).toBe(`${fileName} (2)`);
  });

  it('sends an image received before the send when its batch is released on settle, as ConsolePage does', async () => {
    const upload = Promise.resolve(
      uploadedResult('![photo](https://example.test/photo.png)'),
    );
    const release = registerPendingUploadBatch(
      'scope-settled-release',
      ['photo.png'],
      upload,
    );
    void upload.then(release, release);
    await upload;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    await expect(
      claimPendingUploads(
        'scope-settled-release',
        uploadingPlaceholderFor('photo.png'),
      ).resolve(),
    ).resolves.toBe('![photo](https://example.test/photo.png)');
  });

  it('resolves legacy placeholders in occurrence order for same-name registrations', async () => {
    registerPendingUploadBatch(
      'scope-legacy-single',
      ['image.png'],
      Promise.resolve(uploadedResult('![one](https://example.test/one.png)')),
    );
    await expect(
      claimPendingUploads(
        'scope-legacy-single',
        '![uploading image.png]()',
      ).resolve(),
    ).resolves.toBe('![one](https://example.test/one.png)');

    registerPendingUploadBatch(
      'scope-legacy-two',
      ['image.png'],
      Promise.resolve(uploadedResult('![one](https://example.test/one.png)')),
    );
    registerPendingUploadBatch(
      'scope-legacy-two',
      ['image.png'],
      Promise.resolve(uploadedResult('![two](https://example.test/two.png)')),
    );
    await expect(
      claimPendingUploads(
        'scope-legacy-two',
        '![uploading image.png]()\n![uploading image.png]()',
      ).resolve(),
    ).resolves.toBe(
      '![one](https://example.test/one.png)\n![two](https://example.test/two.png)',
    );
  });

  it('keeps the original uploading placeholder for the ordinal-1 display name', () => {
    expect(uploadingPlaceholderFor('image.png')).toBe(
      '![uploading image.png]()',
    );
  });

  it('returns the body unchanged when it holds no upload placeholder', async () => {
    await expect(
      claimPendingUploads('scope-plain', 'Plain comment').resolve(),
    ).resolves.toBe('Plain comment');
  });

  it('waits for the upload and substitutes its markdown for the placeholder', async () => {
    const upload = deferred<string>();
    registerPendingUploadBatch('scope-wait', ['shot.png'], upload.promise);
    const body = `See:\n\n${uploadingPlaceholderFor('shot.png')}\nThanks`;
    const resolved = claimPendingUploads('scope-wait', body).resolve();
    upload.resolve(uploadedResult('![shot](https://example.test/shot.png)'));
    await expect(resolved).resolves.toBe(
      'See:\n\n![shot](https://example.test/shot.png)\nThanks',
    );
  });

  it('rejects with the file name when the upload fails, so nothing is posted', async () => {
    registerPendingUploadBatch(
      'scope-fail',
      ['broken.png'],
      Promise.reject(new Error('No GitHub web session is available')),
    );
    const failure = claimPendingUploads(
      'scope-fail',
      uploadingPlaceholderFor('broken.png'),
    ).resolve();
    await expect(failure).rejects.toBeInstanceOf(PendingUploadFailedError);
    await expect(failure).rejects.toThrow(
      'Image upload failed for broken.png; the comment was not posted. No GitHub web session is available',
    );
  });

  it('refuses a placeholder that has no pending upload instead of posting it literally', () => {
    expect(() =>
      claimPendingUploads('scope-missing', uploadingPlaceholderFor('lost.png')),
    ).toThrow('the upload is no longer pending');
  });

  it('does not claim an upload registered under a different item scope', () => {
    registerPendingUploadBatch(
      'scope-owner',
      ['same.png'],
      Promise.resolve(uploadedResult('![same](https://example.test/same.png)')),
    );
    expect(() =>
      claimPendingUploads('scope-other', uploadingPlaceholderFor('same.png')),
    ).toThrow('the upload is no longer pending');
  });

  it('keeps a claimed upload usable when the request is released afterwards', async () => {
    const upload = deferred<string>();
    const release = registerPendingUploadBatch(
      'scope-release-after-claim',
      ['held.png'],
      upload.promise,
    );
    const claimed = claimPendingUploads(
      'scope-release-after-claim',
      uploadingPlaceholderFor('held.png'),
    );
    release();
    upload.resolve(uploadedResult('![held](https://example.test/held.png)'));
    await expect(claimed.resolve()).resolves.toBe(
      '![held](https://example.test/held.png)',
    );
  });

  it('a claim stays repeatable after its upload settles and the request is released', async () => {
    const upload = deferred<string>();
    const release = registerPendingUploadBatch(
      'scope-repeat',
      ['once.png'],
      upload.promise,
    );
    const body = uploadingPlaceholderFor('once.png');
    const first = claimPendingUploads('scope-repeat', body).resolve();
    upload.resolve(uploadedResult('![once](https://example.test/once.png)'));
    await expect(first).resolves.toBe('![once](https://example.test/once.png)');
    release();
    await expect(
      claimPendingUploads('scope-repeat', body).resolve(),
    ).resolves.toBe('![once](https://example.test/once.png)');
  });

  it('sends a received image whose placeholder is still in the body after the upload finished', async () => {
    const upload = deferred<string>();
    const release = registerPendingUploadBatch(
      'scope-received',
      ['received.png'],
      upload.promise,
    );
    upload.resolve(uploadedResult('![received](https://example.test/r.png)'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    const body = `Note\n\n${uploadingPlaceholderFor('received.png')}\nEnd`;
    await expect(
      claimPendingUploads('scope-received', body).resolve(),
    ).resolves.toBe('Note\n\n![received](https://example.test/r.png)\nEnd');
  });

  it('still refuses a placeholder whose upload failed and was released', async () => {
    const upload = deferred<string>();
    const release = registerPendingUploadBatch(
      'scope-failed-released',
      ['gone.png'],
      upload.promise,
    );
    upload.reject(new Error('No GitHub web session is available'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    release();
    expect(() =>
      claimPendingUploads(
        'scope-failed-released',
        uploadingPlaceholderFor('gone.png'),
      ),
    ).toThrow('the upload is no longer pending');
  });

  it('refuses a later failed upload with the same file name instead of sending an earlier received image', async () => {
    const earlier = deferred<string>();
    const releaseEarlier = registerPendingUploadBatch(
      'scope-failed-after-received',
      ['dup.png'],
      earlier.promise,
    );
    earlier.resolve(
      uploadedResult('![earlier](https://example.test/earlier.png)'),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseEarlier();
    const later = deferred<string>();
    const releaseLater = registerPendingUploadBatch(
      'scope-failed-after-received',
      ['dup.png'],
      later.promise,
    );
    later.reject(new Error('No GitHub web session is available'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseLater();
    expect(() =>
      claimPendingUploads(
        'scope-failed-after-received',
        uploadingPlaceholderFor('dup.png'),
      ),
    ).toThrow('the upload is no longer pending');
  });

  it('sends the newer received image after an earlier one with the same name was already sent', async () => {
    const earlier = deferred<string>();
    const releaseEarlier = registerPendingUploadBatch(
      'scope-sent-then-newer',
      ['same.png'],
      earlier.promise,
    );
    earlier.resolve(
      uploadedResult('![earlier](https://example.test/earlier.png)'),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseEarlier();
    await expect(
      claimPendingUploads(
        'scope-sent-then-newer',
        uploadingPlaceholderFor('same.png'),
      ).resolve(),
    ).resolves.toBe('![earlier](https://example.test/earlier.png)');
    const newer = deferred<string>();
    const releaseNewer = registerPendingUploadBatch(
      'scope-sent-then-newer',
      ['same.png'],
      newer.promise,
    );
    newer.resolve(uploadedResult('![newer](https://example.test/newer.png)'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseNewer();
    await expect(
      claimPendingUploads(
        'scope-sent-then-newer',
        uploadingPlaceholderFor('same.png'),
      ).resolve(),
    ).resolves.toBe('![newer](https://example.test/newer.png)');
  });

  it('maps two same-name received images to their placeholders in registration order when the later one settles first', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const releaseFirst = registerPendingUploadBatch(
      'scope-settle-order',
      ['pair.png'],
      first.promise,
    );
    const releaseSecond = registerPendingUploadBatch(
      'scope-settle-order',
      ['pair.png'],
      second.promise,
    );
    second.resolve(
      uploadedResult('![second](https://example.test/second.png)'),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseSecond();
    first.resolve(uploadedResult('![first](https://example.test/first.png)'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst();
    const placeholder = uploadingPlaceholderFor('pair.png');
    await expect(
      claimPendingUploads(
        'scope-settle-order',
        `${placeholder} then ${placeholder}`,
      ).resolve(),
    ).resolves.toBe(
      '![first](https://example.test/first.png) then ![second](https://example.test/second.png)',
    );
  });

  it('resolves one placeholder to the ordinal-1 upload when two same-name uploads finished', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const releaseFirst = registerPendingUploadBatch(
      'scope-two-finished',
      ['twin.png'],
      first.promise,
    );
    const releaseSecond = registerPendingUploadBatch(
      'scope-two-finished',
      ['twin.png'],
      second.promise,
    );
    second.resolve(
      uploadedResult('![second](https://example.test/second.png)'),
    );
    first.resolve(uploadedResult('![first](https://example.test/first.png)'));
    await new Promise((resolve) => setTimeout(resolve, 0));
    releaseFirst();
    releaseSecond();
    await expect(
      claimPendingUploads(
        'scope-two-finished',
        uploadingPlaceholderFor('twin.png'),
      ).resolve(),
    ).resolves.toBe('![first](https://example.test/first.png)');
  });

  it('maps two placeholders with the same file name to their uploads in order', async () => {
    const first = deferred<string>();
    const second = deferred<string>();
    const releaseFirst = registerPendingUploadBatch(
      'scope-same',
      ['image.png'],
      first.promise,
    );
    registerPendingUploadBatch('scope-same', ['image.png'], second.promise);
    const placeholder = uploadingPlaceholderFor('image.png');
    const resolved = claimPendingUploads(
      'scope-same',
      `first ${placeholder} second ${placeholder}`,
    ).resolve();
    releaseFirst();
    first.resolve(uploadedResult('![first](https://example.test/first.png)'));
    second.resolve(
      uploadedResult('![second](https://example.test/second.png)'),
    );
    await expect(resolved).resolves.toBe(
      'first ![first](https://example.test/first.png) second ![second](https://example.test/second.png)',
    );
  });

  it('refuses to guess when a deleted placeholder leaves an in-flight upload with the same name', () => {
    registerPendingUploadBatch(
      'scope-stale',
      ['a.png'],
      new Promise<string>(() => undefined),
    );
    registerPendingUploadBatch(
      'scope-stale',
      ['a.png'],
      new Promise<string>(() => undefined),
    );
    expect(() =>
      claimPendingUploads('scope-stale', uploadingPlaceholderFor('a.png')),
    ).toThrow('an earlier upload with this file name is still in progress');
  });

  it('pairs a settled-and-released stale upload away so a later same-name send resolves to its own image', async () => {
    const stale = deferred<string>();
    const releaseStale = registerPendingUploadBatch(
      'scope-stale-released',
      ['a.png'],
      stale.promise,
    );
    releaseStale();
    stale.resolve(uploadedResult('![old](https://example.test/old.png)'));
    registerPendingUploadBatch(
      'scope-stale-released',
      ['a.png'],
      Promise.resolve(uploadedResult('![new](https://example.test/new.png)')),
    );
    await expect(
      claimPendingUploads(
        'scope-stale-released',
        uploadingPlaceholderFor('a.png'),
      ).resolve(),
    ).resolves.toBe('![new](https://example.test/new.png)');
  });

  it('a failed upload does not block a later upload with the same file name', async () => {
    const failed = deferred<string>();
    const releaseFailed = registerPendingUploadBatch(
      'scope-retry-name',
      ['image.png'],
      failed.promise,
    );
    failed.reject(new Error('net down'));
    releaseFailed();
    registerPendingUploadBatch(
      'scope-retry-name',
      ['image.png'],
      Promise.resolve(uploadedResult('![ok](https://example.test/ok.png)')),
    );
    await expect(
      claimPendingUploads(
        'scope-retry-name',
        uploadingPlaceholderFor('image.png'),
      ).resolve(),
    ).resolves.toBe('![ok](https://example.test/ok.png)');
  });
});

describe('assertNoUnfinishedUploadPlaceholder', () => {
  it.each([
    { name: 'plain text passes', body: 'Looks good', throws: false },
    {
      name: 'a finished image link passes',
      body: '![shot](https://example.test/shot.png)',
      throws: false,
    },
    {
      name: 'an unfinished placeholder is refused',
      body: `Still ${uploadingPlaceholderFor('shot.png')}`,
      throws: true,
    },
  ])('$name', ({ body, throws }) => {
    if (throws) {
      expect(() => assertNoUnfinishedUploadPlaceholder(body)).toThrow(
        'an image upload has not finished',
      );
      return;
    }
    expect(() => assertNoUnfinishedUploadPlaceholder(body)).not.toThrow();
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
      rawResult: JSON.stringify([{ status: 'failed', error: 'too large' }]),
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
      claimPendingUploads(
        'scope-batch',
        `${uploadingPlaceholderFor('1.png')}\n${uploadingPlaceholderFor('2.png')}`,
      ).resolve(),
    ).resolves.toBe(
      '![one](https://example.test/1.png)\n![two](https://example.test/2.png)',
    );
  });
});

describe('assertNoUnfinishedUploadPlaceholderInRequest', () => {
  it('refuses a request whose any text field still holds a placeholder', () => {
    expect(() =>
      assertNoUnfinishedUploadPlaceholderInRequest({
        pjcode: 'p',
        body: uploadingPlaceholderFor('a.png'),
      }),
    ).toThrow('an image upload has not finished');
    expect(() =>
      assertNoUnfinishedUploadPlaceholderInRequest({
        pjcode: 'p',
        commentBody: 'Done',
      }),
    ).not.toThrow();
  });
});
