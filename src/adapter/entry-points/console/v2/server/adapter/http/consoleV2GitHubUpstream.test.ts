import {
  consoleV2RepositoryOwnerOf,
  fetchConsoleV2UpstreamFollowingRedirects,
  parseConsoleV2UpstreamUrl,
  readConsoleV2UpstreamBody,
  resolveConsoleV2RepositoryToken,
} from './consoleV2GitHubUpstream';
import {
  type FakeUpstreamCall,
  fakeUpstreamFetch,
} from './consoleV2UpstreamTestSupport';

describe('parseConsoleV2UpstreamUrl', () => {
  it('allows the GitHub attachment and content hosts over https only', () => {
    const cases: Array<{ input: string; allowed: boolean }> = [
      {
        input: 'https://github.com/user-attachments/assets/abc-123',
        allowed: true,
      },
      {
        input: 'https://github.com/owner/repo/assets/12/abc_def',
        allowed: true,
      },
      {
        input: 'https://user-images.githubusercontent.com/1/a.png',
        allowed: true,
      },
      { input: 'https://avatars3.githubusercontent.com/u/1', allowed: true },
      {
        input: 'https://user.images.githubusercontent.com/1/a.png',
        allowed: true,
      },
      { input: 'https://github.com/owner/repo/blob/main/a.md', allowed: false },
      { input: 'https://example.com/user-attachments/x', allowed: false },
      { input: 'https://evil.githubusercontent.com.example/x', allowed: false },
      {
        input: 'http://user-images.githubusercontent.com/1/a.png',
        allowed: false,
      },
      {
        input: 'https://user-images.githubusercontent.com:8443/1/a.png',
        allowed: false,
      },
      {
        input: 'https://user@user-images.githubusercontent.com/1/a.png',
        allowed: false,
      },
      { input: 'not a url', allowed: false },
    ];
    for (const { input, allowed } of cases) {
      expect(parseConsoleV2UpstreamUrl(input) !== null).toBe(allowed);
    }
  });
});

describe('item and token lookup', () => {
  it('reads the owner from an item URL and refuses a missing token', () => {
    const cases: Array<{
      itemUrl: string;
      owner: string | null;
      token: string | null;
    }> = [
      {
        itemUrl: 'https://github.com/owner/repo/issues/1',
        owner: 'owner',
        token: 'secret',
      },
      {
        itemUrl: 'https://github.com/owner/repo/pull/2',
        owner: 'owner',
        token: 'secret',
      },
      {
        itemUrl: 'https://example.com/owner/repo/issues/1',
        owner: null,
        token: null,
      },
    ];
    for (const { itemUrl, owner, token } of cases) {
      expect(consoleV2RepositoryOwnerOf(itemUrl)).toBe(owner);
      const resolved = resolveConsoleV2RepositoryToken(itemUrl, () => 'secret');
      expect(resolved.ok ? resolved.token : null).toBe(token);
    }
    const unset = resolveConsoleV2RepositoryToken(
      'https://github.com/owner/repo/issues/1',
      () => null,
    );
    expect(unset).toEqual({
      ok: false,
      statusCode: 502,
      error: 'github token is not configured',
    });
  });
});

describe('fetchConsoleV2UpstreamFollowingRedirects', () => {
  it('follows a redirect to an allowed host without sending the token there', async () => {
    const calls: FakeUpstreamCall[] = [];
    const start = new URL('https://github.com/user-attachments/assets/a1');
    const result = await fetchConsoleV2UpstreamFollowingRedirects(
      start,
      'secret',
      {},
      fakeUpstreamFetch(
        {
          'https://github.com/user-attachments/assets/a1': {
            status: 302,
            headers: {
              location:
                'https://private-user-images.githubusercontent.com/1/a.png?jwt=x',
            },
          },
          'https://private-user-images.githubusercontent.com/1/a.png?jwt=x': {
            status: 200,
            headers: { 'content-type': 'image/png' },
          },
        },
        calls,
      ),
    );
    expect(result.ok).toBe(true);
    expect(calls.map((call) => call.headers.Authorization)).toEqual([
      'token secret',
      undefined,
    ]);
  });

  it('refuses a redirect to a host outside the allowlist without requesting it', async () => {
    const calls: FakeUpstreamCall[] = [];
    const result = await fetchConsoleV2UpstreamFollowingRedirects(
      new URL('https://github.com/user-attachments/assets/a1'),
      'secret',
      {},
      fakeUpstreamFetch(
        {
          'https://github.com/user-attachments/assets/a1': {
            status: 302,
            headers: { location: 'https://example.com/a.png' },
          },
        },
        calls,
      ),
    );
    expect(result).toEqual({
      ok: false,
      statusCode: 502,
      error: 'redirect to a refused host',
    });
    expect(calls).toHaveLength(1);
  });
});

describe('readConsoleV2UpstreamBody', () => {
  it('returns the body within the limit and null beyond it', async () => {
    const cases: Array<{
      bytes: number[];
      limit: number;
      expected: number[] | null;
    }> = [
      { bytes: [1, 2, 3], limit: 3, expected: [1, 2, 3] },
      { bytes: [1, 2, 3, 4], limit: 3, expected: null },
      { bytes: [], limit: 3, expected: [] },
    ];
    for (const { bytes, limit, expected } of cases) {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(bytes));
          controller.close();
        },
      });
      const result = await readConsoleV2UpstreamBody(stream, limit);
      expect(result === null ? null : Array.from(result)).toEqual(expected);
    }
  });
});
