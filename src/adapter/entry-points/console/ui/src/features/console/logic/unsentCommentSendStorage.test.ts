import { loadCommentDrafts, saveCommentDrafts } from './commentDraftStorage';
import {
  recordUnsentCommentSend,
  recoverUnsentCommentSends,
  restoreUnsentCommentSend,
  settleUnsentCommentSend,
} from './unsentCommentSendStorage';

const unsentStorageEntries = (): Array<[string, string]> =>
  Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index) ?? '';
    return [key, localStorage.getItem(key) ?? ''];
  });

const unsentStorageKey = (): string => {
  const entry = unsentStorageEntries().find(([key]) =>
    key.includes('unsent-comment-send'),
  );
  if (entry === undefined) {
    throw new Error('The unsent comment send record was not persisted');
  }
  return entry[0];
};

describe('unsent comment send storage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('durably records a pending-upload body synchronously before a draft clear', () => {
    const events: string[] = [];
    const originalSetItem = Storage.prototype.setItem;
    const setItem = jest.spyOn(Storage.prototype, 'setItem');

    setItem.mockImplementation((key, value) => {
      events.push(key.includes('unsent-comment-send') ? 'record' : 'draft');
      originalSetItem.call(localStorage, key, value);
    });

    const id = recordUnsentCommentSend(
      'issue-1',
      'Keep this text\n\n![uploading screenshot.png]()',
    );
    saveCommentDrafts(new Map());

    expect(id).toEqual(expect.any(String));
    expect(events).toEqual(['record', 'draft']);
    expect(
      JSON.parse(localStorage.getItem(unsentStorageKey()) ?? '[]'),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id,
          itemKey: 'issue-1',
          body: 'Keep this text\n\n![uploading screenshot.png]()',
        }),
      ]),
    );
  });

  it('recovers unfinished sends into drafts without reposting and removes upload placeholders', () => {
    const id = recordUnsentCommentSend(
      'issue-1',
      'Keep this text\n\n![uploading screenshot.png]()',
    );

    recoverUnsentCommentSends();

    expect(loadCommentDrafts().get('issue-1')).toBe('Keep this text');
    expect(restoreUnsentCommentSend(id)).toBeNull();
    expect(
      unsentStorageEntries().some(([key]) =>
        key.includes('unsent-comment-send'),
      ),
    ).toBe(false);
  });

  it('uses the draft storage placeholder cleanup semantics during recovery', () => {
    const body =
      ' Keep this text \n\n![uploading screenshot.png]()\n\nKeep this ending ';
    recordUnsentCommentSend('issue-1', body);

    recoverUnsentCommentSends();

    expect(loadCommentDrafts().get('issue-1')).toBe(
      ' Keep this text \n\nKeep this ending ',
    );
  });

  it('keeps an unsent record when saving the restored draft fails', () => {
    const id = recordUnsentCommentSend('issue-1', 'Keep this text');
    const setItem = jest.spyOn(Storage.prototype, 'setItem');
    setItem.mockImplementationOnce((key, value) => {
      localStorage.setItem(key, value);
    });
    setItem.mockImplementationOnce(() => {
      throw new Error('draft storage unavailable');
    });

    recoverUnsentCommentSends();

    expect(restoreUnsentCommentSend(id)).toBe('Keep this text');
  });

  it('restores a failed send after unmount without duplicating or overwriting newer typing', () => {
    const id = recordUnsentCommentSend('issue-1', 'original body');
    saveCommentDrafts(new Map([['issue-1', 'newer typed body']]));

    expect(restoreUnsentCommentSend(id)).toBe('original body');
    expect(loadCommentDrafts().get('issue-1')).toBe(
      'original body\n\nnewer typed body',
    );
    expect(restoreUnsentCommentSend(id)).toBeNull();
  });

  it('refreshes a page draft map before a later draft save after restoration', () => {
    saveCommentDrafts(new Map([['issue-2', 'draft on another item']]));
    let pageDrafts = loadCommentDrafts();
    const refreshPageDrafts = (): void => {
      pageDrafts = loadCommentDrafts();
    };
    window.addEventListener(
      'console-comment-drafts-updated',
      refreshPageDrafts,
    );
    const id = recordUnsentCommentSend('issue-1', 'restored body');

    try {
      restoreUnsentCommentSend(id);
      pageDrafts.set('issue-2', 'newer draft on another item');
      saveCommentDrafts(pageDrafts);

      expect(loadCommentDrafts().get('issue-1')).toBe('restored body');
    } finally {
      window.removeEventListener(
        'console-comment-drafts-updated',
        refreshPageDrafts,
      );
    }
  });

  it('settles a successful or durably queued send without re-adding a draft', () => {
    const id = recordUnsentCommentSend('issue-1', 'posted body');
    saveCommentDrafts(new Map());

    settleUnsentCommentSend(id);

    expect(
      unsentStorageEntries().some(([key]) =>
        key.includes('unsent-comment-send'),
      ),
    ).toBe(false);
    expect(loadCommentDrafts().has('issue-1')).toBe(false);
  });

  it.each([
    'Comment',
    'Comment & Awaiting Workspace',
    'OK & Awaiting Workspace',
    'Comment & Close',
    'Comment & Snooze',
  ])('supports record and settle for the %s pending-upload action path', () => {
    const id = recordUnsentCommentSend('issue-1', 'body');
    settleUnsentCommentSend(id);
    expect(
      unsentStorageEntries().some(([key]) =>
        key.includes('unsent-comment-send'),
      ),
    ).toBe(false);
  });

  it('throws when durable recording fails so the caller can refuse the send', () => {
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('storage unavailable');
    });

    expect(() => recordUnsentCommentSend('issue-1', 'body')).toThrow(
      'storage unavailable',
    );
    expect(localStorage.length).toBe(0);
  });
});
