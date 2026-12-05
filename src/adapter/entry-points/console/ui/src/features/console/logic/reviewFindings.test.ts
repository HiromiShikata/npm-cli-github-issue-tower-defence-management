import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { createAttachmentBlobStore } from '../lib/attachmentBlobStore';
import { listItemChangeSignature } from '../lib/consoleItemDetailPrefetch';
import {
  uploadHeldAttachmentsInText,
  type HeldAttachmentStore,
} from '../hooks/heldAttachments';
import {
  loadCommentDrafts,
  saveCommentDrafts,
} from './commentDraftStorage';

describe('review finding characterization', () => {
  it('keeps the previous shell bundle when a new bundle cannot be fetched', async () => {
    const handlers: Record<string, (event: { waitUntil: (promise: Promise<unknown>) => void }) => void> = {};
    const cached = new Map<string, Response>([
      ['/index.html', new Response('<script src="/new.js"></script>')],
      ['/old.js', new Response('old')],
    ]);
    const cache = {
      put: jest.fn(async (request: string, response: Response) => {
        cached.set(request, response);
      }),
      keys: jest.fn(async () => [...cached.keys()].map((url) => ({ url }))),
      delete: jest.fn(async (request: { url: string } | string) => {
        cached.delete(typeof request === 'string' ? request : request.url);
        return true;
      }),
    };
    const source = fs.readFileSync(
      path.resolve(__dirname, '../../../../public/sw.js'),
      'utf8',
    );
    const context = vm.createContext({
      self: {
        location: { origin: 'https://example.test' },
        addEventListener: (type: string, handler: typeof handlers.install) => {
          handlers[type] = handler;
        },
        skipWaiting: jest.fn(),
      },
      caches: { open: jest.fn(async () => cache) },
      fetch: jest.fn(async (url: string) => {
        if (url === '/index.html') {
          return new Response('<script src="/new.js"></script>');
        }
        throw new Error('temporary bundle failure');
      }),
      URL,
      Response,
      console,
    });
    vm.runInContext(source, context);
    let installPromise: Promise<unknown> | undefined;
    handlers.install({ waitUntil: (promise) => (installPromise = promise) });
    await installPromise;
    expect(cached.has('/old.js')).toBe(true);
  });

  it('retries IndexedDB opening after the first open fails', async () => {
    let openCount = 0;
    const factory = {
      open: jest.fn(() => {
        openCount += 1;
        const request = {} as IDBOpenDBRequest;
        queueMicrotask(() => request.onerror?.(new Event('error')));
        return request;
      }),
    } as unknown as IDBFactory;
    const store = createAttachmentBlobStore(() => factory);
    await expect(store.putAttachments('a', [])).rejects.toBeDefined();
    await expect(store.putAttachments('a', [])).rejects.toBeDefined();
    expect(openCount).toBe(2);
  });

  it('replaces a held attachment placeholder when its filename contains a newline', async () => {
    const file = new File(['x'], 'before\nafter.png', { type: 'image/png' });
    const store: HeldAttachmentStore = {
      putAttachments: jest.fn(),
      loadAttachments: jest.fn(async () => [file]),
      deleteAttachments: jest.fn(),
    };
    const result = await uploadHeldAttachmentsInText({
      text: '![held upload before\nafter.png](held-attachment:id-1)',
      store,
      uploadFile: jest.fn(async () =>
        '![before-after.png](https://example.test/file)',
      ),
    });
    expect(result.text).toBe('![before-after.png](https://example.test/file)');
  });

  it('changes the detail signature when detail content changes without updatedAt', () => {
    const before = listItemChangeSignature({
      number: 1,
      title: 'same',
      body: 'old body',
      comments: ['old comment'],
    });
    const after = listItemChangeSignature({
      number: 1,
      title: 'same',
      body: 'new body',
      comments: ['new comment'],
    });
    expect(after).not.toBe(before);
  });

  it('preserves a separator when removing an interrupted upload placeholder', () => {
    saveCommentDrafts(
      new Map([
        ['item', 'first\n\n\n![uploading shot.png]()\nsecond'],
      ]),
    );
    expect(loadCommentDrafts({ discardInterruptedUploads: true }).get('item')).toBe(
      'first\n\nsecond',
    );
  });
});
