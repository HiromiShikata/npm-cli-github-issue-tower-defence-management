import type { ConsoleV2HttpResponse } from './consoleV2HttpRequest';

export type ConsoleV2LocalAttachment = {
  contentType: string;
  content: Uint8Array;
};

export type ConsoleV2LocalAttachmentReader = (
  id: string,
) => Promise<ConsoleV2LocalAttachment | null>;

// Serves an attachment that the console has not sent yet, referenced by a
// `server-attachment:{id}` link in a comment body. Without a reader there is
// no store to serve from, so every id is not found.
export const consoleV2LocalAttachmentResponse = async (
  id: string | null,
  readLocalAttachment: ConsoleV2LocalAttachmentReader | undefined,
): Promise<ConsoleV2HttpResponse> => {
  if (id === null || readLocalAttachment === undefined)
    return { kind: 'json', statusCode: 404, body: { error: 'notFound' } };
  const attachment = await readLocalAttachment(id);
  if (attachment === null)
    return { kind: 'json', statusCode: 404, body: { error: 'notFound' } };
  return {
    kind: 'bytes',
    statusCode: 200,
    headers: {
      'Content-Type': attachment.contentType,
      'Content-Length': String(attachment.content.length),
      'Cache-Control': 'private, max-age=300',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Content-Type-Options': 'nosniff',
      'Content-Disposition': 'inline',
    },
    body: attachment.content,
  };
};
