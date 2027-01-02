import {
  GITHUB_USER_ASSET_UPLOAD_ENDPOINT,
  GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
  GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES,
  GithubUserAssetHttpRequest,
  GithubUserAssetHttpResponse,
  GithubUserAssetUploader,
  resolveGithubUserAssetContentType,
} from './GithubUserAssetUploader';

const token = 'ghs_testtoken_value_0123456789';
const issueUrl = 'https://github.com/owner/repo/issues/7';
// Asymmetric matchers are typed any; holding them as unknown keeps that any out of typed assignments.
const anyString: unknown = expect.any(String);
const redactedString: unknown = expect.stringContaining('[redacted]');
const bytes = new Uint8Array([1, 2, 3]);

const response = (
  status: number,
  bodyText: string,
  headers: Record<string, string> = {},
): GithubUserAssetHttpResponse => ({ status, bodyText, headers });

const requestRecorder = (
  responses: GithubUserAssetHttpResponse[],
): {
  requests: GithubUserAssetHttpRequest[];
  send: (
    request: GithubUserAssetHttpRequest,
  ) => Promise<GithubUserAssetHttpResponse>;
} => {
  const requests: GithubUserAssetHttpRequest[] = [];
  return {
    requests,
    send: async (request) => {
      requests.push(request);
      return responses.shift() ?? response(500, 'unexpected response');
    },
  };
};

describe('resolveGithubUserAssetContentType', () => {
  it.each([
    [
      'image.png',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/png', kind: 'image' },
    ],
    [
      'image.jpg',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/jpeg', kind: 'image' },
    ],
    [
      'image.jpeg',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/jpeg', kind: 'image' },
    ],
    [
      'image.gif',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/gif', kind: 'image' },
    ],
    [
      'image.webp',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/webp', kind: 'image' },
    ],
    [
      'image.svg',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/svg+xml', kind: 'image' },
    ],
    [
      'image.PNG',
      GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES,
      { contentType: 'image/png', kind: 'image' },
    ],
    [
      'video.mp4',
      GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES,
      { contentType: 'video/mp4', kind: 'video' },
    ],
    [
      'video.mov',
      GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES,
      { contentType: 'video/quicktime', kind: 'video' },
    ],
    [
      'video.webm',
      GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES,
      { contentType: 'video/webm', kind: 'video' },
    ],
  ])('accepts %s at its inclusive boundary', (fileName, size, expected) => {
    expect(resolveGithubUserAssetContentType(fileName, size)).toEqual(expected);
  });

  it.each([
    ['image.png', GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES + 1],
    ['image.jpg', GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES + 1],
    ['image.jpeg', GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES + 1],
    ['image.gif', GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES + 1],
    ['image.webp', GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES + 1],
    ['image.svg', GITHUB_USER_ASSET_IMAGE_LIMIT_BYTES + 1],
    ['video.mp4', GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES + 1],
    ['video.mov', GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES + 1],
    ['video.webm', GITHUB_USER_ASSET_VIDEO_LIMIT_BYTES + 1],
  ])('refuses %s above its limit', (fileName, size) => {
    expect(resolveGithubUserAssetContentType(fileName, size)).toBeNull();
  });

  it.each(['file.pdf', 'file.zip', 'file.exe'])(
    'refuses unsupported %s',
    (fileName) => {
      expect(resolveGithubUserAssetContentType(fileName, 1)).toBeNull();
    },
  );
});

