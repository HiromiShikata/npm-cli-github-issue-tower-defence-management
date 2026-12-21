import type { InboundMeetingNotesDocumentReader } from '../../domain/entities/inboundMessage/InboundIngestConfig';

type ChromeCdpResponseLike = {
  status(): number;
  url(): string;
  headers(): Record<string, string>;
  text(): Promise<string>;
};

type ChromeCdpRequestLike = {
  get(url: string): Promise<ChromeCdpResponseLike>;
};

type ChromeCdpContextLike = { request: ChromeCdpRequestLike };

export type ChromeCdpBrowserLike = {
  contexts(): ChromeCdpContextLike[];
};

const fileIdOf = (documentUrl: string): string => {
  const match = documentUrl.match(
    /^https:\/\/docs\.google\.com\/document\/d\/([^/?#]+)(?:\/edit)?(?:\?[^#]*)?(?:#.*)?$/,
  );
  if (match === null)
    throw new Error(`not a Google Docs document URL: ${documentUrl}`);
  return match[1];
};

export class ChromeCdpMeetingNotesDocumentRepository {
  constructor(
    private readonly connectOverCdp: (
      endpointUrl: string,
    ) => Promise<ChromeCdpBrowserLike>,
  ) {}

  async readDocumentText(
    documentUrl: string,
    cdpEndpointUrl?: string,
  ): Promise<string>;
  async readDocumentText(input: {
    documentUrl: string;
    reader: Extract<
      InboundMeetingNotesDocumentReader,
      { kind: 'browserSession' }
    >;
  }): Promise<string>;
  async readDocumentText(
    documentUrlOrInput:
      | string
      | {
          documentUrl: string;
          reader: Extract<
            InboundMeetingNotesDocumentReader,
            { kind: 'browserSession' }
          >;
        },
    cdpEndpointUrl = 'http://127.0.0.1:9222',
  ): Promise<string> {
    const documentUrl =
      typeof documentUrlOrInput === 'string'
        ? documentUrlOrInput
        : documentUrlOrInput.documentUrl;
    const endpointUrl =
      typeof documentUrlOrInput === 'string'
        ? cdpEndpointUrl
        : documentUrlOrInput.reader.cdpEndpointUrl;
    const fileId = fileIdOf(documentUrl);
    const browser = await this.connectOverCdp(endpointUrl);
    const context = browser.contexts()[0];
    if (context === undefined)
      throw new Error('no browser context is available');
    const response = await context.request.get(
      `https://docs.google.com/document/d/${fileId}/export?format=txt`,
    );
    if (response.status() !== 200)
      throw new Error(`document export returned status ${response.status()}`);
    const responseUrl = new URL(response.url());
    if (
      responseUrl.hostname === 'accounts.google.com' ||
      response.headers()['content-type']?.toLowerCase().startsWith('text/html')
    )
      throw new Error('document export response indicates not signed in');
    return response.text();
  }
}
