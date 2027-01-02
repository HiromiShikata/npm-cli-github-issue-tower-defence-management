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
import {
  ATTACHMENT_UPLOAD_OPERATION_PATH,
  COMMENT_OPERATION_PATH,
} from '../lib/consoleApi';
import { consoleListItemsFixture } from '../testing/fixtures';
import { holdAttachmentFiles } from './heldAttachments';
import { useConsoleOperations } from './useConsoleOperations';

const UPLOADED_MARKDOWN =
  '![shot.png](https://github.com/user-attachments/assets/3c4d5e6f)';

const jsonResponse = (payload: unknown): Response =>
  ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify(payload),
    json: async () => payload,
  }) as Response;

const holdOfflineShot = async (heldId: string): Promise<string> => {
  const results = JSON.parse(
    await holdAttachmentFiles(
      [new File(['shot-bytes'], 'shot.png', { type: 'image/png' })],
      attachmentBlobStore,
      () => heldId,
    ),
  ) as { markdown: string }[];
  const markdown = results[0]?.markdown;
  if (markdown === undefined) {
    throw new Error('held markdown was not returned');
  }
  return markdown;
};

describe('an image attached offline is posted when the connection returns (criteria 3)', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it('posts the uploaded image markdown, never the held placeholder, from the online submit path', async () => {
    const heldMarkdown = await holdOfflineShot('hook-held-online-1');
    const requests: { url: string; body: Record<string, unknown> }[] = [];
    const uploadFetch = jest.fn(
      async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        requests.push({
          url,
          body: JSON.parse(String(init?.body ?? 'null')) as Record<
            string,
            unknown
          >,
        });
        if (url === ATTACHMENT_UPLOAD_OPERATION_PATH) {
          return jsonResponse({
            ok: true,
            results: [
              {
                fileName: 'shot.png',
                status: 'uploaded',
                markdown: UPLOADED_MARKDOWN,
              },
            ],
          });
        }
        return jsonResponse({
          posted: true,
          comment: {
            id: 7,
            author: 'HiromiShikata',
            body: UPLOADED_MARKDOWN,
            createdAt: '2026-12-03T07:00:00.000Z',
          },
        });
      },
    );
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(input, init)) as typeof fetch;
    const { result } = renderHook(() => useConsoleOperations('acme'));
    const [item] = consoleListItemsFixture;

    await act(async () => {
      await result.current.addComment(item, heldMarkdown);
    });

    expect(requests.map((request) => request.url)).toEqual([
      ATTACHMENT_UPLOAD_OPERATION_PATH,
      COMMENT_OPERATION_PATH,
    ]);
    expect(requests[1]?.body.body).toBe(UPLOADED_MARKDOWN);
    await expect(
      attachmentBlobStore.loadAttachments('hook-held-online-1', 1),
    ).rejects.toThrow();
  });

  it('posts nothing and keeps the held file when the upload cannot reach the server', async () => {
    const heldMarkdown = await holdOfflineShot('hook-held-online-2');
    const requests: string[] = [];
    const uploadFetch = jest.fn(
      async (input: RequestInfo | URL, _init?: RequestInit) => {
        requests.push(String(input));
        throw new TypeError('Failed to fetch');
      },
    );
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input) === '/api/upload-chunk-status'
        ? new Response('{}', {
            status: 404,
            headers: { 'Content-Type': 'application/json' },
          })
        : uploadFetch(input, init)) as typeof fetch;
    const { result } = renderHook(() => useConsoleOperations('acme'));
    const [item] = consoleListItemsFixture;

    await act(async () => {
      await expect(
        result.current.addComment(item, heldMarkdown),
      ).rejects.toThrow('Failed to fetch');
    });

    expect(requests).toEqual([ATTACHMENT_UPLOAD_OPERATION_PATH]);
    const [stillHeld] = await attachmentBlobStore.loadAttachments(
      'hook-held-online-2',
      1,
    );
    expect(stillHeld?.name).toBe('shot.png');
    await attachmentBlobStore.deleteAttachments('hook-held-online-2');
  });
});