describe('GithubUserAssetUploader', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it('uses the stored repository id before the direct repository GET', async () => {
    const recorder = requestRecorder([
      response(201, JSON.stringify({ url: 'https://assets/stored' })),
    ]);
    const storeCalls: string[] = [];
    const clientLookupCalls: string[] = [];
    const options = {
      send: recorder.send,
      nowEpochMs: () => 1_000,
      repositoryIdStore: {
        load: async (repositoryKey: string) => {
          storeCalls.push(repositoryKey);
          return 42;
        },
        save: async () => undefined,
      },
      lookupRepositoryIdWithClient: async (repositoryKey: string) => {
        clientLookupCalls.push(repositoryKey);
        return 77;
      },
    };
    const uploader = new GithubUserAssetUploader(options);

    const result = await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });

    expect(result).toEqual({
      status: 'uploaded',
      assetUrl: 'https://assets/stored',
    });
    expect(storeCalls).toEqual(['owner/repo']);
    expect(clientLookupCalls).toEqual([]);
    expect(recorder.requests).toHaveLength(1);
    expect(
      new URL(recorder.requests[0].url).searchParams.get('repository_id'),
    ).toBe('42');
  });

  it('uses the client repository id and saves it before the direct repository GET', async () => {
    const recorder = requestRecorder([
      response(201, JSON.stringify({ url: 'https://assets/client' })),
    ]);
    const storeLoads: string[] = [];
    const storeSaves: Array<[string, number]> = [];
    const clientLookupCalls: string[] = [];
    const options = {
      send: recorder.send,
      nowEpochMs: () => 1_000,
      repositoryIdStore: {
        load: async (repositoryKey: string) => {
          storeLoads.push(repositoryKey);
          return null;
        },
        save: async (repositoryKey: string, repositoryId: number) => {
          storeSaves.push([repositoryKey, repositoryId]);
        },
      },
      lookupRepositoryIdWithClient: async (repositoryKey: string) => {
        clientLookupCalls.push(repositoryKey);
        return 77;
      },
    };
    const uploader = new GithubUserAssetUploader(options);

    const result = await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });

    expect(result).toEqual({
      status: 'uploaded',
      assetUrl: 'https://assets/client',
    });
    expect(storeLoads).toEqual(['owner/repo']);
    expect(clientLookupCalls).toEqual(['owner/repo']);
    expect(storeSaves).toEqual([['owner/repo', 77]]);
    expect(recorder.requests).toHaveLength(1);
    expect(
      new URL(recorder.requests[0].url).searchParams.get('repository_id'),
    ).toBe('77');
  });

  it.each([
    ['returns null', async () => null],
    [
      'throws',
      async () => {
        throw new Error('client lookup failed');
      },
    ],
  ])(
    'falls back to the direct repository GET when the client lookup %s',
    async (_caseName, lookupRepositoryIdWithClient) => {
      const recorder = requestRecorder([
        response(200, JSON.stringify({ id: 99 })),
        response(201, JSON.stringify({ url: 'https://assets/direct' })),
      ]);
      const storeSaves: Array<[string, number]> = [];
      const options = {
        send: recorder.send,
        nowEpochMs: () => 1_000,
        repositoryIdStore: {
          load: async () => null,
          save: async (repositoryKey: string, repositoryId: number) => {
            storeSaves.push([repositoryKey, repositoryId]);
          },
        },
        lookupRepositoryIdWithClient,
      };
      const uploader = new GithubUserAssetUploader(options);

      const result = await uploader.upload({
        issueOrPullRequestUrl: issueUrl,
        token,
        fileName: 'a.png',
        contentType: 'image/png',
        content: bytes,
      });

      expect(result).toEqual({
        status: 'uploaded',
        assetUrl: 'https://assets/direct',
      });
      expect(storeSaves).toEqual([['owner/repo', 99]]);
      expect(
        recorder.requests.filter((request) => request.method === 'GET'),
      ).toHaveLength(1);
      expect(
        new URL(recorder.requests[1].url).searchParams.get('repository_id'),
      ).toBe('99');
    },
  );

  it('does not remember a failed repository lookup and retries it on the next upload', async () => {
    const recorder = requestRecorder([
      response(403, 'forbidden'),
      response(403, 'forbidden'),
    ]);
    let clientLookupCount = 0;
    const options = {
      send: recorder.send,
      nowEpochMs: () => 1_000,
      repositoryIdStore: {
        load: async () => null,
        save: async () => undefined,
      },
      lookupRepositoryIdWithClient: async () => {
        clientLookupCount += 1;
        return null;
      },
    };
    const uploader = new GithubUserAssetUploader(options);
    const request = {
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    };

    const first = await uploader.upload(request);
    const second = await uploader.upload(request);

    expect(first).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: null,
    });
    expect(second).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: null,
    });
    expect(clientLookupCount).toBe(2);
    expect(
      recorder.requests.filter((request) => request.method === 'GET'),
    ).toHaveLength(2);
  });

  it('uses the in-process repository id memory on the second upload', async () => {
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 99 })),
      response(201, JSON.stringify({ url: 'https://assets/first' })),
      response(201, JSON.stringify({ url: 'https://assets/second' })),
    ]);
    let storeLoadCount = 0;
    let clientLookupCount = 0;
    const options = {
      send: recorder.send,
      nowEpochMs: () => 1_000,
      repositoryIdStore: {
        load: async () => {
          storeLoadCount += 1;
          return null;
        },
        save: async () => undefined,
      },
      lookupRepositoryIdWithClient: async () => {
        clientLookupCount += 1;
        return null;
      },
    };
    const uploader = new GithubUserAssetUploader(options);
    const request = {
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    };

    await expect(uploader.upload(request)).resolves.toEqual({
      status: 'uploaded',
      assetUrl: 'https://assets/first',
    });
    await expect(uploader.upload(request)).resolves.toEqual({
      status: 'uploaded',
      assetUrl: 'https://assets/second',
    });

    expect(storeLoadCount).toBe(1);
    expect(clientLookupCount).toBe(1);
    expect(
      recorder.requests.filter((request) => request.method === 'GET'),
    ).toHaveLength(1);
  });

  it('does not expose the token in a repository lookup failure reason or arguments', async () => {
    const recorder = requestRecorder([response(403, `forbidden ${token}`)]);
    const storeArguments: string[] = [];
    const clientArguments: string[] = [];
    const options = {
      send: recorder.send,
      nowEpochMs: () => 1_000,
      repositoryIdStore: {
        load: async (repositoryKey: string) => {
          storeArguments.push(repositoryKey);
          return null;
        },
        save: async () => undefined,
      },
      lookupRepositoryIdWithClient: async (repositoryKey: string) => {
        clientArguments.push(repositoryKey);
        return null;
      },
    };
    const uploader = new GithubUserAssetUploader(options);

    const result = await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });

    expect(result.status).toBe('unavailable');
    if (result.status === 'unavailable')
      expect(result.reason).not.toContain(token);
    expect(storeArguments).toEqual(['owner/repo']);
    expect(clientArguments).toEqual(['owner/repo']);
    expect(JSON.stringify(storeArguments)).not.toContain(token);
    expect(JSON.stringify(clientArguments)).not.toContain(token);
    expect(JSON.stringify(result)).not.toContain(token);
  });

  it('uploads bytes with the official request shape', async () => {
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 12345 })),
      response(
        201,
        JSON.stringify({ url: 'https://github.com/user-attachments/assets/a' }),
      ),
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => 1_700_000_000_000,
    });

    const result = await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'photo.png',
      contentType: 'image/png',
      content: bytes,
    });

    expect(result).toEqual({
      status: 'uploaded',
      assetUrl: 'https://github.com/user-attachments/assets/a',
    });
    expect(recorder.requests).toHaveLength(2);
    expect(recorder.requests[1].method).toBe('POST');
    const postUrl = new URL(recorder.requests[1].url);
    expect(postUrl.origin + postUrl.pathname).toBe(
      GITHUB_USER_ASSET_UPLOAD_ENDPOINT,
    );
    expect(postUrl.searchParams.get('name')).toBe('photo.png');
    expect(postUrl.searchParams.get('content_type')).toBe('image/png');
    expect(postUrl.searchParams.get('repository_id')).toBe('12345');
    expect(recorder.requests[1].headers).toEqual({
      authorization: `token ${token}`,
      accept: 'application/vnd.github+json',
      'content-type': 'application/octet-stream',
    });
    expect(recorder.requests[1].body).toEqual(bytes);
  });

  it('caches repository id across uploads', async () => {
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      response(201, JSON.stringify({ url: 'https://assets/one' })),
      response(201, JSON.stringify({ url: 'https://assets/two' })),
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => 1000,
    });

    await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'b.png',
      contentType: 'image/png',
      content: bytes,
    });

    expect(
      recorder.requests.filter((request) => request.method === 'GET'),
    ).toHaveLength(1);
    expect(
      new URL(recorder.requests[1].url).searchParams.get('repository_id'),
    ).toBe('55');
    expect(
      new URL(recorder.requests[2].url).searchParams.get('repository_id'),
    ).toBe('55');
  });

  it('holds after retry-after seconds and resumes at the boundary', async () => {
    let now = 10_000;
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      response(429, 'busy', { 'retry-after': '7' }),
      response(201, JSON.stringify({ url: 'https://assets/again' })),
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => now,
    });
    const request = {
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    };

    const first = await uploader.upload(request);
    expect(first).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: 17_000,
    });
    now = 16_999;
    expect(await uploader.upload(request)).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: 17_000,
    });
    now = 17_000;
    expect((await uploader.upload(request)).status).toBe('uploaded');
    expect(
      recorder.requests.filter((entry) => entry.method === 'POST'),
    ).toHaveLength(2);
  });

  it.each([
    [
      'retry-after HTTP date',
      { 'retry-after': new Date(25_000).toUTCString() },
      25_000,
    ],
    ['x-ratelimit-reset epoch seconds', { 'x-ratelimit-reset': '30' }, 30_000],
  ])('uses the hold time from %s', async (_name, headers, expected) => {
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      response(429, 'busy', headers),
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => 20_000,
    });
    const result = await uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    expect(result).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: expected,
    });
  });

  it('uses a one hour hold when 429 has no time header', async () => {
    let now = 20_000;
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      response(429, 'busy'),
      response(201, JSON.stringify({ url: 'https://assets/again' })),
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => now,
    });
    const request = {
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    };
    expect(await uploader.upload(request)).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: 3_620_000,
    });
    now = 3_619_999;
    await uploader.upload(request);
    expect(
      recorder.requests.filter((entry) => entry.method === 'POST'),
    ).toHaveLength(1);
    now = 3_620_000;
    await uploader.upload(request);
    expect(
      recorder.requests.filter((entry) => entry.method === 'POST'),
    ).toHaveLength(2);
  });

  it.each([
    [404, 'not found'],
    [422, 'invalid'],
    [500, 'server error'],
  ])('falls back without a hold for HTTP %s', async (status, body) => {
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      response(status, body),
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => 1_000,
    });
    expect(
      await uploader.upload({
        issueOrPullRequestUrl: issueUrl,
        token,
        fileName: 'a.png',
        contentType: 'image/png',
        content: bytes,
      }),
    ).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: null,
    });
    expect(
      recorder.requests.filter((entry) => entry.method === 'POST'),
    ).toHaveLength(1);
  });

  it.each([
    ['non-JSON body', response(200, 'not json')],
    ['missing url', response(201, JSON.stringify({}))],
    ['empty url', response(201, JSON.stringify({ url: '' }))],
  ])('falls back without a hold for %s', async (_name, uploadResponse) => {
    const recorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      uploadResponse,
    ]);
    const uploader = new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => 1_000,
    });
    expect(
      (
        await uploader.upload({
          issueOrPullRequestUrl: issueUrl,
          token,
          fileName: 'a.png',
          contentType: 'image/png',
          content: bytes,
        })
      ).retryNotBeforeEpochMs,
    ).toBeNull();
    expect(
      recorder.requests.filter((entry) => entry.method === 'POST'),
    ).toHaveLength(1);
  });

  it('redacts the token from thrown, response, and repository lookup failures', async () => {
    const thrown = new GithubUserAssetUploader({
      send: async (request) => {
        if (request.method === 'GET')
          return response(200, JSON.stringify({ id: 55 }));
        throw new Error(`request failed with ${token}`);
      },
      nowEpochMs: () => 1_000,
    });
    const thrownResult = await thrown.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    expect(thrownResult).toEqual({
      status: 'unavailable',
      reason: redactedString,
      retryNotBeforeEpochMs: null,
    });
    expect(JSON.stringify(thrownResult)).not.toContain(token);

    const bodyRecorder = requestRecorder([
      response(200, JSON.stringify({ id: 55 })),
      response(500, `failure ${token}`),
    ]);
    const bodyResult = await new GithubUserAssetUploader({
      send: bodyRecorder.send,
      nowEpochMs: () => 1_000,
    }).upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    expect(JSON.stringify(bodyResult)).not.toContain(token);
    expect(JSON.stringify(bodyResult)).toContain('[redacted]');

    const lookupResult = await new GithubUserAssetUploader({
      send: async () => response(500, `lookup ${token}`),
      nowEpochMs: () => 1_000,
    }).upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    expect(JSON.stringify(lookupResult)).not.toContain(token);
    expect(JSON.stringify(lookupResult)).toContain('[redacted]');
  });

  it('refuses an unsupported URL without sending', async () => {
    const recorder = requestRecorder([]);
    const result = await new GithubUserAssetUploader({
      send: recorder.send,
      nowEpochMs: () => 1_000,
    }).upload({
      issueOrPullRequestUrl: 'https://github.com/owner/repo',
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    expect(result).toEqual({
      status: 'unavailable',
      reason: anyString,
      retryNotBeforeEpochMs: null,
    });
    expect(recorder.requests).toHaveLength(0);
  });

  it.each([
    ['image', 'image/png', 'a.png', 60_000, 59_999],
    ['video', 'video/mp4', 'a.mp4', 300_000, 299_999],
  ])(
    'times out a %s upload at its configured limit',
    async (_kind, contentType, fileName, timeoutMs, pendingMs) => {
      jest.useFakeTimers();
      const send = async (
        request: GithubUserAssetHttpRequest,
      ): Promise<GithubUserAssetHttpResponse> => {
        if (request.method === 'GET')
          return response(200, JSON.stringify({ id: 55 }));
        return new Promise(() => {});
      };
      const uploader = new GithubUserAssetUploader({
        send,
        nowEpochMs: () => 1_000,
      });

      let settled = false;
      const resultPromise = uploader.upload({
        issueOrPullRequestUrl: issueUrl,
        token,
        fileName,
        contentType,
        content: bytes,
      });
      void resultPromise.then(() => {
        settled = true;
      });
      await jest.advanceTimersByTimeAsync(pendingMs);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(timeoutMs - pendingMs);
      const result = await resultPromise;

      expect(result.status).toBe('unavailable');
      if (result.status !== 'unavailable') return;
      expect(result.retryNotBeforeEpochMs).toBeNull();
      expect(result.reason.length).toBeGreaterThan(0);
      expect(result.reason).not.toContain(token);
    },
  );

  it('times out repository lookup after the configured limit', async () => {
    jest.useFakeTimers();
    const uploader = new GithubUserAssetUploader({
      send: async () => new Promise<GithubUserAssetHttpResponse>(() => {}),
      nowEpochMs: () => 1_000,
    });

    let settled = false;
    const resultPromise = uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    void resultPromise.then(() => {
      settled = true;
    });
    await jest.advanceTimersByTimeAsync(9_999);
    expect(settled).toBe(false);
    await jest.advanceTimersByTimeAsync(1);

    const result = await resultPromise;
    if (result.status !== 'unavailable') return;
    expect(result.status).toBe('unavailable');
    expect(result.retryNotBeforeEpochMs).toBeNull();
    expect(result.reason.length).toBeGreaterThan(0);
  });

  it('uploads an image that completes before its configured limit', async () => {
    jest.useFakeTimers();
    const send = async (
      request: GithubUserAssetHttpRequest,
    ): Promise<GithubUserAssetHttpResponse> => {
      if (request.method === 'GET')
        return response(200, JSON.stringify({ id: 55 }));
      return new Promise((resolve) => {
        setTimeout(
          () =>
            resolve(
              response(201, JSON.stringify({ url: 'https://assets/fast' })),
            ),
          59_000,
        );
      });
    };
    const options = {
      send,
      nowEpochMs: () => 1_000,
      timeouts: {
        repositoryLookupMs: 10_000,
        imageUploadMs: 60_000,
        videoUploadMs: 300_000,
      },
    };
    const uploader = new GithubUserAssetUploader(options);

    const resultPromise = uploader.upload({
      issueOrPullRequestUrl: issueUrl,
      token,
      fileName: 'a.png',
      contentType: 'image/png',
      content: bytes,
    });
    await jest.advanceTimersByTimeAsync(59_000);

    await expect(resultPromise).resolves.toEqual({
      status: 'uploaded',
      assetUrl: 'https://assets/fast',
    });
  });
});
