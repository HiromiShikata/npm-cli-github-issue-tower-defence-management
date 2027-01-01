import type { ConsoleV2HttpResponse } from './consoleV2HttpRequest';
import type { ConsoleV2RepositoryTokenResolver } from './consoleV2GitHubUpstream';
import { consoleV2ImageProxyResponse } from './consoleV2ImageProxy';
import {
  type FakeUpstreamCall,
  fakeUpstreamFetch,
} from './consoleV2UpstreamTestSupport';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const resolveToken = (): string => 'secret';
const png = new Uint8Array([137, 80, 78, 71]);
const imageUrl = 'https://github.com/user-attachments/assets/a1';

const run = async (input: {
  url: string;
  hops: Parameters<typeof fakeUpstreamFetch>[0];
  maxBytes?: number;
  resolve?: ConsoleV2RepositoryTokenResolver;
}): Promise<{ response: ConsoleV2HttpResponse; calls: FakeUpstreamCall[] }> => {
  const calls: FakeUpstreamCall[] = [];
  const response = await consoleV2ImageProxyResponse({
    url: input.url,
    itemUrl,
    resolveToken: input.resolve ?? resolveToken,
    fetchUpstream: fakeUpstreamFetch(input.hops, calls),
    maxBytes: input.maxBytes,
  });
  return { response, calls };
};

describe('consoleV2ImageProxyResponse', () => {
  it('serves an image from an allowed host with the token and the V1 cache headers', async () => {
    const { response, calls } = await run({
      url: imageUrl,
      hops: {
        [imageUrl]: {
          status: 200,
          headers: { 'content-type': 'image/png' },
          body: png,
        },
      },
    });
    expect(response.kind).toBe('bytes');
    if (response.kind !== 'bytes') return;
    expect(response.statusCode).toBe(200);
    expect(response.headers['Content-Type']).toBe('image/png');
    expect(response.headers['Cache-Control']).toBe(
      'private, max-age=31536000, immutable',
    );
    expect(Array.from(response.body)).toEqual(Array.from(png));
    expect(calls[0].headers.Authorization).toBe('token secret');
  });

  it('refuses a host outside the allowlist before any request is made', async () => {
    const { response, calls } = await run({
      url: 'https://example.com/a.png',
      hops: {},
    });
    expect(response).toEqual({
      kind: 'json',
      statusCode: 400,
      body: { error: 'url not in allowed domain' },
    });
    expect(calls).toHaveLength(0);
  });

  it('refuses a redirect to a host outside the allowlist', async () => {
    const { response, calls } = await run({
      url: imageUrl,
      hops: {
        [imageUrl]: {
          status: 302,
          headers: { location: 'https://example.com/a.png' },
        },
      },
    });
    expect(response).toEqual({
      kind: 'json',
      statusCode: 502,
      body: { error: 'redirect to a refused host' },
    });
    expect(calls).toHaveLength(1);
  });

  it('refuses a response larger than the limit, declared or not', async () => {
    const cases: Array<{ headers: Record<string, string>; body: Uint8Array }> =
      [
        {
          headers: { 'content-type': 'image/png', 'content-length': '99' },
          body: png,
        },
        { headers: { 'content-type': 'image/png' }, body: png },
      ];
    for (const { headers, body } of cases) {
      const { response } = await run({
        url: imageUrl,
        maxBytes: 3,
        hops: { [imageUrl]: { status: 200, headers, body } },
      });
      expect(response).toEqual({
        kind: 'json',
        statusCode: 413,
        body: { error: 'image is too large' },
      });
    }
  });

  it('refuses a non-raster content type and an upstream error status', async () => {
    const cases: Array<{
      status: number;
      contentType: string;
      expected: ConsoleV2HttpResponse;
    }> = [
      {
        status: 200,
        contentType: 'image/svg+xml',
        expected: {
          kind: 'json',
          statusCode: 415,
          body: { error: 'unsupported image content type' },
        },
      },
      {
        status: 404,
        contentType: 'image/png',
        expected: {
          kind: 'json',
          statusCode: 502,
          body: { error: 'upstream 404' },
        },
      },
    ];
    for (const { status, contentType, expected } of cases) {
      const { response } = await run({
        url: imageUrl,
        hops: {
          [imageUrl]: {
            status,
            headers: { 'content-type': contentType },
            body: png,
          },
        },
      });
      expect(response).toEqual(expected);
    }
  });

  it('answers without a token when the repository has none configured', async () => {
    const { response, calls } = await run({
      url: imageUrl,
      hops: {},
      resolve: () => null,
    });
    expect(response).toEqual({
      kind: 'json',
      statusCode: 502,
      body: { error: 'github token is not configured' },
    });
    expect(calls).toHaveLength(0);
  });
});
