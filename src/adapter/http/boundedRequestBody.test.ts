import { constants } from 'node:buffer';
import { Readable } from 'node:stream';
import {
  CONSOLE_REQUEST_BODY_MAX_BYTES,
  readBoundedRequestBody,
} from './boundedRequestBody';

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

  it('decodes a body of exactly the default limit to a string of that length', async () => {
    const fullChunkBytes = 1024 * 1024;
    const fullChunkCount = Math.floor(
      CONSOLE_REQUEST_BODY_MAX_BYTES / fullChunkBytes,
    );
    const remainderBytes =
      CONSOLE_REQUEST_BODY_MAX_BYTES - fullChunkCount * fullChunkBytes;
    const chunks = (function* () {
      for (let index = 0; index < fullChunkCount; index += 1) {
        yield Buffer.alloc(fullChunkBytes, 0x61);
      }
      if (remainderBytes > 0) {
        yield Buffer.alloc(remainderBytes, 0x61);
      }
    })();
    const result = await readBoundedRequestBody(Readable.from(chunks));
    expect(result.ok).toBe(true);
    if (!result.ok) {
      throw new Error('expected the body to be accepted');
    }
    expect(result.raw.length).toBe(CONSOLE_REQUEST_BODY_MAX_BYTES);
  });

  it('defaults to the longest string Node can hold, which the UI cannot exceed when it builds a body', () => {
    expect(CONSOLE_REQUEST_BODY_MAX_BYTES).toBe(constants.MAX_STRING_LENGTH);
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
