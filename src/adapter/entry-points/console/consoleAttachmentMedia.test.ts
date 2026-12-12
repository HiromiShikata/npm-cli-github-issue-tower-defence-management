import {
  attachmentKindFromContentType,
  fetchAttachmentKind,
  type AttachmentProbe,
} from './consoleAttachmentMedia';

const assetUrl = 'https://github.com/user-attachments/assets/asset-1';
const kindFromContentType = attachmentKindFromContentType as unknown as (
  contentType: string | null,
) => string;
const fetchKind = fetchAttachmentKind as unknown as (
  url: string,
  token: string,
  probe: AttachmentProbe,
) => Promise<unknown>;

describe('attachmentKindFromContentType', () => {
  it.each([
    ['video/mp4; codecs=avc1', 'video'],
    [' VIDEO/WEBM ; charset=binary ', 'video'],
    ['image/png; charset=binary', 'image'],
    ['application/octet-stream', 'other'],
    [null, 'other'],
  ] as const)('maps %s to %s', (contentType, expected) => {
    expect(kindFromContentType(contentType)).toBe(expected);
  });
});

describe('fetchAttachmentKind', () => {
  const probe = (
    answer: Partial<Awaited<ReturnType<AttachmentProbe>>>,
  ): AttachmentProbe =>
    jest.fn(async (_url, headers) => {
      expect(headers).toEqual({ Authorization: 'token gh-token' });
      return { status: 302, location: null, contentType: null, ...answer };
    });

  it.each([
    [
      {
        status: 302,
        location: 'https://s3.example/video?response-content-type=video%2Fmp4',
      },
      'video',
    ],
    [
      {
        status: 302,
        location: 'https://s3.example/image?response-content-type=image%2Fpng',
      },
      'image',
    ],
    [{ status: 302, location: 'https://s3.example/path/movie.mov' }, 'video'],
    [{ status: 200, location: null, contentType: 'video/webm' }, 'video'],
  ] as const)(
    'detects an attachment kind from the upstream response',
    async (answer, kind) => {
      await expect(
        fetchKind(assetUrl, 'gh-token', probe(answer)),
      ).resolves.toEqual({ ok: true, kind });
    },
  );

  it('rejects a disallowed host', async () => {
    await expect(
      fetchKind('https://example.com/a', 'gh-token', probe({})),
    ).resolves.toEqual({
      ok: false,
      statusCode: 400,
      error: 'url not in allowed domain',
    });
  });

  it('maps an upstream failure to 502', async () => {
    await expect(
      fetchKind(assetUrl, 'gh-token', probe({ status: 404 })),
    ).resolves.toEqual({
      ok: false,
      statusCode: 502,
      error: 'upstream 404',
    });
  });
});
