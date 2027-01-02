import { constants } from 'node:buffer';
import { finished, type Readable } from 'node:stream';

export const CONSOLE_REQUEST_BODY_MAX_BYTES = constants.MAX_STRING_LENGTH;

export type BoundedRequestBody =
  { ok: true; raw: string } | { ok: false; reason: 'too_large' };

export const readBoundedRequestBody = (
  request: Readable,
  maxBytes?: number,
): Promise<BoundedRequestBody> =>
  new Promise((resolve, reject) => {
    const limit = maxBytes ?? CONSOLE_REQUEST_BODY_MAX_BYTES;
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    let exceeded = false;
    request.on('data', (chunk: Uint8Array) => {
      if (exceeded) {
        return;
      }
      totalBytes += chunk.byteLength;
      if (totalBytes > limit) {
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
    finished(request, (error) => {
      if (error != null) {
        reject(error);
      }
    });
  });
