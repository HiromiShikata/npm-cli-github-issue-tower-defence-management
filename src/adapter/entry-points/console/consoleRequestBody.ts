import type { Readable } from 'node:stream';

// The console UI builds each request body as one JSON string, and a JavaScript string
// cannot exceed 2^29 - 24 characters, so no body the UI can send is 512 MiB or larger.
export const CONSOLE_REQUEST_BODY_MAX_BYTES = 512 * 1024 * 1024;

export type BoundedRequestBody =
  { ok: true; raw: string } | { ok: false; reason: 'too_large' };

export const readBoundedRequestBody = (
  request: Readable,
  maxBytes: number = CONSOLE_REQUEST_BODY_MAX_BYTES,
): Promise<BoundedRequestBody> =>
  new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let exceeded = false;
    request.on('data', (chunk: Uint8Array) => {
      if (exceeded) {
        return;
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        exceeded = true;
        chunks.length = 0;
        resolve({ ok: false, reason: 'too_large' });
        return;
      }
      chunks.push(chunk);
    });
    request.on('end', () => {
      if (exceeded) {
        return;
      }
      resolve({ ok: true, raw: Buffer.concat(chunks).toString('utf-8') });
    });
    request.on('error', reject);
  });
