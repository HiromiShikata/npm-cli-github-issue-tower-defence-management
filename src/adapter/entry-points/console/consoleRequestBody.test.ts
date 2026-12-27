import { Readable } from 'node:stream';
import {
  CONSOLE_REQUEST_BODY_MAX_BYTES,
  readBoundedRequestBody,
} from './consoleRequestBody';

const streamOf = (chunks: string[]): Readable =>
  Readable.from(chunks.map((chunk) => Buffer.from(chunk, 'utf-8')));

describe('readBoundedRequestBody', () => {
  it.each([
    {
      name: 'reads an empty body as an empty string',
      chunks: [],
      maxBytes: 8,
      expected: { ok: true, raw: '' },
    },
    {
      name: 'reads a body whose size equals the limit',
      chunks: ['abcd', 'efgh'],
      maxBytes: 8,
      expected: { ok: true, raw: 'abcdefgh' },
    },
    {
      name: 'rejects a body one byte over the limit when it arrives in one chunk',
      chunks: ['abcdefghi'],
      maxBytes: 8,
      expected: { ok: false, reason: 'too_large' },
    },
    {
      name: 'rejects a body whose total exceeds the limit across chunks',
      chunks: ['abcd', 'efgh', 'i'],
      maxBytes: 8,
      expected: { ok: false, reason: 'too_large' },
    },
  ])('$name', async ({ chunks, maxBytes, expected }) => {
    await expect(
      readBoundedRequestBody(streamOf(chunks), maxBytes),
    ).resolves.toEqual(expected);
  });

  it('keeps draining an oversized stream to its end without rejecting the stream', async () => {
    const stream = streamOf(['abcdefghi', 'jklmnop']);
    await readBoundedRequestBody(stream, 8);
    await new Promise<void>((resolve, reject) => {
      if (stream.readableEnded) {
        resolve();
        return;
      }
      stream.once('end', () => resolve());
      stream.once('error', reject);
    });
    expect(stream.readableEnded).toBe(true);
  });

  it('is at least the largest JSON string a browser can build, so every console UI request fits', () => {
    const maxJavaScriptStringLength = 2 ** 29 - 24;
    expect(CONSOLE_REQUEST_BODY_MAX_BYTES).toBeGreaterThanOrEqual(
      maxJavaScriptStringLength,
    );
  });

  it('propagates a stream error instead of resolving', async () => {
    const failing = new Readable({
      read() {
        this.destroy(new Error('connection reset'));
      },
    });
    await expect(readBoundedRequestBody(failing, 8)).rejects.toThrow(
      'connection reset',
    );
  });
});
