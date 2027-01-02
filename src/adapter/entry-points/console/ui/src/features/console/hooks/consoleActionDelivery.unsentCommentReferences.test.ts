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

import {
  AttachmentFilesMissingError,
  attachmentBlobStore,
} from '../lib/attachmentBlobStore';
import {
  discardHeldAttachmentsUnlessReferenced,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';

const HELD_ID = 'held-1';
const HELD_BODY = `note\n![held upload shot.png](held-attachment:${HELD_ID})`;
const UNSENT_STORAGE_KEY = 'console-unsent-comment-sends';

const unsentRecords = (body: string): string =>
  JSON.stringify([
    {
      id: 'unsent-1',
      itemKey: 'item-1',
      body,
      ownerId: 'reloaded-page-owner',
      aliveAt: 1,
    },
  ]);

describe('held attachments referenced by unsent comment send records', () => {
  beforeEach(async () => {
    await attachmentBlobStore.putAttachments(HELD_ID, [
      new File(['png'], 'shot.png', { type: 'image/png' }),
    ]);
  });

  afterEach(async () => {
    await attachmentBlobStore.deleteAttachments(HELD_ID);
    localStorage.clear();
    await whenPersistedWritesSettled();
  });

  it('keeps a held image that only an unsent comment send record references', async () => {
    localStorage.setItem(UNSENT_STORAGE_KEY, unsentRecords(HELD_BODY));

    await discardHeldAttachmentsUnlessReferenced([HELD_ID]);

    await expect(
      attachmentBlobStore.loadAttachments(HELD_ID, 1),
    ).resolves.toHaveLength(1);
  });

  it('discards a held image that no draft, queued action or unsent record references', async () => {
    localStorage.clear();

    await discardHeldAttachmentsUnlessReferenced([HELD_ID]);

    await expect(
      attachmentBlobStore.loadAttachments(HELD_ID, 1),
    ).rejects.toThrow(AttachmentFilesMissingError);
  });
});
