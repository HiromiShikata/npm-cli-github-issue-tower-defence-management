import {
  ChromeCdpMeetingNotesDocumentRepository,
  type ChromeCdpBrowserLike,
} from './ChromeCdpMeetingNotesDocumentRepository';

const documentUrl = 'https://docs.google.com/document/d/meeting-123/edit';
const exportUrl =
  'https://docs.google.com/document/d/meeting-123/export?format=txt';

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
  it('exports a Google document as text through the first browser context', async () => {
    const connectOverCdp = jest.fn(async (endpointUrl: string) => {
      expect(endpointUrl).toBe('http://127.0.0.1:9222');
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

    await expect(repository.readDocumentText(documentUrl)).resolves.toBe(
      'meeting text',
    );
    expect(connectOverCdp).toHaveBeenCalledWith('http://127.0.0.1:9222');
  });

  it.each([
    {
      name: 'non-success status',
      response: {
        status: 503,
        url: exportUrl,
        headers: { 'content-type': 'text/plain' },
        text: 'unavailable',
      },
      reason: 'status 503',
    },
    {
      name: 'sign-in redirect',
      response: {
        status: 200,
        url: 'https://accounts.google.com/signin/v2/identifier',
        headers: { 'content-type': 'text/html' },
        text: '<html>sign in</html>',
      },
      reason: 'not signed in',
    },
    {
      name: 'HTML response',
      response: {
        status: 200,
        url: exportUrl,
        headers: { 'content-type': 'text/html; charset=utf-8' },
        text: '<html>login</html>',
      },
      reason: 'not signed in',
    },
  ])('rejects a response with $name', async ({ response, reason }) => {
    const repository = new ChromeCdpMeetingNotesDocumentRepository(async () =>
      browserWithResponse(response),
    );

    await expect(repository.readDocumentText(documentUrl)).rejects.toThrow(
      reason,
    );
  });

  it('rejects when the browser has no available context', async () => {
    const connectOverCdp = jest.fn(async (): Promise<ChromeCdpBrowserLike> => ({
      contexts: () => [],
    }));
    const repository = new ChromeCdpMeetingNotesDocumentRepository(
      connectOverCdp,
    );

    await expect(repository.readDocumentText(documentUrl)).rejects.toThrow(
      'no browser context is available',
    );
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

      await expect(repository.readDocumentText(invalidUrl)).rejects.toThrow(
        'not a Google Docs document URL',
      );
      expect(connectOverCdp).not.toHaveBeenCalled();
    },
  );
});
