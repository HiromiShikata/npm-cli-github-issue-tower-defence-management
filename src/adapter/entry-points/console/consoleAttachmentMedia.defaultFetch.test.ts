import { fetchAttachmentKind } from './consoleAttachmentMedia';

const sourceUrl = 'https://github.com/user-attachments/assets/x';
const githubVideoLocation =
  'https://github-production-user-asset-example.s3.amazonaws.com/1/2-x.mp4?response-content-type=video%2Fmp4';

describe('fetchAttachmentKind default fetch', () => {
  afterEach(() => jest.restoreAllMocks());

  it('detects video attachments through the default fetch probe', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(null, {
        status: 302,
        headers: { Location: githubVideoLocation },
      }),
    );

    await expect(fetchAttachmentKind(sourceUrl, 'gh-token')).resolves.toEqual({
      ok: true,
      kind: 'video',
    });
    expect(fetch).toHaveBeenCalledWith(sourceUrl, {
      headers: { Authorization: 'token gh-token' },
      redirect: 'manual',
    });
  });

  it.each([
    'https://user:secret@github.com/user-attachments/assets/x',
    'https://github.com:443/user-attachments/assets/x',
  ])('sanitizes the request URL: %s', async (url) => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));

    await expect(fetchAttachmentKind(url, 'gh-token')).resolves.toEqual({
      ok: true,
      kind: 'other',
    });
    expect(fetch).toHaveBeenCalledWith(sourceUrl, expect.anything());
  });

  it('rejects a disallowed host without fetching', async () => {
    const fetch = jest.spyOn(globalThis, 'fetch');

    await expect(
      fetchAttachmentKind(
        'https://example.com/user-attachments/assets/x',
        'gh-token',
      ),
    ).resolves.toEqual({
      ok: false,
      statusCode: 400,
      error: 'url not in allowed domain',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'https://evil.githubusercontent.com/x.png',
    'https://a.b.githubusercontent.com/x.png',
    'https://githubusercontent.com/x.png',
    'http://github.com/user-attachments/assets/x',
    'https://github.com/other/path',
  ])('rejects a disallowed host without fetching: %s', async (url) => {
    const fetch = jest.spyOn(globalThis, 'fetch');

    await expect(fetchAttachmentKind(url, 'gh-token')).resolves.toEqual({
      ok: false,
      statusCode: 400,
      error: 'url not in allowed domain',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([
    'https://private-user-images.githubusercontent.com/1/2.png?jwt=abc#frag',
  ])('fetches an allowed host with a sanitized URL: %s', async (url) => {
    const fetch = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 200 }));

    await expect(fetchAttachmentKind(url, 'gh-token')).resolves.toEqual({
      ok: true,
      kind: 'other',
    });
    expect(fetch).toHaveBeenCalledWith(
      'https://private-user-images.githubusercontent.com/1/2.png?jwt=abc',
      {
        headers: { Authorization: 'token gh-token' },
        redirect: 'manual',
      },
    );
  });
});
