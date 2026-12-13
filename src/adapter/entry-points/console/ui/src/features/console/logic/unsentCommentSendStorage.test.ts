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

const setNavigatorLocks = (locks: unknown): (() => void) => {
  const previousDescriptor = Object.getOwnPropertyDescriptor(
    navigator,
    'locks',
  );
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: locks,
  });
  return () => {
    if (previousDescriptor === undefined) {
      Reflect.deleteProperty(navigator, 'locks');
      return;
    }
    Object.defineProperty(navigator, 'locks', previousDescriptor);
  };
};

const rewriteOwnerId = (ownerId: string): void => {
  const key = unsentStorageKey();
  const entries = JSON.parse(localStorage.getItem(key) ?? '[]') as Array<
    Record<string, string>
  >;
  localStorage.setItem(
    key,
    JSON.stringify(entries.map((entry) => ({ ...entry, ownerId }))),
  );
};

describe('unsent comment send storage', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
    Reflect.deleteProperty(navigator, 'locks');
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

  it('recovers unfinished sends into drafts without reposting and removes upload placeholders', async () => {
    const id = recordUnsentCommentSend(
      'issue-1',
      'Keep this text\n\n![uploading screenshot.png]()',
    );
    rewriteOwnerId('reloaded-page-owner');

    await recoverUnsentCommentSends();

    expect(loadCommentDrafts().get('issue-1')).toBe('Keep this text');
    expect(restoreUnsentCommentSend(id)).toBeNull();
    expect(
      unsentStorageEntries().some(([key]) =>
        key.includes('unsent-comment-send'),
      ),
    ).toBe(false);
  });

  it('uses the draft storage placeholder cleanup semantics during recovery', async () => {
    const body =
      ' Keep this text \n\n![uploading screenshot.png]()\n\nKeep this ending ';
    recordUnsentCommentSend('issue-1', body);
    rewriteOwnerId('reloaded-page-owner');

    await recoverUnsentCommentSends();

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

  it('leaves a live owner record untouched while its Web Lock is held', async () => {
    const id = recordUnsentCommentSend('issue-1', 'live body');
    const key = unsentStorageKey();
    const entry = JSON.parse(localStorage.getItem(key) ?? '[]')[0] as {
      ownerId: string;
    };
    const request = jest.fn((_name: string, callback: () => Promise<never>) => {
      void callback();
      return Promise.resolve();
    });
    const restoreLocks = setNavigatorLocks({
      request,
      query: jest.fn(async () => ({
        held: [{ name: `console-unsent-owner-${entry.ownerId}` }],
      })),
    });

    try {
      await recoverUnsentCommentSends();

      expect(request).toHaveBeenCalledWith(
        `console-unsent-owner-${entry.ownerId}`,
        expect.any(Function),
      );
      expect(JSON.parse(localStorage.getItem(key) ?? '[]')).toEqual([
        expect.objectContaining({ id, ownerId: entry.ownerId }),
      ]);
      expect(loadCommentDrafts().has('issue-1')).toBe(false);
    } finally {
      restoreLocks();
    }
  });

  it('recovers a record whose owner lock is no longer held exactly once', async () => {
    const id = recordUnsentCommentSend('issue-1', 'dead body');
    expect(
      JSON.parse(localStorage.getItem(unsentStorageKey()) ?? '[]')[0],
    ).toEqual(expect.objectContaining({ ownerId: expect.any(String) }));
    rewriteOwnerId('dead-owner');
    const query = jest.fn(async () => ({ held: [] }));
    const restoreLocks = setNavigatorLocks({
      query,
    });

    try {
      await recoverUnsentCommentSends();
      await recoverUnsentCommentSends();

      expect(query).toHaveBeenCalled();
      expect(loadCommentDrafts().get('issue-1')).toBe('dead body');
      expect(restoreUnsentCommentSend(id)).toBeNull();
      expect(
        unsentStorageEntries().some(([key]) =>
          key.includes('unsent-comment-send'),
        ),
      ).toBe(false);
    } finally {
      restoreLocks();
    }
  });

  it('recovers another page load when Web Locks are unavailable', async () => {
    const id = recordUnsentCommentSend('issue-1', 'other page body');
    expect(
      JSON.parse(localStorage.getItem(unsentStorageKey()) ?? '[]')[0],
    ).toEqual(expect.objectContaining({ ownerId: expect.any(String) }));
    rewriteOwnerId('other-page-owner');
    const restoreLocks = setNavigatorLocks(undefined);

    try {
      await recoverUnsentCommentSends();

      expect(loadCommentDrafts().get('issue-1')).toBe('other page body');
      expect(restoreUnsentCommentSend(id)).toBeNull();
    } finally {
      restoreLocks();
    }
  });

  it('does not recover the current page load record without Web Locks', async () => {
    const id = recordUnsentCommentSend('issue-1', 'current page body');
    const restoreLocks = setNavigatorLocks(undefined);

    try {
      await recoverUnsentCommentSends();

      expect(loadCommentDrafts().has('issue-1')).toBe(false);
      expect(restoreUnsentCommentSend(id)).toBe('current page body');
    } finally {
      restoreLocks();
    }
  });

  it('refreshes the page draft map after asynchronous recovery', async () => {
    saveCommentDrafts(new Map([['issue-2', 'draft on another item']]));
    let pageDrafts = loadCommentDrafts();
    const refreshPageDrafts = (): void => {
      pageDrafts = loadCommentDrafts();
    };
    window.addEventListener(
      'console-comment-drafts-updated',
      refreshPageDrafts,
    );
    recordUnsentCommentSend('issue-1', 'restored after async recovery');
    rewriteOwnerId('reloaded-page-owner');
    const restoreLocks = setNavigatorLocks({
      query: jest.fn(async () => ({ held: [] })),
    });

    try {
      await recoverUnsentCommentSends();
      pageDrafts.set('issue-2', 'newer draft on another item');
      saveCommentDrafts(pageDrafts);

      expect(loadCommentDrafts().get('issue-1')).toBe(
        'restored after async recovery',
      );
    } finally {
      restoreLocks();
      window.removeEventListener(
        'console-comment-drafts-updated',
        refreshPageDrafts,
      );
    }
  });
});
