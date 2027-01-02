import 'fake-indexeddb/auto';

if (typeof File.prototype.arrayBuffer !== 'function') {
  Object.defineProperty(File.prototype, 'arrayBuffer', {
    value(this: Blob): Promise<ArrayBuffer> {
      return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as ArrayBuffer);
        reader.onerror = () => reject(reader.error);
        reader.readAsArrayBuffer(this);
      });
    },
    configurable: true,
  });
}

import { act, renderHook } from '@testing-library/react';
import { attachmentBlobStore } from '../lib/attachmentBlobStore';
import { consoleListItemsFixture } from '../testing/fixtures';
import { useConsoleOperations } from './useConsoleOperations';

const HELD_BODY = '![held upload shot.png](held-attachment:held-2)';
const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/3c4d5e6f)';

const jsonResponse = (payload: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

const postedComment = {
  posted: true,
  comment: {
    id: 7,
    author: 'HiromiShikata',
    body: UPLOADED_MARKDOWN,
    createdAt: '2026-12-03T07:00:00.000Z',
  },
};

describe('useConsoleOperations addComment with held attachments', () => {
  let originalFetch: typeof fetch;

  beforeEach(async () => {
    originalFetch = global.fetch;
    await attachmentBlobStore.putAttachments('held-2', [
      new File(['png'], 'shot.png', { type: 'image/png' }),
    ]);
  });

  afterEach(async () => {
    global.fetch = originalFetch;
    await attachmentBlobStore.deleteAttachments('held-2');
  });

  it('uploads the held file before posting, then posts the real URL', async () => {
    const calls: { url: string; body: unknown }[] = [];
    const uploadFetch = jest.fn(
      async (url: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(url),
          body: JSON.parse(String(init?.body ?? 'null')),
        });
        return String(url) === '/api/upload'
          ? jsonResponse({
              ok: true,
              results: [
                {
                  fileName: 'shot.png',
                  status: 'uploaded',
                  markdown: UPLOADED_MARKDOWN,
                },
              ],
            })
          : jsonResponse(postedComment);
      },
    );
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(url, init)) as typeof fetch;
    const { result } = renderHook(() => useConsoleOperations('acme'));
    const [item] = consoleListItemsFixture;

    await act(async () => {
      await result.current.addComment(item, HELD_BODY);
    });

    expect(calls.map((call) => call.url)).toEqual([
      '/api/upload',
      '/api/comment',
    ]);
    expect(calls[1]?.body).toMatchObject({ body: UPLOADED_MARKDOWN });
    await expect(
      attachmentBlobStore.loadAttachments('held-2', 1),
    ).rejects.toThrow();
  });

  it('posts nothing and keeps the held file when the upload cannot reach the server', async () => {
    const calls: string[] = [];
    const uploadFetch = jest.fn(
      async (url: RequestInfo | URL, _init?: RequestInit) => {
        calls.push(String(url));
        throw new TypeError('Failed to fetch');
      },
    );
    global.fetch = (async (url: RequestInfo | URL, init?: RequestInit) =>
      String(url) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(url, init)) as typeof fetch;
    const { result } = renderHook(() => useConsoleOperations('acme'));
    const [item] = consoleListItemsFixture;

    await act(async () => {
      await expect(result.current.addComment(item, HELD_BODY)).rejects.toThrow(
        TypeError,
      );
    });

    expect(calls).toEqual(['/api/upload']);
    await expect(
      attachmentBlobStore.loadAttachments('held-2', 1),
    ).resolves.toHaveLength(1);
  });
});
