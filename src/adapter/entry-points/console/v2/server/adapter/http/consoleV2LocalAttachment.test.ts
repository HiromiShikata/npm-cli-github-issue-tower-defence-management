import { consoleV2LocalAttachmentResponse } from './consoleV2LocalAttachment';

const notFound = { kind: 'json', statusCode: 404, body: { error: 'notFound' } };

describe('consoleV2LocalAttachmentResponse', () => {
  it('answers not found when there is no store, no id, or no such attachment', async () => {
    const cases: Array<{
      id: string | null;
      reader: Parameters<typeof consoleV2LocalAttachmentResponse>[1];
    }> = [
      { id: 'a1', reader: undefined },
      { id: null, reader: async () => null },
      { id: 'missing', reader: async () => null },
    ];
    for (const { id, reader } of cases) {
      expect(await consoleV2LocalAttachmentResponse(id, reader)).toEqual(
        notFound,
      );
    }
  });

  it('serves a stored attachment as a sandboxed inline response', async () => {
    const response = await consoleV2LocalAttachmentResponse('a1', async (id) =>
      id === 'a1'
        ? { contentType: 'image/png', content: new Uint8Array([1, 2]) }
        : null,
    );
    expect(response.kind).toBe('bytes');
    if (response.kind !== 'bytes') return;
    expect(response.headers['Content-Type']).toBe('image/png');
    expect(response.headers['Content-Security-Policy']).toBe(
      "default-src 'none'; sandbox",
    );
    expect(Array.from(response.body)).toEqual([1, 2]);
  });
});
