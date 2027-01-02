import {
  uploadConsoleAttachmentFile,
  uploadHeldAttachmentsInText,
} from '../hooks/heldAttachments';
import {
  ATTACHMENT_UPLOAD_BROWSER_ABORT_MS,
  postConsoleAttachment,
} from './consoleApi';

const chunkBytes = 262144;
const itemUrl = 'https://github.com/example/repository/issues/1';

type RecordValue = Record<string, unknown>;

const isRecord = (value: unknown): value is RecordValue =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

const response = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });

const attachmentText = (name: string, id: string): string =>
  `![held upload ${name}](held-attachment:${id})`;

const makeFile = (name: string): File => {
  const bytes = new Uint8Array(chunkBytes + 1);
  const file = new File([bytes], name);
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer,
  });
  return file;
};

const makeSmallFile = (name: string, content: string): File => {
  const bytes = new TextEncoder().encode(content);
  const file = new File([bytes], name);
  Object.defineProperty(file, 'arrayBuffer', {
    value: async () => bytes.buffer,
  });
  return file;
};

describe('held attachment chunk resend', () => {
  it('resends only the unwritten part of the second image and the third image', async () => {
    const first = makeFile('first.png');
    const second = makeFile('second.png');
    const third = makeFile('third.png');
    const files = new Map([
      ['first', first],
      ['second', second],
      ['third', third],
    ]);
    const stored = new Map<
      string,
      { receivedBytes: number; completed: boolean }
    >();
    const chunkRequests: Array<{
      uploadKey: string;
      offset: number;
      size: number;
    }> = [];
    let cut = false;
    const originalFetchDescriptor = Object.getOwnPropertyDescriptor(
      globalThis,
      'fetch',
    );
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const path = String(input);
      const bodyValue: unknown = JSON.parse(String(init?.body));
      if (!isRecord(bodyValue))
        throw new Error('request body is not an object');
      if (path === '/api/upload') return response(404, { error: 'not found' });
      const uploadKey = bodyValue.uploadKey;
      const totalBytes = bodyValue.totalBytes;
      if (typeof uploadKey !== 'string' || typeof totalBytes !== 'number') {
        throw new Error('missing upload identity');
      }
      const state = stored.get(uploadKey) ?? {
        receivedBytes: 0,
        completed: false,
      };
      stored.set(uploadKey, state);
      const name = files.get(uploadKey);
      if (name === undefined)
        throw new Error(`unknown upload key ${uploadKey}`);
      const link = `![${name.name}](https://github.com/example/${name.name})`;
      if (path === '/api/upload-chunk-status') {
        return response(200, {
          ok: true,
          receivedBytes: state.receivedBytes,
          result: state.completed
            ? {
                ok: true,
                results: [
                  { fileName: name.name, status: 'uploaded', markdown: link },
                ],
              }
            : null,
        });
      }
      if (path !== '/api/upload-chunk')
        throw new Error(`unexpected path ${path}`);
      const offset = bodyValue.offset;
      const encoded = bodyValue.contentBase64;
      if (typeof offset !== 'number' || typeof encoded !== 'string') {
        throw new Error('missing chunk fields');
      }
      const bytes = Buffer.from(encoded, 'base64');
      chunkRequests.push({ uploadKey, offset, size: bytes.length });
      if (offset !== state.receivedBytes) {
        return response(200, {
          ok: true,
          receivedBytes: state.receivedBytes,
          result: null,
        });
      }
      state.receivedBytes += bytes.length;
      if (uploadKey === 'second' && !cut) {
        cut = true;
        throw new TypeError('connection cut after server write');
      }
      if (state.receivedBytes === totalBytes) {
        state.completed = true;
        return response(200, {
          ok: true,
          receivedBytes: state.receivedBytes,
          result: {
            ok: true,
            results: [
              { fileName: name.name, status: 'uploaded', markdown: link },
            ],
          },
        });
      }
      return response(200, {
        ok: true,
        receivedBytes: state.receivedBytes,
        result: null,
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    const store = {
      putAttachments: jest.fn(),
      loadAttachments: jest.fn(async (id: string) => {
        const file = files.get(id);
        if (file === undefined) throw new Error(`missing ${id}`);
        return [file];
      }),
      deleteAttachments: jest.fn(),
    };
    const text = [
      attachmentText('first.png', 'first'),
      attachmentText('second.png', 'second'),
      attachmentText('third.png', 'third'),
    ].join('\n');
    const uploadFile = uploadConsoleAttachmentFile('project', itemUrl);
    try {
      await expect(
        uploadHeldAttachmentsInText({ text, store, uploadFile }),
      ).rejects.toThrow('connection cut');
      const result = await uploadHeldAttachmentsInText({
        text,
        store,
        uploadFile,
      });
      expect(result.text).toBe(
        [
          '![first.png](https://github.com/example/first.png)',
          '![second.png](https://github.com/example/second.png)',
          '![third.png](https://github.com/example/third.png)',
        ].join('\n'),
      );
      expect(chunkRequests).toEqual([
        { uploadKey: 'first', offset: 0, size: chunkBytes },
        { uploadKey: 'first', offset: chunkBytes, size: 1 },
        { uploadKey: 'second', offset: 0, size: chunkBytes },
        { uploadKey: 'second', offset: chunkBytes, size: 1 },
        { uploadKey: 'third', offset: 0, size: chunkBytes },
        { uploadKey: 'third', offset: chunkBytes, size: 1 },
      ]);
      expect(
        result.text.match(/https:\/\/github\.com\/example\/[^)]+/g),
      ).toHaveLength(3);
    } finally {
      if (originalFetchDescriptor === undefined) {
        Reflect.deleteProperty(globalThis, 'fetch');
      } else {
        Object.defineProperty(globalThis, 'fetch', originalFetchDescriptor);
      }
    }
  });

  it('falls back to the current upload endpoint when the status route is missing', async () => {
    const paths: string[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const fakeFetch = async (input: RequestInfo | URL): Promise<Response> => {
      paths.push(String(input));
      if (String(input) === '/api/upload-chunk-status')
        return response(404, {});
      return response(200, {
        ok: true,
        results: [
          {
            fileName: 'screen.png',
            status: 'uploaded',
            markdown: '![screen.png](https://example/screen.png)',
          },
        ],
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    try {
      await expect(
        postConsoleAttachment({
          pjcode: 'project',
          url: itemUrl,
          fileName: 'screen.png',
          contentBase64: 'AQI=',
        }),
      ).resolves.toContain('screen.png');
      expect(paths).toEqual(['/api/upload-chunk-status', '/api/upload']);
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });

  it('does not include contentBase64 in the upload status request', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    let statusBody: RecordValue | null = null;
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      if (String(input) === '/api/upload-chunk-status') {
        statusBody = JSON.parse(String(init?.body)) as RecordValue;
        return response(200, {
          ok: true,
          receivedBytes: 0,
          result: null,
        });
      }
      return response(200, {
        ok: true,
        receivedBytes: 2,
        result: {
          ok: true,
          results: [
            {
              fileName: 'screen.png',
              status: 'uploaded',
              markdown: '![screen.png](https://example/screen.png)',
            },
          ],
        },
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    try {
      await uploadConsoleAttachmentFile(
        'project',
        itemUrl,
      )(makeSmallFile('screen.png', 'ab'));
      expect(statusBody).not.toHaveProperty('contentBase64');
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });

  it('applies the abort limit independently to each chunk', async () => {
    jest.useFakeTimers();
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    let receivedBytes = 0;
    const slowFile = makeFile('slow.png');
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      if (String(input) === '/api/upload-chunk-status')
        return response(200, { ok: true, receivedBytes, result: null });
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body) || typeof body.contentBase64 !== 'string')
        throw new Error('invalid chunk');
      receivedBytes += Buffer.from(body.contentBase64, 'base64').length;
      return new Promise((resolve) => {
        setTimeout(
          () =>
            resolve(
              response(200, {
                ok: true,
                receivedBytes,
                result:
                  receivedBytes === slowFile.size ? { markdown: 'done' } : null,
              }),
            ),
          ATTACHMENT_UPLOAD_BROWSER_ABORT_MS - 1,
        );
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    try {
      const upload = uploadConsoleAttachmentFile('project', itemUrl)(slowFile);
      await jest.runAllTimersAsync();
      await expect(upload).resolves.toBe('done');
    } finally {
      jest.useRealTimers();
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });

  it('continues a held upload after reopening with the same held id', async () => {
    const file = makeFile('reopened.png');
    const store = {
      putAttachments: jest.fn(),
      loadAttachments: jest.fn(async () => [file]),
      deleteAttachments: jest.fn(),
    };
    let receivedBytes = 0;
    const offsets: number[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const path = String(input);
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error('invalid request');
      if (path === '/api/upload-chunk-status')
        return response(200, {
          ok: true,
          receivedBytes,
          result:
            receivedBytes === chunkBytes + 1
              ? { markdown: '![reopened.png](https://example/reopened.png)' }
              : null,
        });
      if (path !== '/api/upload-chunk') return response(404, {});
      const offset = body.offset;
      const encoded = body.contentBase64;
      if (typeof offset !== 'number' || typeof encoded !== 'string')
        throw new Error('invalid chunk');
      offsets.push(offset);
      receivedBytes += Buffer.from(encoded, 'base64').length;
      return response(200, {
        ok: true,
        receivedBytes,
        result:
          receivedBytes === chunkBytes + 1
            ? { markdown: '![reopened.png](https://example/reopened.png)' }
            : null,
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    const text = attachmentText('reopened.png', 'reopened-id');
    try {
      await uploadHeldAttachmentsInText({
        text,
        store,
        uploadFile: uploadConsoleAttachmentFile('project', itemUrl),
      });
      offsets.length = 0;
      await uploadHeldAttachmentsInText({
        text,
        store,
        uploadFile: uploadConsoleAttachmentFile('project', itemUrl),
      });
      expect(offsets).toEqual([]);
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });

  it('uses the remembered result when only the final response is lost', async () => {
    const file = makeSmallFile('final-response.png', 'abc');
    let receivedBytes = 0;
    let result: RecordValue | null = null;
    let loseFinalResponse = true;
    const chunkOffsets: number[] = [];
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const path = String(input);
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error('invalid request');
      if (path === '/api/upload-chunk-status')
        return response(200, { ok: true, receivedBytes, result });
      if (path !== '/api/upload-chunk') return response(404, {});
      const offset = body.offset;
      const contentBase64 = body.contentBase64;
      if (typeof offset !== 'number' || typeof contentBase64 !== 'string')
        throw new Error('invalid chunk');
      chunkOffsets.push(offset);
      receivedBytes += Buffer.from(contentBase64, 'base64').length;
      result = {
        markdown: '![final-response.png](https://example/final-response.png)',
      };
      if (loseFinalResponse) {
        loseFinalResponse = false;
        throw new TypeError('final response lost');
      }
      return response(200, { ok: true, receivedBytes, result });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    const store = {
      putAttachments: jest.fn(),
      loadAttachments: jest.fn(async () => [file]),
      deleteAttachments: jest.fn(),
    };
    const text = attachmentText(file.name, 'final-response-id');
    try {
      await expect(
        uploadHeldAttachmentsInText({
          text,
          store,
          uploadFile: uploadConsoleAttachmentFile('project', itemUrl),
        }),
      ).rejects.toThrow('final response lost');
      await expect(
        uploadHeldAttachmentsInText({
          text,
          store,
          uploadFile: uploadConsoleAttachmentFile('project', itemUrl),
        }),
      ).resolves.toEqual({
        text: '![final-response.png](https://example/final-response.png)',
        heldIds: ['final-response-id'],
      });
      expect(chunkOffsets).toEqual([0]);
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });

  it('uploads different markers independently when their files have the same name and size', async () => {
    const first = makeSmallFile('same.png', 'one');
    const second = makeSmallFile('same.png', 'two');
    const requests: Array<{ key: string; bytes: string }> = [];
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const path = String(input);
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error('invalid request');
      const key = body.uploadKey;
      if (typeof key !== 'string') throw new Error('missing upload key');
      if (path === '/api/upload-chunk-status')
        return response(200, { ok: true, receivedBytes: 0, result: null });
      const contentBase64 = body.contentBase64;
      if (typeof contentBase64 !== 'string') throw new Error('missing content');
      requests.push({ key, bytes: contentBase64 });
      return response(200, {
        ok: true,
        receivedBytes: 3,
        result: {
          ok: true,
          results: [
            {
              fileName: 'same.png',
              status: 'uploaded',
              markdown: `![same.png](https://example/${key})`,
            },
          ],
        },
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    const files = new Map([
      ['marker-a', first],
      ['marker-b', second],
    ]);
    const store = {
      putAttachments: jest.fn(),
      loadAttachments: jest.fn(async (id: string) => {
        const file = files.get(id);
        if (file === undefined) throw new Error('missing file');
        return [file];
      }),
      deleteAttachments: jest.fn(),
    };
    try {
      const result = await uploadHeldAttachmentsInText({
        text: `${attachmentText('same.png', 'marker-a')}\n${attachmentText('same.png', 'marker-b')}`,
        store,
        uploadFile: uploadConsoleAttachmentFile('project', itemUrl),
      });
      expect(result.text).toBe(
        '![same.png](https://example/marker-a)\n![same.png](https://example/marker-b)',
      );
      expect(requests.map(({ key }) => key)).toEqual(['marker-a', 'marker-b']);
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });

  it('generates an upload key for a direct upload without a held marker', async () => {
    const requests: Array<{ path: string; body: RecordValue }> = [];
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'fetch');
    const fakeFetch = async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ): Promise<Response> => {
      const body: unknown = JSON.parse(String(init?.body));
      if (!isRecord(body)) throw new Error('invalid request');
      requests.push({ path: String(input), body });
      if (String(input) === '/api/upload-chunk-status')
        return response(200, { ok: true, receivedBytes: 0, result: null });
      return response(200, {
        ok: true,
        receivedBytes: 3,
        result: {
          ok: true,
          results: [
            {
              fileName: 'direct.png',
              status: 'uploaded',
              markdown: '![direct.png](https://example/direct.png)',
            },
          ],
        },
      });
    };
    Object.defineProperty(globalThis, 'fetch', {
      configurable: true,
      writable: true,
      value: fakeFetch,
    });
    try {
      await expect(
        uploadConsoleAttachmentFile(
          'project',
          itemUrl,
        )(makeSmallFile('direct.png', 'abc')),
      ).resolves.toBe('![direct.png](https://example/direct.png)');
      expect(requests.map(({ path }) => path)).toEqual([
        '/api/upload-chunk-status',
        '/api/upload-chunk',
      ]);
      expect(requests[0]?.body.uploadKey).toEqual(expect.any(String));
      expect(requests[0]?.body.uploadKey).not.toBe('');
    } finally {
      if (descriptor === undefined) Reflect.deleteProperty(globalThis, 'fetch');
      else Object.defineProperty(globalThis, 'fetch', descriptor);
    }
  });
});
