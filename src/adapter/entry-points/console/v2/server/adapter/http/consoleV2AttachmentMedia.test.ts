import { consoleV2AttachmentMediaResponse } from './consoleV2AttachmentMedia';
import {
  type FakeUpstreamCall,
  fakeUpstreamFetch,
} from './consoleV2UpstreamTestSupport';

const itemUrl = 'https://github.com/owner/repo/issues/1';
const videoUrl = 'https://github.com/user-attachments/assets/v1';
const bytes = new Uint8Array([0, 1, 2]);

const run = async (input: {
  url: string;
  range?: string;
  hops: Parameters<typeof fakeUpstreamFetch>[0];
}) => {
  const calls: FakeUpstreamCall[] = [];
  const response = await consoleV2AttachmentMediaResponse({
    url: input.url,
    itemUrl,
    range: input.range,
    resolveToken: () => 'secret',
    fetchUpstream: fakeUpstreamFetch(input.hops, calls),
  });
  return { response, calls };
};

describe('consoleV2AttachmentMediaResponse', () => {
  it('streams a video from an allowed host and passes the Range header through', async () => {
    const { response, calls } = await run({
      url: videoUrl,
      range: 'bytes=0-1',
      hops: {
        [videoUrl]: {
          status: 206,
          headers: {
            'content-type': 'video/mp4',
            'content-range': 'bytes 0-1/3',
            'content-length': '2',
          },
          body: bytes,
        },
      },
    });
    expect(response.kind).toBe('stream');
    if (response.kind !== 'stream') return;
    expect(response.statusCode).toBe(206);
    expect(response.headers['Content-Type']).toBe('video/mp4');
    expect(response.headers['Content-Range']).toBe('bytes 0-1/3');
    expect(response.headers['Accept-Ranges']).toBe('bytes');
    expect(calls[0].headers).toEqual({
      Range: 'bytes=0-1',
      Authorization: 'token secret',
    });
  });

  it('refuses an attachment that is not a video, and a host outside the allowlist', async () => {
    const cases: Array<{
      url: string;
      hops: Parameters<typeof fakeUpstreamFetch>[0];
      statusCode: number;
      error: string;
    }> = [
      {
        url: videoUrl,
        hops: {
          [videoUrl]: {
            status: 200,
            headers: { 'content-type': 'application/zip' },
            body: bytes,
          },
        },
        statusCode: 415,
        error: 'unsupported media content type',
      },
      {
        url: 'https://example.com/v.mp4',
        hops: {},
        statusCode: 400,
        error: 'url not in allowed domain',
      },
    ];
    for (const { url, hops, statusCode, error } of cases) {
      const { response } = await run({ url, hops });
      expect(response).toEqual({ kind: 'json', statusCode, body: { error } });
    }
  });
});
