import 'fake-indexeddb/auto';

import { setImmediate as realSetImmediate } from 'node:timers';
import { act, renderHook } from '@testing-library/react';
import {
  loadPersistedConsoleActions,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from './consoleActionDelivery';
import {
  type ConsoleQueuedAction,
  useConsoleActionQueue,
} from './useConsoleActionQueue';

if (typeof globalThis.structuredClone === 'undefined') {
  Object.defineProperty(globalThis, 'structuredClone', {
    value: <T>(value: T): T => value,
    configurable: true,
  });
}

const COMMENT_PAYLOAD = {
  itemUrl: 'https://github.com/o/r/issues/866',
  projectItemId: 'PVTI_2',
  itemNumber: 866,
  itemTitle: null,
  repo: 'o/r',
  nameWithOwner: 'o/r',
  isPr: false,
  apiPath: '/api/comment',
  requestBody: {
    pjcode: 'acme',
    url: 'https://github.com/o/r/issues/866',
    body: 'Checked during the flight.',
  },
};

const settle = async (): Promise<void> => {
  await act(async () => {
    for (let round = 0; round < 10; round += 1) {
      await whenPersistedWritesSettled();
      await new Promise<void>((resolve) => {
        realSetImmediate(resolve);
      });
    }
  });
};

describe('useConsoleActionQueue offline commit hold', () => {
  let originalOnlineDescriptor: PropertyDescriptor | undefined;

  beforeEach(async () => {
    jest.useFakeTimers();
    localStorage.clear();
    originalOnlineDescriptor = Object.getOwnPropertyDescriptor(
      navigator,
      'onLine',
    );
    setPersistedConsoleActionsForStory([]);
    await whenPersistedWritesSettled();
  });

  afterEach(() => {
    jest.useRealTimers();
    localStorage.clear();
    if (originalOnlineDescriptor) {
      Object.defineProperty(navigator, 'onLine', originalOnlineDescriptor);
    } else {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: true,
      });
    }
  });

  it.each([
    {
      name: 'holds a queued action without committing while the browser reports offline',
      online: false,
      expectedCommitCalls: 0,
      expectedStored: true,
      withOfflinePayload: true,
    },
    {
      name: 'commits a queued action while the browser reports online',
      online: true,
      expectedCommitCalls: 1,
      expectedStored: false,
      withOfflinePayload: true,
    },
    {
      name: 'holds a composer action without a network attempt while the browser reports offline',
      online: false,
      expectedCommitCalls: 0,
      expectedStored: false,
      withOfflinePayload: false,
    },
    {
      name: 'commits a composer action while the browser reports online',
      online: true,
      expectedCommitCalls: 1,
      expectedStored: false,
      withOfflinePayload: false,
    },
  ])(
    '$name',
    async ({
      online,
      expectedCommitCalls,
      expectedStored,
      withOfflinePayload,
    }) => {
      Object.defineProperty(navigator, 'onLine', {
        configurable: true,
        value: online,
      });
      const commit = jest.fn(async (_sentStepCount: number) => undefined);
      const action: ConsoleQueuedAction = {
        message: 'Confirmed & Close',
        color: 'green',
        commit,
        advance: jest.fn(),
        ...(withOfflinePayload
          ? { offline: [COMMENT_PAYLOAD] }
          : {
              composerDraft: {
                projectItemId: 'PVTI_2',
                body: 'Checked during the flight.',
              },
            }),
      };
      const { result, unmount } = renderHook(() => useConsoleActionQueue());

      act(() => {
        result.current.enqueue(action);
      });
      act(() => {
        jest.advanceTimersByTime(5200);
      });
      await settle();
      unmount();

      expect(commit).toHaveBeenCalledTimes(expectedCommitCalls);
      const persisted = loadPersistedConsoleActions();
      expect(persisted).toHaveLength(expectedStored ? 1 : 0);
      if (expectedStored) {
        expect(persisted[0]).toEqual(
          expect.objectContaining({
            id: expect.any(String),
            apiPath: '/api/comment',
          }),
        );
        expect(persisted[0]).not.toEqual(
          expect.objectContaining({ failedReason: expect.anything() }),
        );
      }
    },
  );
});
