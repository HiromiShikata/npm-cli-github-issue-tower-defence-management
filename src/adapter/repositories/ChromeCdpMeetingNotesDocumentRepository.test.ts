import {
  ChromeCdpMeetingNotesDocumentRepository,
  type ChromeCdpBrowserLike,
} from './ChromeCdpMeetingNotesDocumentRepository';

const documentUrl = 'https://docs.google.com/document/d/meeting-123/edit';
const exportUrl =
  'https://docs.google.com/document/d/meeting-123/export?format=txt';
const reader = {
  kind: 'browserSession' as const,
  cdpEndpointUrl: 'http://127.0.0.1:9333',
};

const browserWithResponse = (response: {
  status: number;
  url: string;
  headers: Record<string, string>;
  text: string;
}): ChromeCdpBrowserLike => ({
  contexts: () => [
    {
      request: {
        get: jest.fn(async (url: string) => {
          expect(url).toBe(exportUrl);
          return {
            status: () => response.status,
            url: () => response.url,
            headers: () => response.headers,
            text: async () => response.text,
          };
        }),
      },
    },
  ],
});

describe('ChromeCdpMeetingNotesDocumentRepository', () => {
  it('exposes only the uniform input-object call shape', () => {
    const repository = new ChromeCdpMeetingNotesDocumentRepository(
      jest.fn(async () => ({ contexts: () => [] })),
    );

    expect(repository.readDocumentText.length).toBe(1);
  });

  it('reads a document through the configured browser session endpoint', async () => {
    const connectOverCdp = jest.fn(async (endpointUrl: string) => {
      expect(endpointUrl).toBe(reader.cdpEndpointUrl);
      return browserWithResponse({
        status: 200,
        url: exportUrl,
        headers: { 'content-type': 'text/plain' },
        text: 'meeting text',
      });
    });
    const repository = new ChromeCdpMeetingNotesDocumentRepository(
      connectOverCdp,
    );

    await expect(
      repository.readDocumentText({ documentUrl, reader }),
    ).resolves.toBe('meeting text');
    expect(connectOverCdp).toHaveBeenCalledWith(reader.cdpEndpointUrl);
  });

  it('resolves the endpoint from the browser profile on every read', async () => {
    const profileReader = {
      kind: 'browserSession' as const,
      browserProfileName: 'example-profile',
      browserPortCommand: ['port-tool', '--profile-name'],
    };
    const resolveProfile = jest
      .fn<
        Promise<string>,
        [{ browserProfileName: string; browserPortCommand: string[] }]
      >()
      .mockResolvedValueOnce('http://127.0.0.1:9347')
      .mockResolvedValueOnce('http://127.0.0.1:9512');
    const connectOverCdp = jest.fn(async (endpointUrl: string) => {
      expect(['http://127.0.0.1:9347', 'http://127.0.0.1:9512']).toContain(
        endpointUrl,
      );
      return browserWithResponse({
        status: 200,
        url: exportUrl,
        headers: { 'content-type': 'text/plain' },
        text: 'meeting text',
      });
    });
    const repository = new ChromeCdpMeetingNotesDocumentRepository(
      connectOverCdp,
      (reader) => resolveProfile(reader),
    );

    await repository.readDocumentText({ documentUrl, reader: profileReader });
    await repository.readDocumentText({ documentUrl, reader: profileReader });

    expect(resolveProfile).toHaveBeenNthCalledWith(1, profileReader);
    expect(resolveProfile).toHaveBeenNthCalledWith(2, profileReader);
    expect(connectOverCdp).toHaveBeenNthCalledWith(2, 'http://127.0.0.1:9512');
  });

  const noContextBrowser: ChromeCdpBrowserLike = { contexts: () => [] };

  it.each([
    {
      name: 'no browser context',
      browser: noContextBrowser,
      reason: 'no browser context',
    },
    {
      name: 'non-success status',
      browser: browserWithResponse({
        status: 503,
        url: exportUrl,
        headers: { 'content-type': 'text/plain' },
        text: 'unavailable',
      }),
      reason: 'status 503',
    },
    {
      name: 'sign-in redirect',
      browser: browserWithResponse({
        status: 200,
        url: 'https://accounts.google.com/signin/v2/identifier',
        headers: { 'content-type': 'text/html' },
        text: '<html>sign in</html>',
      }),
      reason: 'not signed in',
    },
    {
      name: 'HTML response',
      browser: browserWithResponse({
        status: 200,
        url: exportUrl,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        text: '<html>login</html>',
      }),
      reason: 'not signed in',
    },
  ])('rejects $name', async ({ browser, reason }) => {
    const repository = new ChromeCdpMeetingNotesDocumentRepository(
      jest.fn(async () => browser),
    );

    await expect(
      repository.readDocumentText({ documentUrl, reader }),
    ).rejects.toThrow(reason);
  });

  it.each([
    'https://example.com/document/d/meeting-123',
    'https://docs.google.com/spreadsheets/d/meeting-123',
    'https://docs.google.com/document/d/',
  ])(
    'rejects non-Google-Docs URL %s without connecting',
    async (invalidUrl) => {
      const connectOverCdp = jest.fn(async () =>
        browserWithResponse({
          status: 200,
          url: exportUrl,
          headers: { 'content-type': 'text/plain' },
          text: 'unused',
        }),
      );
      const repository = new ChromeCdpMeetingNotesDocumentRepository(
        connectOverCdp,
      );

      await expect(
        repository.readDocumentText({ documentUrl: invalidUrl, reader }),
      ).rejects.toThrow('not a Google Docs document URL');
      expect(connectOverCdp).not.toHaveBeenCalled();
    },
  );
});
