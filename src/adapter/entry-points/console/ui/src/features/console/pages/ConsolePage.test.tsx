import { setImmediate as realSetImmediate } from 'node:timers';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { IssueCreateParams } from '../components/layout/IssueCreateModalDialog';
import {
  deliverPersistedConsoleAction,
  flushPersistedConsoleActions,
  loadPersistedConsoleActions,
  releasePersistedConsoleActions,
  replacePersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import type { ConsoleOfflineQueuedAction } from '../hooks/useConsoleActionQueue';
import { CONSOLE_TAB_REFRESH_INTERVAL_MS } from '../hooks/useConsoleTabData';
import * as consoleApi from '../lib/consoleApi';
import { writeStoredConsoleLists } from '../lib/consoleDeviceStore';
import * as consoleItemDetailPrefetch from '../lib/consoleItemDetailPrefetch';
import type { ConsoleStoredTab } from '../lib/consoleListSync';
import {
  CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
  consoleOpenedItemMediaPreviewBeforeBundle,
} from '../lib/consoleOpenedItemMediaPreview';
import { consoleReloadGate } from '../lib/consoleReloadGate';
import { CREATE_ISSUE_MAX_ATTEMPTS } from '../lib/createIssueWithRetry';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import { colorFromEnum } from '../logic/colors';
import { publishConsoleCreateTaskDelivered } from '../logic/consoleCreateTaskDelivered';
import { overlayStorageKey, writeOverlayEntry } from '../logic/overlay';
import { CONSOLE_TABS } from '../logic/types';
import {
  type AttachmentSubmissionProgress,
  attachmentSubmissionParamsChanged,
  ConsolePage,
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';

jest.mock(
  '../logic/unsentCommentSendStorage',
  () => ({
    recoverUnsentCommentSends: jest.fn(),
  }),
  { virtual: true },
);

const unsentCommentSendStorage = jest.requireMock(
  '../logic/unsentCommentSendStorage',
) as { recoverUnsentCommentSends: jest.Mock };

const readDurableSubmits = async (): Promise<Record<string, unknown>[]> => {
  await whenPersistedWritesSettled();
  return durableSubmitQueueStore.listActions();
};

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
  }
};

const hasUrlToken = (text: string, url: string): boolean =>
  text.split(/\s+/).includes(url);

const createUploadTestFile = (name: string): File => {
  const file = new File(['content'], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: async (): Promise<ArrayBuffer> => new ArrayBuffer(0),
  });
  return file;
};

const tabBar = (): HTMLElement => {
  const nav = document.querySelector('nav.console-tabbar');
  if (nav === null) {
    throw new Error('console tab bar not found');
  }
  return nav as HTMLElement;
};

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

const listPayload = (tab: string) => ({
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions:
    tab === 'prs'
      ? [
          { id: 'ag1', name: 'developer', color: 'GRAY' },
          { id: 'ag2', name: 'pr-reviewer', color: 'GRAY' },
        ]
      : [],
  storyOptions: [{ id: 'st1', name: 'TDPM Console port', color: 'BLUE' }],
  storyColors: { 'TDPM Console port': { color: 'BLUE' } },
  stories: [
    {
      storyName: 'TDPM Console port',
      storyOptionId: 'st1',
      color: 'BLUE',
      openItemCount: 1,
      storyViewUrl: null,
    },
  ],
  items:
    tab === 'prs'
      ? [
          {
            number: 851,
            title: 'Add serveConsole subcommand',
            url: 'https://github.com/o/r/pull/851',
            repo: 'o/r',
            nameWithOwner: 'o/r',
            projectItemId: 'PVTI_1',
            itemId: 'PVTI_1',
            isPr: true,
            relatedOpenPullRequestUrls: [],
            story: 'TDPM Console port',
            status: 'Awaiting Owner',
            agent: 'developer',
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: [],
            createdAt: '2026-06-17T00:00:00.000Z',
          },
        ]
      : tab === 'todo-by-human'
        ? [
            {
              number: 866,
              title: 'Notify finished issue preparation',
              url: 'https://github.com/o/r/issues/866',
              repo: 'o/r',
              nameWithOwner: 'o/r',
              projectItemId: 'PVTI_2',
              itemId: 'PVTI_2',
              isPr: false,
              relatedOpenPullRequestUrls: [],
              story: 'TDPM Console port',
              status: 'Todo by human',
              nextActionDate: null,
              nextActionHour: null,
              dependedIssueUrls: [],
              labels: [],
              createdAt: '2026-06-18T00:00:00.000Z',
            },
          ]
        : [],
});

describe('ConsolePage queued story writes', () => {
  const storyListPayload = {
    ...listPayload('stories'),
    defaultNameWithOwner: 'o/r',
    storyOptions: [
      { id: 'st-red', name: 'Red story', color: 'RED' },
      { id: 'st-blue', name: 'Blue story', color: 'BLUE' },
    ],
    storyColors: {
      'Red story': { color: 'RED' },
      'Blue story': { color: 'BLUE' },
    },
    stories: [
      {
        storyName: 'Red story',
        storyOptionId: 'st-red',
        color: 'RED',
        description: 'Red description',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Blue story',
        storyOptionId: 'st-blue',
        color: 'BLUE',
        description: 'Blue description',
        openItemCount: 0,
        storyViewUrl: null,
      },
    ],
  };
  const installStoryWriteFetch = (
    postResponse: Response = {
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response,
  ): jest.Mock => {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'stories'
              ? storyListPayload
              : listPayload(listMatch[1]),
        } as Response;
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        } as Response;
      }
      if (init?.method === 'POST') {
        return postResponse;
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      } as Response;
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const renderStories = async (): Promise<ReturnType<typeof render>> => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Sort by color' }),
      ).toBeInTheDocument();
    });
    return view;
  };

  const storyWriteActions = [
    {
      name: 'reorder',
      invoke: (view: ReturnType<typeof render>) =>
        fireEvent.click(view.getAllByRole('button', { name: 'Move down' })[0]),
    },
    {
      name: 'sort by color',
      invoke: (view: ReturnType<typeof render>) =>
        fireEvent.click(view.getByRole('button', { name: 'Sort by color' })),
    },
    {
      name: 'add',
      invoke: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByRole('button', { name: 'Add story' }));
        fireEvent.change(
          view
            .getByRole('dialog')
            .querySelector('.console-modal-input') as HTMLInputElement,
          {
            target: { value: 'New story' },
          },
        );
        fireEvent.click(
          view
            .getByRole('dialog')
            .querySelector('button[type="submit"]') as HTMLButtonElement,
        );
      },
    },
    {
      name: 'change color',
      invoke: (view: ReturnType<typeof render>) => {
        fireEvent.click(
          view.getAllByRole('button', { name: 'More options' })[0],
        );
        fireEvent.click(view.getByRole('menuitem', { name: 'Change color' }));
        fireEvent.click(view.getByRole('button', { name: 'GREEN' }));
      },
    },
    {
      name: 'delete',
      invoke: (view: ReturnType<typeof render>) => {
        fireEvent.click(
          view.getAllByRole('button', { name: 'More options' })[0],
        );
        fireEvent.click(view.getByRole('menuitem', { name: 'Delete story' }));
        fireEvent.click(view.getByRole('button', { name: 'Keep child tasks' }));
      },
    },
    {
      name: 'rename',
      invoke: (view: ReturnType<typeof render>) => {
        fireEvent.click(
          view.getAllByRole('button', { name: 'More options' })[0],
        );
        fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
        const dialog = view.getByRole('dialog', { name: 'Rename story' });
        fireEvent.change(
          dialog.querySelector('.console-modal-input') as HTMLInputElement,
          {
            target: { value: 'Renamed story' },
          },
        );
        fireEvent.click(view.getByRole('button', { name: 'Rename' }));
      },
    },
    {
      name: 'update description',
      invoke: (view: ReturnType<typeof render>) => {
        fireEvent.click(
          view.getAllByRole('button', { name: 'More options' })[0],
        );
        fireEvent.click(
          view.getByRole('menuitem', { name: 'Edit description' }),
        );
        fireEvent.change(view.getByPlaceholderText('Story description'), {
          target: { value: 'Updated description' },
        });
        fireEvent.click(view.getByRole('button', { name: 'Save' }));
      },
    },
  ];

  it.each(storyWriteActions)(
    'does not send any $name story write before the undo window expires',
    async ({ invoke }) => {
      jest.useFakeTimers();
      try {
        const fetchMock = installStoryWriteFetch();
        const view = await renderStories();
        invoke(view);
        await act(async () => {
          await Promise.resolve();
        });
        expect(
          fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
        ).toHaveLength(0);
        view.unmount();
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it.each([
    {
      name: 'reorder',
      invoke: storyWriteActions[0].invoke,
      apiPath: '/api/reorderstory',
      requestBody: {
        pjcode: 'acme',
        storyOptionId: 'st-red',
        direction: 'down',
      },
    },
    {
      name: 'sort by color',
      invoke: storyWriteActions[1].invoke,
      apiPath: '/api/sortstoriesbycolor',
      requestBody: { pjcode: 'acme' },
    },
    {
      name: 'add',
      invoke: storyWriteActions[2].invoke,
      apiPath: '/api/addstory',
      requestBody: { pjcode: 'acme', storyName: 'New story', color: 'RED' },
    },
    {
      name: 'change color',
      invoke: storyWriteActions[3].invoke,
      apiPath: '/api/storycolor',
      requestBody: {
        pjcode: 'acme',
        storyOptionId: 'st-red',
        newColor: 'GREEN',
        nameWithOwner: 'o/r',
      },
    },
    {
      name: 'delete',
      invoke: storyWriteActions[4].invoke,
      apiPath: '/api/deletestory',
      requestBody: { pjcode: 'acme', storyOptionId: 'st-red' },
    },
    {
      name: 'rename',
      invoke: storyWriteActions[5].invoke,
      apiPath: '/api/renamestory',
      requestBody: {
        pjcode: 'acme',
        storyOptionId: 'st-red',
        newName: 'Renamed story',
      },
    },
    {
      name: 'update description',
      invoke: storyWriteActions[6].invoke,
      apiPath: '/api/storydescription',
      requestBody: {
        pjcode: 'acme',
        storyOptionId: 'st-red',
        description: 'Updated description',
      },
    },
  ])(
    'holds and replays $name with the live request contract while offline',
    async ({ invoke, apiPath, requestBody }) => {
      const fetchMock = installStoryWriteFetch();
      jest.useFakeTimers();
      let view: ReturnType<typeof render> | undefined;
      try {
        view = await renderStories();
        global.fetch = jest.fn(async () => {
          throw new TypeError('offline');
        }) as unknown as typeof fetch;
        invoke(view);

        await act(async () => {
          await whenPersistedWritesSettled();
        });
        await act(async () => {
          jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
          await Promise.resolve();
          await Promise.resolve();
        });
        await waitFor(() =>
          expect(
            (global.fetch as jest.Mock).mock.calls.filter(
              ([url, init]) => url === apiPath && init?.method === 'POST',
            ),
          ).toHaveLength(1),
        );
        const held = (await readDurableSubmits())[0];
        expect(held).toEqual(
          expect.objectContaining({
            apiPath,
            requestBody: expect.objectContaining(requestBody),
            message: expect.any(String),
            color: expect.any(String),
            enqueuedAt: expect.any(Number),
            actionId: expect.any(String),
          }),
        );

        global.fetch = fetchMock as unknown as typeof fetch;
        await flushPersistedConsoleActions();
        expect(await readDurableSubmits()).toHaveLength(0);
        const replay = fetchMock.mock.calls.find(
          ([url, init]) => url === apiPath && init?.method === 'POST',
        );
        expect(replay).toBeDefined();
        expect(JSON.parse(String(replay?.[1]?.body))).toEqual(
          expect.objectContaining(held.requestBody as object),
        );
      } finally {
        view?.unmount();
        await replacePersistedConsoleActionsForStory([]);
        jest.useRealTimers();
      }
    },
  );

  it('reloads stories when an applied story write loses its response', async () => {
    jest.useFakeTimers();
    try {
      let serverStories = storyListPayload.stories;
      const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ...storyListPayload, stories: serverStories }),
          } as Response;
        }
        if (init?.method === 'POST') {
          serverStories = [
            {
              ...storyListPayload.stories[0],
              storyName: 'Server renamed story',
            },
            storyListPayload.stories[1],
          ];
          throw new Error('response lost after server applied the write');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const view = await renderStories();
      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
      const dialog = view.getByRole('dialog', { name: 'Rename story' });
      fireEvent.change(
        dialog.querySelector('.console-modal-input') as HTMLInputElement,
        {
          target: { value: 'Server renamed story' },
        },
      );
      fireEvent.click(view.getByRole('button', { name: 'Rename' }));
      await act(async () => {
        await whenPersistedWritesSettled();
      });
      await act(async () => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(view.getByText(/Server renamed story/)).toBeInTheDocument(),
      );
      expect(
        fetchMock.mock.calls.filter(([url]) => /list\.json/.test(url)).length,
      ).toBeGreaterThan(1);
    } finally {
      await replacePersistedConsoleActionsForStory([]);
      jest.useRealTimers();
    }
  });

  it('does not report a successful story write as failed when the refresh fails', async () => {
    jest.useFakeTimers();
    const consoleError = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    const consoleWarn = jest
      .spyOn(console, 'warn')
      .mockImplementation(() => undefined);
    try {
      let storyReads = 0;
      const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        if (/list\.json/.test(url)) {
          storyReads += 1;
          if (storyReads > 1)
            throw new Error('refresh failed after successful write');
          return {
            ok: true,
            status: 200,
            json: async () => storyListPayload,
          } as Response;
        }
        if (init?.method === 'POST') {
          return { ok: true, status: 200, json: async () => ({}) } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const view = await renderStories();
      fireEvent.click(view.getByRole('button', { name: 'Sort by color' }));
      await act(async () => {
        await whenPersistedWritesSettled();
      });
      await act(async () => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(storyReads).toBeGreaterThan(1));
      expect(
        fetchMock.mock.calls.filter(([url]) =>
          /\/stories\/list\.json/.test(url),
        ),
      ).toHaveLength(2);
      expect(view.queryByText(/^Operation failed:/)).toBeNull();
      const refreshFailureWasLogged = [
        ...consoleError.mock.calls,
        ...consoleWarn.mock.calls,
      ].some((argumentsList) =>
        argumentsList.some((argument) =>
          String(argument).includes('refresh failed after successful write'),
        ),
      );
      expect(refreshFailureWasLogged).toBe(true);
    } finally {
      consoleError.mockRestore();
      consoleWarn.mockRestore();
      await replacePersistedConsoleActionsForStory([]);
      jest.useRealTimers();
    }
  });

  it('keeps story controls enabled and closes story write dialogs immediately', async () => {
    jest.useFakeTimers();
    const resolvePostResponseRef: { current: (() => void) | null } = {
      current: null,
    };
    try {
      installStoryWriteFetch(
        new Promise<Response>((resolve) => {
          resolvePostResponseRef.current = () =>
            resolve({
              ok: true,
              status: 200,
              json: async () => ({}),
            } as Response);
        }) as unknown as Response,
      );
      const view = await renderStories();
      fireEvent.click(view.getByRole('button', { name: 'Add story' }));
      const dialog = view.getByRole('dialog');
      fireEvent.change(
        dialog.querySelector('.console-modal-input') as HTMLInputElement,
        {
          target: { value: 'New story' },
        },
      );
      await act(async () => {
        fireEvent.click(
          dialog.querySelector('button[type="submit"]') as HTMLButtonElement,
        );
        await Promise.resolve();
      });
      expect(view.queryByRole('dialog', { name: 'Add story' })).toBeNull();
      expect(view.getByRole('button', { name: 'Sort by color' })).toBeEnabled();
      expect(
        view.getAllByRole('button', { name: 'Move down' })[0],
      ).toBeEnabled();
    } finally {
      resolvePostResponseRef.current?.();
      await flushPersistedConsoleActions();
      jest.useRealTimers();
    }
  });

  it('undo restores the optimistic story change without sending a POST', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installStoryWriteFetch();
      const view = await renderStories();
      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
      const dialog = view.getByRole('dialog', { name: 'Rename story' });
      fireEvent.change(
        dialog.querySelector('.console-modal-input') as HTMLInputElement,
        {
          target: { value: 'Renamed story' },
        },
      );
      fireEvent.click(view.getByRole('button', { name: 'Rename' }));
      expect(view.getByText('Renamed story')).toBeInTheDocument();
      fireEvent.click(view.getByRole('button', { name: 'Undo' }));
      expect(view.getByText('Red story')).toBeInTheDocument();
      expect(view.queryByText('Renamed story')).toBeNull();
      expect(
        fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
      ).toHaveLength(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('restores a failed story write and shows the queued operation error', async () => {
    jest.useFakeTimers();
    try {
      installStoryWriteFetch({
        ok: false,
        status: 500,
        json: async () => ({ error: 'story write failed' }),
      } as Response);
      const view = await renderStories();
      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
      const dialog = view.getByRole('dialog', { name: 'Rename story' });
      fireEvent.change(
        dialog.querySelector('.console-modal-input') as HTMLInputElement,
        {
          target: { value: 'Renamed story' },
        },
      );
      fireEvent.click(view.getByRole('button', { name: 'Rename' }));
      await whenPersistedWritesSettled();
      await Promise.resolve();
      await Promise.resolve();
      await act(async () => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await whenPersistedWritesSettled();
      await waitFor(() =>
        expect(view.getByText(/^Operation failed:/)).toBeInTheDocument(),
      );
      expect(view.getByText('Red story')).toBeInTheDocument();
      expect(view.queryByText('Renamed story')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends two story writes sequentially while keeping the later optimistic change visible', async () => {
    jest.useFakeTimers();
    try {
      const postResponses: (() => void)[] = [];
      const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () =>
              listMatch[1] === 'stories'
                ? storyListPayload
                : listPayload(listMatch[1]),
          } as Response;
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          } as Response;
        }
        if (init?.method === 'POST') {
          await new Promise<void>((resolve) => postResponses.push(resolve));
          return {
            ok: true,
            status: 200,
            json: async () => ({}),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        } as Response;
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const view = await renderStories();

      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
      const renameDialog = view.getByRole('dialog', { name: 'Rename story' });
      fireEvent.change(
        renameDialog.querySelector('.console-modal-input') as HTMLInputElement,
        { target: { value: 'Renamed story' } },
      );
      fireEvent.click(view.getByRole('button', { name: 'Rename' }));
      expect(view.getByText('Renamed story')).toBeInTheDocument();

      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Edit description' }));
      fireEvent.change(view.getByPlaceholderText('Story description'), {
        target: { value: 'Later description' },
      });
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      expect(view.getByText('Renamed story')).toBeInTheDocument();

      await act(async () => {
        await settlePersistence();
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
        await Promise.resolve();
      });
      await waitFor(() => expect(postResponses).toHaveLength(1));
      expect(
        fetchMock.mock.calls.filter(
          ([, request]) => request?.method === 'POST',
        ),
      ).toHaveLength(1);

      await act(async () => {
        postResponses[0]();
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => expect(postResponses).toHaveLength(2));
      expect(view.getByText('Later description')).toBeInTheDocument();
      await act(async () => {
        postResponses[1]();
        await settlePersistence();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('restores the original description after undoing a later edit following a color response without descriptions', async () => {
    jest.useFakeTimers();
    try {
      let releaseColor: () => void = () => undefined;
      let releaseDescription: () => void = () => undefined;
      const fetchMock = jest.fn(
        async (url: string, init?: RequestInit): Promise<Response> => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            return {
              ok: true,
              status: 200,
              json: async () =>
                listMatch[1] === 'stories'
                  ? storyListPayload
                  : listPayload(listMatch[1]),
            } as Response;
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            } as Response;
          }
          if (url === '/api/storycolor' && init?.method === 'POST') {
            await new Promise<void>((resolve) => {
              releaseColor = resolve;
            });
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ok: true,
                stories: [
                  {
                    id: 'st-red',
                    name: 'Red story',
                    color: 'GREEN',
                  },
                  {
                    id: 'st-blue',
                    name: 'Blue story',
                    color: 'BLUE',
                  },
                ],
              }),
            } as Response;
          }
          if (url === '/api/storydescription' && init?.method === 'POST') {
            await new Promise<void>((resolve) => {
              releaseDescription = resolve;
            });
            return {
              ok: true,
              status: 200,
              json: async () => ({}),
            } as Response;
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          } as Response;
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;
      const view = await renderStories();

      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Change color' }));
      fireEvent.click(view.getByRole('button', { name: 'GREEN' }));

      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });

      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Edit description' }));
      fireEvent.change(view.getByPlaceholderText('Story description'), {
        target: { value: 'Updated description' },
      });
      fireEvent.click(view.getByRole('button', { name: 'Save' }));

      await act(async () => {
        await jest.advanceTimersByTimeAsync(2100);
      });
      await waitFor(() => {
        expect(
          fetchMock.mock.calls.some(
            ([url, request]) =>
              url === '/api/storycolor' && request?.method === 'POST',
          ),
        ).toBe(true);
      });
      expect(
        fetchMock.mock.calls.filter(
          ([url, request]) =>
            url === '/api/storydescription' && request?.method === 'POST',
        ),
      ).toHaveLength(0);

      await act(async () => {
        releaseColor();
        await jest.advanceTimersByTimeAsync(0);
      });

      const undoButtons = view.getAllByRole('button', { name: 'Undo' });
      fireEvent.click(undoButtons[undoButtons.length - 1]);
      expect(view.getByText('Red description')).toBeInTheDocument();
      expect(view.queryByText('Updated description')).toBeNull();
      await act(async () => {
        releaseDescription();
        await settlePersistence();
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

afterEach(async () => {
  jest.clearAllTimers();
  jest.useRealTimers();
  await whenPersistedWritesSettled();
  releasePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) => action.id),
  );
  await replacePersistedConsoleActionsForStory([]);
  await whenPersistedWritesSettled();
  jest.restoreAllMocks();
  sessionStorage.clear();
});

jest.mock('../lib/attachmentBlobStore', () => {
  const stored = new Map<string, File[]>();
  return {
    attachmentBlobStore: {
      putAttachments: async (actionId: string, files: File[]) => {
        stored.set(actionId, files);
      },
      loadAttachments: async (actionId: string) => stored.get(actionId) ?? [],
      deleteAttachments: async (actionId: string) => {
        stored.delete(actionId);
      },
    },
  };
});

const commitQueuedActionNow = (container: HTMLElement): void => {
  for (const dismissButton of Array.from(
    container.querySelectorAll<HTMLElement>('.console-undo-toast-dismiss'),
  )) {
    fireEvent.click(dismissButton);
  }
};

describe('ConsolePage story-list create recovery', () => {
  it('removes the cached media preview after a loaded route list confirms the opened item is gone', async () => {
    let listResolve: (response: {
      ok: boolean;
      json: () => Promise<Record<string, unknown>>;
    }) => void = () => {
      throw new Error('list load resolver was not initialized');
    };
    const listLoad = new Promise<{
      ok: boolean;
      json: () => Promise<Record<string, unknown>>;
    }>((resolve) => {
      listResolve = resolve;
    });
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null && listMatch[1] === 'prs') return listLoad;
      if (listMatch !== null) {
        return {
          ok: true,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return { ok: true, json: async () => ({ pjcodes: ['acme'] }) };
      }
      return { ok: true, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/prs#item/missing');
    window.localStorage.setItem(
      'preview-records',
      JSON.stringify([
        {
          pageLocation: `${window.location.pathname}${window.location.hash}`,
          viewportWidth: window.innerWidth,
          media: [
            {
              kind: 'image',
              source: '/api/img?url=missing',
              left: 0,
              top: 0,
              width: 10,
              height: 10,
            },
          ],
        },
      ]),
    );
    consoleOpenedItemMediaPreviewBeforeBundle(
      'preview-records',
      CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID,
    );

    render(<ConsolePage />);
    expect(
      document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
    ).not.toBeNull();

    listResolve({
      ok: true,
      json: async () => ({ ...listPayload('prs'), items: [] }),
    });

    await waitFor(() => {
      expect(
        document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
      ).toBeNull();
    });
  });

  it('recovers unsent comment sends before loading comment drafts at startup', () => {
    render(<ConsolePage />);
    expect(
      unsentCommentSendStorage.recoverUnsentCommentSends,
    ).toHaveBeenCalled();
  });
  const createStoryListFetch = (
    createResponse: (attempt: number) => Record<string, unknown>,
    onRequest?: (url: string, body: Record<string, unknown>) => void,
  ): jest.Mock => {
    let createAttempts = 0;
    const fetchMock = jest.fn(
      async (url: string, options?: { body?: string }) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...(tab === 'stories'
                ? listPayload('stories')
                : listPayload(tab)),
              defaultNameWithOwner: 'o/r',
            }),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          const body = JSON.parse(options?.body ?? '{}') as Record<
            string,
            unknown
          >;
          onRequest?.(url, body);
          createAttempts += 1;
          const responseBody = createResponse(createAttempts);
          return {
            ok: responseBody.ok === true,
            status: responseBody.ok === true ? 200 : 500,
            json: async () => responseBody,
          };
        }
        if (url === '/api/upload') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              markdown: '![attachment.png](https://example.com/attachment.png)',
            }),
          };
        }
        if (url === '/api/comment') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              comment: {
                id: 1,
                author: 'bot',
                body: 'attachment',
                createdAt: '2026-06-19T00:00:00.000Z',
              },
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const openStoryCreateDialog = async (): Promise<{
    getByRole: ReturnType<typeof render>['getByRole'];
    getByPlaceholderText: ReturnType<typeof render>['getByPlaceholderText'];
    queryByText: ReturnType<typeof render>['queryByText'];
  }> => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: '+ Add task' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(view.getByRole('button', { name: '+ Add task' }));
    await waitFor(() => {
      expect(
        view.getByRole('dialog', { name: 'Add task to TDPM Console port' }),
      ).toBeInTheDocument();
    });
    return view;
  };

  const openHeaderCreateDialog = async (): Promise<
    ReturnType<typeof render>
  > => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Create new task' }),
      ).toBeEnabled();
    });
    fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(
        view.getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    return view;
  };

  beforeEach(() => {
    localStorage.clear();
  });

  it('retries a story-list create with default backoff after two not-created responses', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Record<string, unknown>[] = [];
      createStoryListFetch(
        (attempt) =>
          attempt <= 2
            ? { ok: false, issueCreated: false, error: 'temporary failure' }
            : {
                ok: true,
                issueUrl: 'https://github.com/example/repo/issues/77',
              },
        (_url, body) => requestBodies.push(body),
      );
      const { getByRole, getByPlaceholderText, queryByText } =
        await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Story-list retry task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(499);
      });
      expect(requestBodies).toHaveLength(1);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1);
      });
      expect(requestBodies).toHaveLength(2);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(1000);
      });
      expect(requestBodies).toHaveLength(3);
      expect(requestBodies[0].actionId).toEqual(expect.any(String));
      expect(requestBodies[1].actionId).toBe(requestBodies[0].actionId);
      expect(
        queryByText('Failed to create the task. Please try again.'),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('tells the owner GitHub could not be reached and that creating again will not make a second issue after automatic retries are exhausted', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = createStoryListFetch(() => ({
        ok: false,
        error: 'Failed to create the task. Please try again.',
        listingUnavailable: true,
      }));
      const { getByRole, getByPlaceholderText } = await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Listing unavailable task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      const createIssueCalls = fetchMock.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls).toHaveLength(CREATE_ISSUE_MAX_ATTEMPTS);
      const text = document.body.textContent ?? '';
      expect(text).toMatch(/GitHub/);
      expect(text).toMatch(/could not be reached/i);
      expect(text).toMatch(/second issue/i);
      expect(text).toMatch(/same title and settings/i);
      expect(text).not.toMatch(/may already exist/i);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the may-already-exist wording for a plain HTTP 500 without the listing-unavailable marker', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = createStoryListFetch(() => ({
        ok: false,
        error: 'Failed to create the task. Please try again.',
      }));
      const { getByRole, getByPlaceholderText } = await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Plain server error task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      const createIssueCalls = fetchMock.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls).toHaveLength(CREATE_ISSUE_MAX_ATTEMPTS);
      const text = document.body.textContent ?? '';
      expect(text).toMatch(/may already exist/i);
      expect(text).not.toMatch(/could not be reached/i);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the issue URL and incomplete step without reporting task creation failure', async () => {
    jest.useFakeTimers();
    try {
      createStoryListFetch(() => ({
        ok: false,
        issueCreated: true,
        issueUrl: 'https://github.com/example/repo/issues/77',
        failedStep: 'updateStory',
        error: 'story update failed',
      }));
      const { getByRole, getByLabelText, queryByText } =
        await openHeaderCreateDialog();
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'Incomplete story task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(1000);
          for (let j = 0; j < 20; j += 1) await Promise.resolve();
        });
      }
      expect(document.body.textContent).toContain(
        'https://github.com/example/repo/issues/77',
      );
      expect(document.body.textContent).toContain('updateStory');
      expect(
        queryByText('Failed to create the task. Please try again.'),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('resumes an incomplete post-creation step with the same actionId and shows no failure when the resume completes', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Record<string, unknown>[] = [];
      createStoryListFetch(
        (attempt) =>
          attempt === 1
            ? {
                ok: false,
                issueCreated: true,
                issueUrl: 'https://github.com/example/repo/issues/77',
                failedStep: 'updateStory',
                error: 'story update failed',
              }
            : {
                ok: true,
                issueUrl: 'https://github.com/example/repo/issues/77',
              },
        (_url, body) => requestBodies.push(body),
      );
      const { getByRole, getByPlaceholderText, queryByText } =
        await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Resumed story-list task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(2500);
      });
      expect(requestBodies).toHaveLength(2);
      expect(requestBodies[0].actionId).toEqual(expect.any(String));
      expect(requestBodies[1].actionId).toBe(requestBodies[0].actionId);
      expect(
        queryByText('Failed to create the task. Please try again.'),
      ).toBeNull();
      expect(document.body.textContent).not.toContain('updateStory');
    } finally {
      jest.useRealTimers();
    }
  });

  it('resumes an incomplete placement with the same actionId and shows no created notice', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Record<string, unknown>[] = [];
      createStoryListFetch(
        () => ({
          ok: false,
          issueCreated: true,
          issueUrl: 'https://github.com/example/repo/issues/77',
          failedStep: 'updateStory',
          error: 'story update failed',
        }),
        (_url, body) => requestBodies.push(body),
      );
      const { getByRole, getByPlaceholderText } = await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Incomplete placement task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });
      expect(document.querySelector('.console-create-issue-notice')).toBeNull();
      const firstActionId = requestBodies[0].actionId;
      const requestsAfterFirstSubmit = requestBodies.length;

      fireEvent.click(getByRole('button', { name: '+ Add task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Add task to TDPM Console port' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Incomplete placement task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });
      expect(requestBodies.length).toBeGreaterThan(requestsAfterFirstSubmit);
      expect(requestBodies[requestsAfterFirstSubmit].actionId).toBe(
        firstActionId,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('reuses the actionId when resubmitting the unchanged story-list dialog after an unknown failure', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Record<string, unknown>[] = [];
      createStoryListFetch(
        () => ({ ok: false, error: 'unknown creation state' }),
        (_url, body) => requestBodies.push(body),
      );
      const { getByRole, getByPlaceholderText } = await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Unknown story-list task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(1000);
          for (let j = 0; j < 12; j += 1) await Promise.resolve();
        });
      }
      fireEvent.click(getByRole('button', { name: 'Create' }));
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(1000);
          for (let j = 0; j < 12; j += 1) await Promise.resolve();
        });
      }

      expect(requestBodies).toHaveLength(6);
      expect(
        requestBodies.every(
          (requestBody) => requestBody.actionId === requestBodies[0].actionId,
        ),
      ).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });

  it('starts a new actionId when the story-list title changes before resubmission', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Record<string, unknown>[] = [];
      createStoryListFetch(
        () => ({ ok: false, error: 'unknown creation state' }),
        (_url, body) => requestBodies.push(body),
      );
      const { getByRole, getByPlaceholderText } = await openStoryCreateDialog();
      const titleInput = getByPlaceholderText('Issue title');
      fireEvent.change(titleInput, {
        target: { value: 'Original story-list task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(1000);
          for (let j = 0; j < 12; j += 1) await Promise.resolve();
        });
      }
      fireEvent.change(titleInput, {
        target: { value: 'Changed story-list task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      for (let i = 0; i < 8; i += 1) {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(1000);
          for (let j = 0; j < 12; j += 1) await Promise.resolve();
        });
      }

      expect(requestBodies).toHaveLength(6);
      expect(requestBodies[3].actionId).not.toBe(requestBodies[0].actionId);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reuses the actionId when the owner closes and reopens the dialog after the listing-unavailable notice, and uses a new actionId once the title changes', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Record<string, unknown>[] = [];
      createStoryListFetch(
        () => ({
          ok: false,
          error: 'Failed to create the task. Please try again.',
          listingUnavailable: true,
        }),
        (_url, body) => requestBodies.push(body),
      );
      const { getByRole, getByPlaceholderText } = await openStoryCreateDialog();
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Reopened listing task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });
      expect(document.body.textContent ?? '').toMatch(/could not be reached/i);
      const firstActionId = requestBodies[0].actionId;
      const requestsAfterFirstSubmit = requestBodies.length;

      fireEvent.click(getByRole('button', { name: 'Cancel' }));
      fireEvent.click(getByRole('button', { name: '+ Add task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Add task to TDPM Console port' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Reopened listing task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(requestBodies.length).toBeGreaterThan(requestsAfterFirstSubmit);
      expect(requestBodies[requestsAfterFirstSubmit].actionId).toBe(
        firstActionId,
      );
      const requestsAfterSecondSubmit = requestBodies.length;

      fireEvent.click(getByRole('button', { name: 'Cancel' }));
      fireEvent.click(getByRole('button', { name: '+ Add task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Add task to TDPM Console port' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByPlaceholderText('Issue title'), {
        target: { value: 'Changed reopened task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(requestBodies.length).toBeGreaterThan(requestsAfterSecondSubmit);
      expect(requestBodies[requestsAfterSecondSubmit].actionId).not.toBe(
        firstActionId,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('uploads attachments to an incompletely created issue and names the failed project step', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = createStoryListFetch(() => ({
        ok: false,
        issueCreated: true,
        issueUrl: 'https://github.com/example/repo/issues/77',
        failedStep: 'addIssueToProject',
        error: 'project add failed',
      }));
      const { getByRole, getByLabelText, queryByText } =
        await openHeaderCreateDialog();
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'Incomplete attachment task' },
      });
      const file = new File(['x'], 'attachment.png', { type: 'image/png' });
      (
        file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
      ).arrayBuffer = async () => new Uint8Array([120]).buffer;
      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [file],
        configurable: true,
      });
      await act(async () => fireEvent.change(fileInput));
      await waitFor(() =>
        expect(
          document.querySelector('.console-task-create-dialog-file-name'),
        ).toBeInTheDocument(),
      );
      fireEvent.click(getByRole('button', { name: 'Create' }));
      for (let i = 0; i < 10; i += 1) {
        await act(async () => {
          await Promise.resolve();
          jest.advanceTimersByTime(1000);
          for (let j = 0; j < 20; j += 1) await Promise.resolve();
        });
      }
      const uploads = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/upload',
      );
      expect(uploads).toHaveLength(1);
      expect(
        JSON.parse(
          (uploads[0] as unknown as [string, RequestInit])[1].body as string,
        ),
      ).toEqual(
        expect.objectContaining({
          url: 'https://github.com/example/repo/issues/77',
        }),
      );
      expect(document.body.textContent).toContain('addIssueToProject');
      expect(
        queryByText('Failed to create the task. Please try again.'),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  const pendingResumeTask = (actionId: string): string =>
    JSON.stringify({
      actionId,
      pjcode: 'acme',
      nameWithOwner: 'o/r',
      title: 'Notice reload hold task',
      storyName: '',
      agentOptionId: null,
      body: null,
    });

  it('holds the reload gate while a resumed create shows its unconfirmed-creation notice', async () => {
    jest.useFakeTimers();
    const setUnsentInput = jest.spyOn(consoleReloadGate, 'setUnsentInput');
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      createStoryListFetch(() => ({
        ok: false,
        listingUnavailable: true,
        error: 'Failed to create the task. Please try again.',
      }));
      localStorage.setItem(
        'tdpm-console.pendingCreateTask',
        pendingResumeTask('resume-reload-hold-unconfirmed'),
      );
      const view = await openHeaderCreateDialog();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(
        document.querySelector('.console-create-issue-notice'),
      ).toHaveTextContent(/could not be reached/i);
      expect(setUnsentInput).toHaveBeenLastCalledWith(true);
      view.unmount();
      expect(setUnsentInput).toHaveBeenLastCalledWith(false);
    } finally {
      consoleErrorSpy.mockRestore();
      setUnsentInput.mockRestore();
      jest.useRealTimers();
    }
  });

  it('does not hold the reload gate for a resumed create whose incomplete step is retried automatically', async () => {
    jest.useFakeTimers();
    const setUnsentInput = jest.spyOn(consoleReloadGate, 'setUnsentInput');
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      createStoryListFetch(() => ({
        ok: false,
        issueCreated: true,
        issueUrl: 'https://github.com/example/repo/issues/77',
        failedStep: 'updateStory',
        error: 'story update failed',
      }));
      localStorage.setItem(
        'tdpm-console.pendingCreateTask',
        pendingResumeTask('resume-reload-hold-incomplete'),
      );
      const view = await openHeaderCreateDialog();
      fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(document.querySelector('.console-create-issue-notice')).toBeNull();
      expect(setUnsentInput).toHaveBeenLastCalledWith(false);
    } finally {
      consoleErrorSpy.mockRestore();
      setUnsentInput.mockRestore();
      jest.useRealTimers();
    }
  });

  it('holds the reload gate before a queued create reaches its commit window', async () => {
    jest.useFakeTimers();
    const releaseQueuedCreate = jest.fn();
    const beginBusy = jest
      .spyOn(consoleReloadGate, 'beginBusy')
      .mockReturnValue(releaseQueuedCreate);
    try {
      createStoryListFetch(() => ({ ok: true }));
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const view = render(<ConsolePage />);
      await waitFor(() =>
        expect(
          view.getByRole('button', { name: 'Create new task' }),
        ).toBeEnabled(),
      );
      fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          view.getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(view.getByLabelText('Title'), {
        target: { value: 'Queued reload hold task' },
      });
      fireEvent.click(view.getByRole('button', { name: 'Create' }));

      expect(beginBusy).toHaveBeenCalledTimes(1);
      expect(releaseQueuedCreate).not.toHaveBeenCalled();
    } finally {
      beginBusy.mockRestore();
      jest.useRealTimers();
    }
  });
});

const actionableCountsWithBetaTodoByHumanItem = {
  todoByHumanCounts: { beta: 1 },
  awaitingOwnerCounts: {},
};

const installFetch = (
  projectsPayload: Record<string, unknown> = { pjcodes: ['acme'] },
): void => {
  const fetchMock = jest.fn(async (url: string) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () => listPayload(listMatch[1]),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => projectsPayload,
      };
    }
    if (url.startsWith('/api/projectreadmeconfig')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ maximumPreparingIssuesCount: 3 }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
};

const storiesDetailItem = {
  number: 901,
  title: 'Stories detail task',
  url: 'https://github.com/o/r/issues/901',
  repo: 'o/r',
  nameWithOwner: 'o/r',
  projectItemId: 'PVTI_STORY_DETAIL',
  itemId: 'PVTI_STORY_DETAIL',
  isPr: false,
  story: 'TDPM Console port',
  status: 'In Progress',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-18T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
  isClosed: false,
};

const storiesDetailPayload = (generatedAt = '2026-06-19T00:00:00.000Z') => {
  const payload = listPayload('stories');
  return {
    ...payload,
    generatedAt,
    statusOptions: [
      { id: 'done', name: 'Done', color: 'GRAY' },
      ...payload.statusOptions,
    ],
    stories: [
      {
        ...payload.stories[0],
        openItemCount: 1,
        items: [storiesDetailItem],
      },
    ],
    items: [storiesDetailItem],
  };
};

const installStoriesDetailFetch = (options?: {
  closeRequestOk?: boolean;
  closeFailsOnce?: boolean;
  closeRequestNetworkDown?: boolean;
  laterStoriesSnapshot?: boolean;
  storiesGeneratedAt?: string;
}): void => {
  let storiesRequestCount = 0;
  let closeRequestCount = 0;
  const fetchMock = jest.fn(async (url: string, init?: { method?: string }) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      if (listMatch[1] === 'stories') {
        const generatedAt =
          options?.storiesGeneratedAt ??
          (options?.laterStoriesSnapshot === true && storiesRequestCount > 0
            ? '2026-06-19T00:02:00.000Z'
            : '2026-06-19T00:00:00.000Z');
        storiesRequestCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => storiesDetailPayload(generatedAt),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => {
          const payload = listPayload(listMatch[1]);
          return listMatch[1] === 'todo-by-human'
            ? { ...payload, items: [...payload.items, storiesDetailItem] }
            : payload;
        },
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['acme'] }),
      };
    }
    if (url === '/api/triage' && init?.method === 'POST') {
      closeRequestCount += 1;
      if (options?.closeRequestNetworkDown === true) {
        throw new TypeError('Failed to fetch');
      }
      const fails =
        options?.closeRequestOk === false ||
        (options?.closeFailsOnce === true && closeRequestCount === 1);
      return {
        ok: !fails,
        status: fails ? 500 : 200,
        text: async () => JSON.stringify({ error: 'close failed' }),
        json: async () => ({ ok: true, closedAtMs: Date.now() }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
};

const installTriageCloseFailure = (
  mode: 'fail' | 'failOnce' | 'networkDown',
): void => {
  const baseFetch = global.fetch as unknown as (
    url: string,
    init?: { method?: string },
  ) => Promise<unknown>;
  let closeRequestCount = 0;
  const fetchMock = jest.fn(async (url: string, init?: { method?: string }) => {
    if (url === '/api/triage' && init?.method === 'POST') {
      closeRequestCount += 1;
      if (mode === 'networkDown') {
        throw new TypeError('Failed to fetch');
      }
      const fails = mode === 'fail' || closeRequestCount === 1;
      if (fails) {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ error: 'close failed' }),
          json: async () => ({ error: 'close failed' }),
        };
      }
    }
    return baseFetch(url, init);
  });
  global.fetch = fetchMock as unknown as typeof fetch;
};

type TriageOutcome = 'ok' | 'fail' | 'networkError';

type StoriesCloseTimingControl = {
  respondToNextTriageRequest: (
    respondedAt: string,
    ok: boolean,
    closedAtMs?: number,
  ) => Promise<void>;
  failNextTriageRequestWithNetworkError: (respondedAt: string) => Promise<void>;
  pendingTriageRequestCount: () => number;
  setStoriesGeneratedAt: (generatedAt: string) => void;
  storiesListRequestCount: () => number;
};

const installStoriesCloseTimingFetch = (
  initialGeneratedAt: string,
): StoriesCloseTimingControl => {
  let storiesGeneratedAt = initialGeneratedAt;
  const pendingTriageResponders: ((
    outcome: TriageOutcome,
    closedAtMs?: number,
  ) => void)[] = [];
  const fetchMock = jest.fn(async (url: string, init?: { method?: string }) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      if (listMatch[1] === 'stories') {
        const generatedAt = storiesGeneratedAt;
        return {
          ok: true,
          status: 200,
          json: async () => storiesDetailPayload(generatedAt),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => listPayload(listMatch[1]),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['acme'] }),
      };
    }
    if (url === '/api/triage' && init?.method === 'POST') {
      return new Promise((resolve, reject) => {
        pendingTriageResponders.push(
          (outcome: TriageOutcome, closedAtMs?: number) => {
            if (outcome === 'networkError') {
              reject(new TypeError('Failed to fetch'));
              return;
            }
            const ok = outcome === 'ok';
            resolve({
              ok,
              status: ok ? 200 : 500,
              text: async () => JSON.stringify({ error: 'close failed' }),
              json: async () =>
                closedAtMs === undefined
                  ? { body: '# body' }
                  : { ok: true, closedAtMs },
            });
          },
        );
      });
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  const settleNextTriageRequest = async (
    respondedAt: string,
    outcome: TriageOutcome,
    closedAtMs?: number,
  ): Promise<void> => {
    const respond = pendingTriageResponders.shift();
    if (respond === undefined) {
      throw new Error('no pending triage request');
    }
    await act(async () => {
      jest.setSystemTime(Date.parse(respondedAt));
      respond(outcome, closedAtMs);
    });
  };
  return {
    respondToNextTriageRequest: (
      respondedAt: string,
      ok: boolean,
      closedAtMs?: number,
    ) => settleNextTriageRequest(respondedAt, ok ? 'ok' : 'fail', closedAtMs),
    failNextTriageRequestWithNetworkError: (respondedAt: string) =>
      settleNextTriageRequest(respondedAt, 'networkError'),
    pendingTriageRequestCount: (): number => pendingTriageResponders.length,
    setStoriesGeneratedAt: (generatedAt: string): void => {
      storiesGeneratedAt = generatedAt;
    },
    storiesListRequestCount: (): number =>
      (global.fetch as unknown as jest.Mock).mock.calls.filter(
        ([requestUrl]: [string]) =>
          /\/projects\/[^/]+\/stories\/list\.json/.test(requestUrl),
      ).length,
  };
};

describe('ConsolePage', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    installFetch();
  });

  it('shows the timer settings save error returned by the real timer settings hook', async () => {
    const saveError = new Error('timer settings unavailable');
    jest
      .spyOn(consoleApi, 'saveConsoleTimerSettings')
      .mockRejectedValue(saveError);
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(view.getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(view.getByRole('button', { name: 'Timer' }));
    await waitFor(() => {
      expect(view.getByRole('dialog', { name: 'Timer' })).toBeInTheDocument();
    });
    fireEvent.click(view.getByRole('button', { name: 'Save and Close' }));
    expect(await view.findByRole('alert')).toHaveTextContent(
      'timer settings unavailable',
    );
  });

  it('does not warm stored videos of board items outside the active tab while no item is open', async () => {
    const warmSpy = jest.spyOn(
      consoleItemDetailPrefetch,
      'warmStoredPendingConsoleItemVideos',
    );
    try {
      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByText('Add serveConsole subcommand'),
        ).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(warmSpy).toHaveBeenCalled();
      });
      const warmedUrls = warmSpy.mock.calls.flatMap(([urls]) => urls);
      expect(warmedUrls).not.toContain('https://github.com/o/r/issues/866');
    } finally {
      warmSpy.mockRestore();
    }
  });

  it('keeps typed text and the upload link in the originating task draft after navigation', async () => {
    let resolveUpload!: (response: unknown) => void;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/upload') {
        return new Promise((resolve) => {
          resolveUpload = resolve;
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByText, getByLabelText, getByPlaceholderText, unmount } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    const textarea = await waitFor(() =>
      getByPlaceholderText('Leave a comment…'),
    );
    fireEvent.change(textarea, { target: { value: 'more' } });
    fireEvent.change(getByLabelText('Attach files'), {
      target: {
        files: [createUploadTestFile('first.png')],
      },
    });
    await waitFor(() => {
      expect(resolveUpload).toBeDefined();
    });
    unmount();
    resolveUpload({
      ok: true,
      status: 200,
      json: async () => ({
        results: [
          {
            fileName: 'first.png',
            status: 'uploaded',
            markdown: '![first.png](https://example.test/first)',
          },
        ],
      }),
    });
    await Promise.resolve();
    await Promise.resolve();

    const reloaded = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        reloaded.getByText('Add serveConsole subcommand'),
      ).toBeInTheDocument();
    });
    fireEvent.click(reloaded.getByText('Add serveConsole subcommand'));
    const restoredTextarea = await waitFor(() =>
      reloaded.getByPlaceholderText('Leave a comment…'),
    );
    await waitFor(() => {
      expect(restoredTextarea).toHaveValue(
        'more\n\n\n\n![first.png](https://example.test/first)\n',
      );
    });
  });

  it('uploads a same-named file attached while the first is still uploading and keeps both links', async () => {
    const resolvers: ((response: unknown) => void)[] = [];
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/upload') {
        return new Promise((resolve) => {
          resolvers.push(resolve);
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByText, getByLabelText, getByPlaceholderText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toBeInTheDocument();
    });
    const currentDraft = (): string =>
      (getByPlaceholderText('Leave a comment…') as HTMLTextAreaElement).value;
    const attach = (): void => {
      fireEvent.change(getByLabelText('Attach files'), {
        target: { files: [createUploadTestFile('shot.png')] },
      });
    };
    attach();
    await waitFor(() => {
      expect(resolvers).toHaveLength(1);
    });
    attach();
    await waitFor(() => {
      expect(resolvers).toHaveLength(2);
    });

    const uploadResponse = (markdown: string): unknown => ({
      ok: true,
      status: 200,
      json: async () => ({
        results: [{ fileName: 'shot.png', status: 'uploaded', markdown }],
      }),
    });
    resolvers[1](uploadResponse('![shot](https://example.test/second)'));
    resolvers[0](uploadResponse('![shot](https://example.test/first)'));

    await waitFor(() => {
      expect(currentDraft()).toContain('![shot](https://example.test/first)');
      expect(currentDraft()).toContain('![shot](https://example.test/second)');
      expect(currentDraft()).not.toContain('uploading');
    });
  });

  it('removes a failed page upload placeholder from the originating persisted draft and shows the error', async () => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/upload') {
        throw new Error('upload request rejected');
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByText, getByLabelText, getByPlaceholderText, getAllByRole } =
      render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    const textarea = await waitFor(() =>
      getByPlaceholderText('Leave a comment…'),
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: {
        files: [createUploadTestFile('first.png')],
      },
    });
    await waitFor(() => {
      expect(
        getAllByRole('alert').some((alert) =>
          alert.textContent?.includes('upload request rejected'),
        ),
      ).toBe(true);
    });
    expect(textarea).not.toHaveValue(expect.stringContaining('uploading'));
    const persistedDrafts = JSON.parse(
      localStorage.getItem('console-comment-drafts') ?? '[]',
    ) as [string, string][];
    expect(persistedDrafts).not.toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          'https://github.com/o/r/pull/851',
          expect.stringContaining('uploading'),
        ]),
      ]),
    );
  });

  it('keeps a per-file error visible after persisting a partial page upload result', async () => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/upload') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                fileName: 'first.png',
                status: 'uploaded',
                markdown: '![first.png](https://example.test/first)',
              },
              {
                fileName: 'second.png',
                status: 'failed',
                error: 'distinctive page partial upload failure',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByText, getByLabelText, getByPlaceholderText, findByText } =
      render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => getByPlaceholderText('Leave a comment…'));
    fireEvent.change(getByLabelText('Attach files'), {
      target: {
        files: [
          createUploadTestFile('first.png'),
          createUploadTestFile('second.png'),
        ],
      },
    });

    await waitFor(() => {
      expect(localStorage.getItem('console-comment-drafts')).toContain(
        '![first.png](https://example.test/first)',
      );
    });
    expect(
      await findByText(/distinctive page partial upload failure/),
    ).toBeVisible();
  });

  it('keeps a single-file upload error visible after persisting the result', async () => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/upload') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                fileName: 'only.png',
                status: 'failed',
                error: 'distinctive page single upload failure',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByText, getByLabelText, getByPlaceholderText, findByText } =
      render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => getByPlaceholderText('Leave a comment…'));
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('only.png')] },
    });

    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).not.toHaveValue(
        expect.stringContaining('uploading'),
      );
    });
    expect(
      await findByText(/distinctive page single upload failure/),
    ).toBeVisible();
  });

  it('treats a closed Stories payload item as Done for the Stories list', async () => {
    localStorage.setItem(
      overlayStorageKey('acme'),
      JSON.stringify({
        PVTI_closed: {
          ts: Date.parse('2026-06-19T00:01:00.000Z'),
          mode: 'todo-by-human',
          closed: true,
          closedAtMs: Date.parse('2026-06-19T00:01:00.000Z'),
        },
      }),
    );
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const payload = listPayload(listMatch[1]);
        if (listMatch[1] === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...payload,
              generatedAt: '2026-06-19T00:00:00.000Z',
              statusOptions: [
                { id: 'done', name: 'Done', color: 'GRAY' },
                { id: 's1', name: 'Awaiting Workspace', color: 'BLUE' },
                { id: 's2', name: 'In Tmux by human', color: 'BLUE' },
              ],
              stories: [
                {
                  ...payload.stories[0],
                  items: [
                    {
                      number: 54321,
                      title: 'Example task for closed-state story',
                      url: 'https://github.com/example/repository/issues/54321',
                      repo: 'example/repository',
                      nameWithOwner: 'example/repository',
                      projectItemId: 'PVTI_closed',
                      itemId: 'PVTI_closed',
                      isPr: false,
                      story: 'TDPM Console port',
                      status: 'In Tmux by human',
                      agent: null,
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: [],
                      createdAt: '2026-06-18T00:00:00.000Z',
                      relatedOpenPullRequestUrls: [],
                    },
                  ],
                },
              ],
              items: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => payload };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const { queryByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByRole('checkbox', { name: 'Done' })).toBeInTheDocument();
    });
    expect(getByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    expect(queryByText('Example task for closed-state story')).toBeNull();
    fireEvent.click(getByRole('checkbox', { name: 'Done' }));
    fireEvent.click(
      await waitFor(() => getByRole('button', { name: 'Show tasks' })),
    );
    expect(
      await waitFor(() => queryByText('Example task for closed-state story'), {
        timeout: 1000,
      }),
    ).toBeInTheDocument();
  });

  it('removes a task closed from a Stories detail view immediately when Done is off', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    installStoriesDetailFetch();
    const { getByText, queryByText, getByRole } = render(<ConsolePage />);
    fireEvent.click(
      await waitFor(() => getByRole('button', { name: 'Show tasks' })),
    );
    await waitFor(() => {
      expect(getByText('Stories detail task')).toBeInTheDocument();
    });
    expect(getByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    fireEvent.click(getByText('Stories detail task'));
    fireEvent.click(await waitFor(() => getByText('Close')));
    fireEvent.click(
      await waitFor(() => getByRole('button', { name: 'Show tasks' })),
    );
    await waitFor(() => {
      expect(queryByText('Stories detail task')).toBeNull();
    });
  });

  it('removes a task closed from a Todo by human detail view from Stories immediately', async () => {
    jest.useFakeTimers();
    try {
      window.history.replaceState(
        {},
        '',
        '/projects/acme/todo-by-human?k=token',
      );
      installStoriesDetailFetch();
      const { getByText, queryByText, getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      fireEvent.click(within(tabBar()).getByText('Stories'));
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(queryByText('Stories detail task')).toBeNull();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row hidden after the close request fails, as the status tabs do', async () => {
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      installStoriesDetailFetch({ closeRequestOk: false });
      const { getByText, getByRole, queryByText, container } = render(
        <ConsolePage />,
      );
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      await waitFor(() => {
        expect(
          container.querySelector('.console-error-toast-retry'),
        ).not.toBeNull();
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      expect(queryByText('Stories detail task')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row hidden after a retry of the failed close succeeds', async () => {
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      installStoriesDetailFetch({ closeFailsOnce: true });
      const { getByText, getByRole, queryByText, container } = render(
        <ConsolePage />,
      );
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      const retryButton = await waitFor(() => {
        const button = container.querySelector('.console-error-toast-retry');
        expect(button).not.toBeNull();
        return button as HTMLElement;
      });
      fireEvent.click(retryButton);
      await waitFor(() => {
        expect(container.querySelector('.console-error-toast')).toBeNull();
      });
      const closeCalls = (
        global.fetch as unknown as jest.Mock
      ).mock.calls.filter(
        ([url, init]: [string, { method?: string } | undefined]) =>
          url === '/api/triage' && init?.method === 'POST',
      );
      expect(closeCalls).toHaveLength(2);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      expect(queryByText('Stories detail task')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row hidden while a close is held in the offline queue', async () => {
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      installStoriesDetailFetch({ closeRequestNetworkDown: true });
      const { getByText, getByRole, queryByText } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      await waitFor(async () => {
        const queued = (await readDurableSubmits()).filter(
          (action) => action.failedReason === undefined,
        ) as unknown[];
        expect(queued).toHaveLength(1);
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      expect(queryByText('Stories detail task')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('restores a Stories row when the queued close is undone', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    installStoriesDetailFetch();
    const { getByText, getByRole } = render(<ConsolePage />);
    fireEvent.click(
      await waitFor(() => getByRole('button', { name: 'Show tasks' })),
    );
    await waitFor(() => {
      expect(getByText('Stories detail task')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Stories detail task'));
    fireEvent.click(await waitFor(() => getByText('Close')));
    await waitFor(() => {
      expect(document.body.textContent).not.toContain('Stories detail task');
    });
    fireEvent.click(getByRole('button', { name: 'Undo' }));
    fireEvent.click(
      await waitFor(() => getByRole('button', { name: 'Show tasks' })),
    );
    await waitFor(() => {
      expect(getByText('Stories detail task')).toBeInTheDocument();
    });
  });

  it('shows a Stories row again when a later open snapshot arrives after close', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-06-19T00:01:00.000Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      installStoriesDetailFetch({ laterStoriesSnapshot: true });
      const { getByText, getByRole } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      await waitFor(() => {
        expect(document.body.textContent).not.toContain('Stories detail task');
      });
      await act(async () => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await act(async () => {
        jest.advanceTimersByTime(
          CONSOLE_TAB_REFRESH_INTERVAL_MS - ACTION_TOAST_DELAY_MS,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a Stories row again when a snapshot stamped after a successful close still lists it open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T00:00:00.400Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const triage = installStoriesCloseTimingFetch('2026-01-01T00:00:00Z');
      const { getByText, getByRole } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest('2026-01-01T00:00:07.400Z', true);
      triage.setStoriesGeneratedAt('2026-01-01T00:00:08Z');
      const storiesListRequestsBefore = triage.storiesListRequestCount();
      act(() => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(triage.storiesListRequestCount()).toBeGreaterThan(
          storiesListRequestsBefore,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a Stories row again when a snapshot stamped after a failed close still lists it open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T00:00:00.400Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const triage = installStoriesCloseTimingFetch('2026-01-01T00:00:00Z');
      const { getByText, getByRole, container } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      await act(async () => {
        await settlePersistence();
      });
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest(
        '2026-01-01T00:00:05.400Z',
        false,
      );
      await waitFor(() => {
        expect(
          container.querySelector('.console-error-toast-retry'),
        ).not.toBeNull();
      });
      triage.setStoriesGeneratedAt('2026-01-01T00:00:01Z');
      const storiesListRequestsBefore = triage.storiesListRequestCount();
      act(() => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(triage.storiesListRequestCount()).toBeGreaterThan(
          storiesListRequestsBefore,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row hidden after a successful close when a snapshot read started before the close landed still lists it open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T00:00:00.400Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const triage = installStoriesCloseTimingFetch('2026-01-01T00:00:00Z');
      const { getByText, getByRole, queryByText } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest(
        '2026-01-01T00:00:07.400Z',
        true,
        Date.parse('2026-01-01T00:00:07.400Z'),
      );
      triage.setStoriesGeneratedAt('2026-01-01T00:00:03Z');
      const storiesListRequestsBefore = triage.storiesListRequestCount();
      act(() => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(triage.storiesListRequestCount()).toBeGreaterThan(
          storiesListRequestsBefore,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(queryByText('Stories detail task')).toBeNull();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row hidden after a retry of a failed close succeeds when a snapshot read started before the retry landed still lists it open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T00:00:00.400Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const triage = installStoriesCloseTimingFetch('2026-01-01T00:00:00Z');
      const { getByText, getByRole, queryByText, container } = render(
        <ConsolePage />,
      );
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest(
        '2026-01-01T00:00:05.400Z',
        false,
      );
      const retryButton = await waitFor(() => {
        const button = container.querySelector('.console-error-toast-retry');
        expect(button).not.toBeNull();
        return button as HTMLElement;
      });
      act(() => {
        jest.setSystemTime(Date.parse('2026-01-01T00:00:20.400Z'));
      });
      fireEvent.click(retryButton);
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest(
        '2026-01-01T00:00:20.400Z',
        true,
        Date.parse('2026-01-01T00:00:20.400Z'),
      );
      triage.setStoriesGeneratedAt('2026-01-01T00:00:10Z');
      const storiesListRequestsBefore = triage.storiesListRequestCount();
      act(() => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(triage.storiesListRequestCount()).toBeGreaterThan(
          storiesListRequestsBefore,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(queryByText('Stories detail task')).toBeNull();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a Stories row again when a snapshot stamped at the server close time still lists it open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T00:00:00.400Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const triage = installStoriesCloseTimingFetch('2026-01-01T00:00:00Z');
      const { getByText, getByRole } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest(
        '2026-01-01T00:00:07.400Z',
        true,
        Date.parse('2026-01-01T00:00:40.000Z'),
      );
      triage.setStoriesGeneratedAt('2026-01-01T00:00:40Z');
      const storiesListRequestsBefore = triage.storiesListRequestCount();
      act(() => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(triage.storiesListRequestCount()).toBeGreaterThan(
          storiesListRequestsBefore,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row hidden when the browser clock is behind the server close time and a snapshot stamped before that server time still lists it open', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-01-01T00:00:00.400Z'));
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const triage = installStoriesCloseTimingFetch('2026-01-01T00:00:00Z');
      const { getByText, getByRole, queryByText } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS);
      });
      await waitFor(() => {
        expect(triage.pendingTriageRequestCount()).toBe(1);
      });
      await triage.respondToNextTriageRequest(
        '2026-01-01T00:00:07.400Z',
        true,
        Date.parse('2026-01-01T00:00:40.000Z'),
      );
      triage.setStoriesGeneratedAt('2026-01-01T00:00:30Z');
      const storiesListRequestsBefore = triage.storiesListRequestCount();
      act(() => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(triage.storiesListRequestCount()).toBeGreaterThan(
          storiesListRequestsBefore,
        );
      });
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(queryByText('Stories detail task')).toBeNull();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not keep a Stories row hidden past the first Stories snapshot generated after a close and a later status write', async () => {
    jest.useFakeTimers();
    jest.setSystemTime(Date.parse('2026-06-19T00:02:00.000Z'));
    try {
      const closed = writeOverlayEntry(
        {},
        'PVTI_STORY_DETAIL',
        { done: true, closed: true },
        'todo-by-human',
        Date.parse('2026-06-19T00:01:00.000Z'),
      );
      const overlay = writeOverlayEntry(
        closed,
        'PVTI_STORY_DETAIL',
        { status: { name: 'In Tmux by human', color: 'BLUE' } },
        'todo-by-human',
        Date.parse('2026-06-19T00:01:30.000Z'),
      );
      localStorage.setItem(overlayStorageKey('acme'), JSON.stringify(overlay));
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      installStoriesDetailFetch({
        storiesGeneratedAt: '2026-06-19T00:01:15.000Z',
      });
      const { getByText, getByRole } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the Stories badge at the story count after closing the last open task with Done off', async () => {
    jest.useFakeTimers();
    try {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      installStoriesDetailFetch();
      const { getByText, getByRole } = render(<ConsolePage />);
      fireEvent.click(
        await waitFor(() => getByRole('button', { name: 'Show tasks' })),
      );
      await waitFor(() => {
        expect(getByText('Stories detail task')).toBeInTheDocument();
      });
      const storiesTab = within(tabBar()).getByText('Stories').closest('a');
      expect(storiesTab?.querySelector('.console-tab-badge')?.textContent).toBe(
        '1',
      );
      fireEvent.click(getByText('Stories detail task'));
      fireEvent.click(await waitFor(() => getByText('Close')));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      expect(storiesTab?.querySelector('.console-tab-badge')?.textContent).toBe(
        '1',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a Stories row visible after a status change instead of closing it', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    installStoriesDetailFetch();
    const { getByText, getByRole } = render(<ConsolePage />);
    fireEvent.click(
      await waitFor(() => getByRole('button', { name: 'Show tasks' })),
    );
    await waitFor(() => {
      expect(getByText('Stories detail task')).toBeInTheDocument();
    });
    fireEvent.change(getByRole('combobox', { name: 'Set status' }), {
      target: { value: 's1' },
    });
    await waitFor(() => {
      expect(getByText('Stories detail task')).toBeInTheDocument();
    });
  });

  it('renders the tab bar with the active tab and the story-grouped list', async () => {
    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    expect(within(tabBar()).getByText('Awaiting Owner')).toBeInTheDocument();
    expect(
      document.querySelector('.console-group-header')?.textContent,
    ).toContain('TDPM Console port');
  });

  it('shows the agent filter select on the prs tab when agentOptions are present', async () => {
    const { getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('combobox', { name: 'Filter by agent' }),
      ).toBeInTheDocument();
    });
  });

  it('hides agents with zero tasks from the selector and shows the count for agents with tasks', async () => {
    const { getByRole, getAllByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('combobox', { name: 'Filter by agent' }),
      ).toBeInTheDocument();
    });
    const options = getAllByRole('option');
    const nonAllOptions = options.filter((o) => o.getAttribute('value') !== '');
    expect(nonAllOptions.length).toBe(1);
    expect(nonAllOptions[0]).toHaveValue('developer');
    expect(nonAllOptions[0]).toHaveTextContent('developer (1)');
    const prReviewerOption = options.find(
      (o) => o.getAttribute('value') === 'pr-reviewer',
    );
    expect(prReviewerOption).toBeUndefined();
  });

  describe('prs agent filter', () => {
    const installFetchWithTwoPrsItems = (): void => {
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          const payload =
            tab === 'prs'
              ? {
                  ...listPayload('prs'),
                  items: [
                    ...listPayload('prs').items,
                    {
                      number: 852,
                      title: 'Review PR for agent filter feature',
                      url: 'https://github.com/o/r/pull/852',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_3',
                      itemId: 'PVTI_3',
                      isPr: true,
                      relatedOpenPullRequestUrls: [],
                      story: 'TDPM Console port',
                      status: 'Awaiting Owner',
                      agent: 'pr-reviewer',
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: [],
                      createdAt: '2026-06-18T00:00:00.000Z',
                    },
                  ],
                }
              : listPayload(tab);
          return { ok: true, status: 200, json: async () => payload };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;
    };

    beforeEach(() => {
      installFetchWithTwoPrsItems();
    });

    it('filters prs items to the selected agent when an agent is chosen', async () => {
      const { getByRole, getByText, queryByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByText('Review PR for agent filter feature'),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByRole('combobox', { name: 'Filter by agent' }), {
        target: { value: 'developer' },
      });
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      expect(queryByText('Review PR for agent filter feature')).toBeNull();
    });

    it('shows all prs items again when the agent filter is cleared', async () => {
      const { getByRole, getByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByText('Review PR for agent filter feature'),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByRole('combobox', { name: 'Filter by agent' }), {
        target: { value: 'developer' },
      });
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      fireEvent.change(getByRole('combobox', { name: 'Filter by agent' }), {
        target: { value: '' },
      });
      expect(
        getByText('Review PR for agent filter feature'),
      ).toBeInTheDocument();
    });

    it('shows task counts next to each agent name in the selector options', async () => {
      const { getByRole, getAllByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('combobox', { name: 'Filter by agent' }),
        ).toBeInTheDocument();
      });
      const options = getAllByRole('option');
      const developerOption = options.find(
        (o) => o.getAttribute('value') === 'developer',
      );
      expect(developerOption).toHaveTextContent('developer (1)');
      const prReviewerOption = options.find(
        (o) => o.getAttribute('value') === 'pr-reviewer',
      );
      expect(prReviewerOption).toHaveTextContent('pr-reviewer (1)');
    });

    it('resets prs agent filter when the selected agent no longer has tasks after a data refresh', async () => {
      jest.useFakeTimers();
      try {
        let includeDeveloper = true;
        const fetchMock = jest.fn(async (url: string) => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            const tab = listMatch[1];
            if (tab === 'prs') {
              const prsItems = [
                ...(includeDeveloper
                  ? [
                      {
                        number: 851,
                        title: 'Add serveConsole subcommand',
                        url: 'https://github.com/o/r/pull/851',
                        repo: 'o/r',
                        nameWithOwner: 'o/r',
                        projectItemId: 'PVTI_1',
                        itemId: 'PVTI_1',
                        isPr: true,
                        relatedOpenPullRequestUrls: [],
                        story: 'TDPM Console port',
                        status: 'Awaiting Owner',
                        agent: 'developer',
                        nextActionDate: null,
                        nextActionHour: null,
                        dependedIssueUrls: [],
                        labels: [],
                        createdAt: '2026-06-17T00:00:00.000Z',
                      },
                    ]
                  : []),
                {
                  number: 852,
                  title: 'Review PR for agent filter feature',
                  url: 'https://github.com/o/r/pull/852',
                  repo: 'o/r',
                  nameWithOwner: 'o/r',
                  projectItemId: 'PVTI_3',
                  itemId: 'PVTI_3',
                  isPr: true,
                  relatedOpenPullRequestUrls: [],
                  story: 'TDPM Console port',
                  status: 'Awaiting Owner',
                  agent: 'pr-reviewer',
                  nextActionDate: null,
                  nextActionHour: null,
                  dependedIssueUrls: [],
                  labels: [],
                  createdAt: '2026-06-18T00:00:00.000Z',
                },
              ];
              return {
                ok: true,
                status: 200,
                json: async () => ({ ...listPayload('prs'), items: prsItems }),
              };
            }
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(tab),
            };
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          };
        });
        global.fetch = fetchMock as unknown as typeof fetch;

        const { getByRole, queryByText } = render(<ConsolePage />);
        await waitFor(() => {
          expect(
            queryByText('Review PR for agent filter feature'),
          ).toBeInTheDocument();
        });

        fireEvent.change(getByRole('combobox', { name: 'Filter by agent' }), {
          target: { value: 'developer' },
        });
        expect(queryByText('Add serveConsole subcommand')).toBeInTheDocument();
        expect(queryByText('Review PR for agent filter feature')).toBeNull();

        includeDeveloper = false;
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });

        await waitFor(() => {
          expect(
            queryByText('Review PR for agent filter feature'),
          ).toBeInTheDocument();
        });
      } finally {
        jest.useRealTimers();
      }
    });
  });

  it('keeps a stale overlay status out of the detail header and shows the snapshot status instead', async () => {
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_1: {
          status: { name: 'In Tmux by human', color: 'RED' },
          ts: Date.parse('2026-06-18T00:00:00.000Z'),
          mode: 'prs',
        },
      }),
    );
    const { getByText, findByText, queryByText, container } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();
    expect(queryByText('In Tmux by human')).toBeNull();
    const chip = container.querySelector('.console-detail-status-chip');
    expect(chip?.textContent).toBe('Awaiting Owner');
  });

  it('shows a status the owner set after the snapshot was generated in the detail header', async () => {
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_1: {
          status: { name: 'In Tmux by human', color: 'RED' },
          ts: Date.parse('2026-06-19T00:10:00.000Z'),
          mode: 'prs',
        },
      }),
    );
    const { getByText, findByText, container } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();
    expect(
      container.querySelector('.console-detail-status-chip')?.textContent,
    ).toBe('In Tmux by human');
  });

  it('opens the detail view when an item is selected', async () => {
    const { getByText, findByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();
    expect(window.location.hash).toBe('#item/PVTI_1');
  });

  it('renders the snapshot time without an item-count sub-heading', async () => {
    const { getByText, container } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    expect(container.querySelector('.console-tab-count-heading')).toBeNull();
    const genInfo = container.querySelector('.console-tab-geninfo');
    expect(genInfo).toBeInTheDocument();
    expect(genInfo?.getAttribute('title')).toBe('2026-06-19T00:00:00.000Z');
    expect(genInfo?.textContent).toMatch(/^snapshot: \d+[smhd] ago$/);
  });

  it('shows a cancellable toast when Approve & Merge is clicked', async () => {
    jest.useFakeTimers();
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      expect(
        within(tabBar())
          .getByText('Awaiting Owner')
          .closest('a')
          ?.querySelector('.console-tab-badge')?.textContent,
      ).toBe('1');

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();
      fireEvent.click(getByText('Approve & Merge'));

      expect(getByText('Approved & Merged — PR o/r#851')).toBeInTheDocument();
      expect(getByText('Undo')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('hides a processed item from the list immediately when ok & Awaiting Workspace is clicked, without waiting for the 5-second commit', async () => {
    jest.useFakeTimers();
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      expect(
        within(tabBar())
          .getByText('Awaiting Owner')
          .closest('a')
          ?.querySelector('.console-tab-badge')?.textContent,
      ).toBe('1');

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('ok & Awaiting Workspace')).toBeInTheDocument();
      fireEvent.click(getByText('ok & Awaiting Workspace'));

      await waitFor(() => {
        expect(
          within(tabBar())
            .getByText('Awaiting Owner')
            .closest('a')
            ?.querySelector('.console-tab-badge')?.textContent,
        ).toBe('0');
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('hides a processed item from the prs list immediately when Approve & Merge is clicked, without waiting for the 5-second commit', async () => {
    jest.useFakeTimers();
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      expect(
        within(tabBar())
          .getByText('Awaiting Owner')
          .closest('a')
          ?.querySelector('.console-tab-badge')?.textContent,
      ).toBe('1');

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();
      fireEvent.click(getByText('Approve & Merge'));

      await waitFor(() => {
        expect(
          within(tabBar())
            .getByText('Awaiting Owner')
            .closest('a')
            ?.querySelector('.console-tab-badge')?.textContent,
        ).toBe('0');
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('hides a processed item from the todo-by-human list immediately when Close is clicked, without waiting for the 5-second commit', async () => {
    jest.useFakeTimers();
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });

      fireEvent.click(getByText('Todo by human'));
      await waitFor(() => {
        expect(
          getByText('Notify finished issue preparation'),
        ).toBeInTheDocument();
      });

      fireEvent.click(getByText('Notify finished issue preparation'));
      expect(await findByText('Close')).toBeInTheDocument();
      fireEvent.click(getByText('Close'));

      await waitFor(() => {
        expect(within(tabBar()).queryByText('Todo by human')).toBeNull();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a status-tab row hidden after the close request fails, and offers retry', async () => {
    jest.useFakeTimers();
    try {
      installTriageCloseFailure('fail');
      const { getByText, findByText, container } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Todo by human'));
      await waitFor(() => {
        expect(
          getByText('Notify finished issue preparation'),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByText('Notify finished issue preparation'));
      expect(await findByText('Close')).toBeInTheDocument();
      fireEvent.click(getByText('Close'));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      await waitFor(() => {
        expect(
          container.querySelector('.console-error-toast-retry'),
        ).not.toBeNull();
      });
      expect(document.body.textContent).not.toContain(
        'Notify finished issue preparation',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a status-tab row hidden after a retry of the failed close succeeds', async () => {
    jest.useFakeTimers();
    try {
      installTriageCloseFailure('failOnce');
      const { getByText, findByText, container } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Todo by human'));
      await waitFor(() => {
        expect(
          getByText('Notify finished issue preparation'),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByText('Notify finished issue preparation'));
      expect(await findByText('Close')).toBeInTheDocument();
      fireEvent.click(getByText('Close'));
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      const retryButton = await waitFor(() => {
        const button = container.querySelector('.console-error-toast-retry');
        expect(button).not.toBeNull();
        return button as HTMLElement;
      });
      fireEvent.click(retryButton);
      await waitFor(() => {
        expect(container.querySelector('.console-error-toast')).toBeNull();
      });
      const closeCalls = (
        global.fetch as unknown as jest.Mock
      ).mock.calls.filter(
        ([url, init]: [string, { method?: string } | undefined]) =>
          url === '/api/triage' && init?.method === 'POST',
      );
      expect(closeCalls).toHaveLength(2);
      expect(document.body.textContent).not.toContain(
        'Notify finished issue preparation',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a status-tab row hidden while a close is held in the offline queue', async () => {
    jest.useFakeTimers();
    try {
      installTriageCloseFailure('networkDown');
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Todo by human'));
      await waitFor(() => {
        expect(
          getByText('Notify finished issue preparation'),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByText('Notify finished issue preparation'));
      expect(await findByText('Close')).toBeInTheDocument();
      fireEvent.click(getByText('Close'));
      await act(async () => {
        await settlePersistence();
      });
      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      });
      await waitFor(async () => {
        const queued = (await readDurableSubmits()).filter(
          (action) => action.failedReason === undefined,
        ) as unknown[];
        expect(queued).toHaveLength(1);
      });
      expect(document.body.textContent).not.toContain(
        'Notify finished issue preparation',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('cancels the command and keeps the item pending when Undo is clicked', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.fn(
        async (_url: string, init?: { method?: string }) => {
          const listMatch = _url.match(
            /\/projects\/[^/]+\/([^/]+)\/list\.json/,
          );
          if (listMatch !== null) {
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(listMatch[1]),
            };
          }
          void init;
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          };
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();
      fireEvent.click(getByText('Approve & Merge'));

      fireEvent.click(getByText('Undo'));
      act(() => {
        jest.advanceTimersByTime(6000);
      });

      const postCalls = fetchMock.mock.calls.filter(
        (call) => call[1]?.method === 'POST',
      );
      expect(postCalls.length).toBe(0);
      expect(
        within(tabBar())
          .getByText('Awaiting Owner')
          .closest('a')
          ?.querySelector('.console-tab-badge')?.textContent,
      ).toBe('1');
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not revive a zeroed tab badge after switching tabs', async () => {
    const { getByText, queryByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });

    fireEvent.click(getByText('Todo by human'));
    await waitFor(() => {
      expect(
        getByText('Notify finished issue preparation'),
      ).toBeInTheDocument();
    });

    expect(queryByText('Triage')).toBeNull();
  });

  it('hides zero-count tabs but keeps non-zero tabs', async () => {
    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    const tabs = within(tabBar());
    expect(tabs.queryByText('Awaiting Owner')).not.toBeNull();
    expect(tabs.queryByText('Todo by human')).not.toBeNull();
    expect(tabs.queryByText('Triage')).toBeNull();
    expect(tabs.queryByText('Failed Preparation')).toBeNull();
  });

  it('does not render the project header bar above the tab bar', async () => {
    const { getByText, queryByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    expect(queryByText('TDPM Console')).toBeNull();
    expect(queryByText('project: acme')).toBeNull();
  });

  it('removes a processed workflow-blocker item from the list and decrements its tab badge, like every other tab', async () => {
    const blockerItems = [
      {
        number: 701,
        title: 'Blocked deployment task',
        url: 'https://github.com/o/r/issues/701',
        repo: 'o/r',
        nameWithOwner: 'o/r',
        projectItemId: 'PVTI_B1',
        itemId: 'PVTI_B1',
        isPr: false,
        relatedOpenPullRequestUrls: [],
        story: 'TDPM Console port',
        status: 'In Progress',
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: '2026-06-17T00:00:00.000Z',
      },
      {
        number: 702,
        title: 'Blocked rollout task',
        url: 'https://github.com/o/r/issues/702',
        repo: 'o/r',
        nameWithOwner: 'o/r',
        projectItemId: 'PVTI_B2',
        itemId: 'PVTI_B2',
        isPr: false,
        relatedOpenPullRequestUrls: [],
        story: 'TDPM Console port',
        status: 'In Progress',
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: '2026-06-17T01:00:00.000Z',
      },
    ];
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'workflow-blocker'
              ? { ...listPayload('workflow-blocker'), items: blockerItems }
              : listPayload(listMatch[1]),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_B1: {
          ts: Date.parse('2026-06-19T00:05:00.000Z'),
          mode: 'workflow-blocker',
          done: true,
        },
      }),
    );
    window.history.replaceState(
      {},
      '',
      '/projects/acme/workflow-blocker?k=token',
    );

    const { getByText, queryByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Blocked rollout task')).toBeInTheDocument();
    });
    expect(queryByText('Blocked deployment task')).toBeNull();
    const blockerTab = within(tabBar())
      .getByText('Workflow Blocker')
      .closest('a');
    expect(blockerTab).not.toBeNull();
    expect(blockerTab?.querySelector('.console-tab-badge')?.textContent).toBe(
      '1',
    );
  });

  it('restores an item when a stale done overlay entry predates the snapshot and the item is still present (self-heal)', async () => {
    const blockerItems = [
      {
        number: 701,
        title: 'Blocked deployment task',
        url: 'https://github.com/o/r/issues/701',
        repo: 'o/r',
        nameWithOwner: 'o/r',
        projectItemId: 'PVTI_B1',
        itemId: 'PVTI_B1',
        isPr: false,
        relatedOpenPullRequestUrls: [],
        story: 'TDPM Console port',
        status: 'In Progress',
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: '2026-06-17T00:00:00.000Z',
      },
    ];
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'workflow-blocker'
              ? { ...listPayload('workflow-blocker'), items: blockerItems }
              : listPayload(listMatch[1]),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_B1: {
          ts: Date.parse('2026-06-18T23:00:00.000Z'),
          mode: 'workflow-blocker',
          done: true,
        },
      }),
    );
    window.history.replaceState(
      {},
      '',
      '/projects/acme/workflow-blocker?k=token',
    );

    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Blocked deployment task')).toBeInTheDocument();
    });
  });

  it('restores a todo-by-human item when the snapshot was generated after the overlay entry and the item is still present (self-heal)', async () => {
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_2: {
          ts: Date.parse('2026-06-18T00:00:00.000Z'),
          mode: 'todo-by-human',
          done: true,
        },
      }),
    );
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');

    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByText('Notify finished issue preparation'),
      ).toBeInTheDocument();
    });
  });

  it('keeps a successfully-processed item hidden after a newer snapshot arrives when the item has left the snapshot', async () => {
    localStorage.setItem(
      'pv_overlay_acme',
      JSON.stringify({
        PVTI_1: {
          ts: Date.parse('2026-06-18T23:00:00.000Z'),
          mode: 'prs',
          done: true,
        },
      }),
    );
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? { ...listPayload('prs'), items: [] }
              : listPayload(listMatch[1]),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');

    const { queryByText } = render(<ConsolePage />);
    await waitFor(() => {
      const awaitingOwnerTab = within(tabBar())
        .getByText('Awaiting Owner')
        .closest('a');
      expect(
        awaitingOwnerTab?.querySelector('.console-tab-badge')?.textContent,
      ).toBe('0');
    });
    expect(queryByText('Add serveConsole subcommand')).toBeNull();
  });

  it('renders the failure toast in English without any Japanese characters', async () => {
    const fetchMock = jest.fn(
      async (url: string, init?: { method?: string }) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => listPayload(listMatch[1]),
          };
        }
        if (init?.method === 'POST') {
          return {
            ok: false,
            status: 422,
            text: async () =>
              JSON.stringify({ error: 'HTTP 422 Review cannot be requested' }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    jest.useFakeTimers();
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      fireEvent.click(await findByText('Approve & Merge'));

      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      const toast = getByText(/^Operation failed:/);
      expect(toast.textContent).toBe(
        'Operation failed: HTTP 422 Review cannot be requested',
      );
      expect(toast.textContent).not.toMatch(
        /[\u{3040}-\u{309F}\u{30A0}-\u{30FF}\u{4E00}-\u{9FFF}]/u,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a retry button in the error toast that re-attempts the failed action', async () => {
    let postCallCount = 0;
    const fetchMock = jest.fn(
      async (url: string, init?: { method?: string }) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => listPayload(listMatch[1]),
          };
        }
        if (init?.method === 'POST') {
          postCallCount++;
          if (postCallCount === 1) {
            return {
              ok: false,
              status: 500,
              text: async () => JSON.stringify({ error: 'merge failed' }),
            };
          }
          return { ok: true, status: 200, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;

    jest.useFakeTimers();
    try {
      const { getByText, findByText, container } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      fireEvent.click(await findByText('Approve & Merge'));

      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getByText(/^Operation failed:/)).toBeInTheDocument();

      const retryButton = container.querySelector('.console-error-toast-retry');
      expect(retryButton).not.toBeNull();
      if (retryButton === null)
        throw new Error('retryButton should not be null');

      fireEvent.click(retryButton);

      await waitFor(() => {
        expect(container.querySelector('.console-error-toast')).toBeNull();
      });
      expect(postCallCount).toBe(2);
    } finally {
      jest.useRealTimers();
    }
  });

  it.each([
    {
      name: 'shows the order the server holds after a reorder that follows a sort, not a copy from before the sort',
      delayRemoveAction: false,
    },
    {
      name: 'shows the order the server holds after a reorder that follows a sort, not a copy from before the sort while removing the saved action is slow',
      delayRemoveAction: true,
    },
  ])('$name', async ({ delayRemoveAction }) => {
    jest.useFakeTimers();
    const realRemoveAction = durableSubmitQueueStore.removeAction.bind(
      durableSubmitQueueStore,
    );
    const realListActions = durableSubmitQueueStore.listActions.bind(
      durableSubmitQueueStore,
    );
    let removeActionIds: string[] = [];
    let releaseFirstRemoval: (() => void) | undefined;
    let releaseSecondRemoval: (() => void) | undefined;
    let secondRemovalObserved: (() => void) | undefined;
    const secondRemovalObservedPromise = new Promise<void>((resolve) => {
      secondRemovalObserved = resolve;
    });
    const removeAction = delayRemoveAction
      ? jest
          .spyOn(durableSubmitQueueStore, 'removeAction')
          .mockImplementation(async (id, audit) => {
            removeActionIds.push(id);
            const removalNumber = removeActionIds.length;
            if (removalNumber === 2) secondRemovalObserved?.();
            await new Promise<void>((resolve) => {
              if (removalNumber === 1) releaseFirstRemoval = resolve;
              else releaseSecondRemoval = resolve;
            });
            return realRemoveAction(id, audit);
          })
      : null;
    const listActions = delayRemoveAction
      ? jest
          .spyOn(durableSubmitQueueStore, 'listActions')
          .mockImplementation(async () => {
            const removalIds = removeActionIds;
            if (removalIds.length === 1) await secondRemovalObservedPromise;
            const stored = await realListActions();
            if (
              removalIds.length > 1 &&
              stored.some(({ id }) => id === removalIds[1])
            )
              releaseSecondRemoval?.();
            return stored;
          })
      : null;
    try {
      // The server, not the page, decides the order after each write. The
      // reorder here leaves the order as the server returns it, which differs
      // from what a local swap of the previous list would show.
      let serverOrder = ['st-blue', 'st-red'];
      const storyByOptionId: Record<string, { name: string; color: string }> = {
        'st-blue': { name: 'Blue story', color: 'BLUE' },
        'st-red': { name: 'Red story', color: 'RED' },
      };
      const fetchMock = jest.fn(
        async (url: string, init?: RequestInit): Promise<Response> => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            const tab = listMatch[1];
            if (tab !== 'stories') {
              return {
                ok: true,
                status: 200,
                json: async () => listPayload(tab),
              } as Response;
            }
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ...listPayload('stories'),
                storyOptions: serverOrder.map((id) => ({
                  id,
                  name: storyByOptionId[id].name,
                  color: storyByOptionId[id].color,
                })),
                storyColors: Object.fromEntries(
                  serverOrder.map((id) => [
                    storyByOptionId[id].name,
                    { color: storyByOptionId[id].color },
                  ]),
                ),
                stories: serverOrder.map((id) => ({
                  storyName: storyByOptionId[id].name,
                  storyOptionId: id,
                  color: storyByOptionId[id].color,
                  openItemCount: 0,
                  storyViewUrl: null,
                })),
              }),
            } as Response;
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            } as Response;
          }
          if (url === '/api/sortstoriesbycolor' && init?.method === 'POST') {
            serverOrder = ['st-red', 'st-blue'];
            return {
              ok: true,
              status: 200,
              json: async () => ({}),
            } as Response;
          }
          if (url === '/api/reorderstory' && init?.method === 'POST') {
            serverOrder = ['st-red', 'st-blue'];
            return {
              ok: true,
              status: 200,
              json: async () => ({}),
            } as Response;
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          } as Response;
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');

      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Sort by color' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(view.getByRole('button', { name: 'Sort by color' }));
      await waitFor(() => {
        const storyNames = Array.from(
          document.querySelectorAll(
            '.console-story-list-row .console-story-name-toggle',
          ),
        ).map((element) => element.textContent?.trim());
        expect(storyNames).toEqual(['Red story', 'Blue story']);
      });

      await waitFor(() => {
        const moveUpButtons = view.getAllByRole('button', { name: 'Move up' });
        expect(moveUpButtons[moveUpButtons.length - 1]).toBeEnabled();
      });
      const moveUpButtons = view.getAllByRole('button', { name: 'Move up' });
      fireEvent.click(moveUpButtons[moveUpButtons.length - 1]);

      await whenPersistedWritesSettled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
      });
      if (delayRemoveAction) {
        await waitFor(() => {
          expect(removeActionIds.length).toBeGreaterThanOrEqual(1);
        });
        releaseFirstRemoval?.();
      }
      await whenPersistedWritesSettled();
      await waitFor(() => {
        const reorderCalls = fetchMock.mock.calls.filter(
          ([url, init]) =>
            url === '/api/reorderstory' && init?.method === 'POST',
        );
        expect(reorderCalls).toHaveLength(1);
        expect(JSON.parse(String(reorderCalls[0][1]?.body))).toEqual({
          pjcode: 'acme',
          storyOptionId: 'st-blue',
          direction: 'up',
          targetStoryOptionId: 'st-red',
          acceptsInProgress: true,
          actionId: expect.any(String),
        });
      });
      await waitFor(() => {
        const storyNames = Array.from(
          document.querySelectorAll(
            '.console-story-list-row .console-story-name-toggle',
          ),
        ).map((element) => element.textContent?.trim());
        expect(storyNames).toEqual(['Red story', 'Blue story']);
      });
    } finally {
      releaseFirstRemoval?.();
      releaseSecondRemoval?.();
      secondRemovalObserved?.();
      listActions?.mockRestore();
      removeAction?.mockRestore();
      jest.useRealTimers();
    }
  });

  it('renders reorder buttons in the Stories tab', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const { getAllByRole, container } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        container.querySelector(
          '.console-tab-geninfo[title="2026-06-19T00:00:00.000Z"]',
        ),
      ).not.toBeNull();
    });
    expect(getAllByRole('button', { name: 'Move up' }).length).toBeGreaterThan(
      0,
    );
  });

  it('sorts stories by color and refreshes the Stories tab through page wiring', async () => {
    jest.useFakeTimers();
    let storiesFetchCount = 0;
    const fetchMock = jest.fn(
      async (url: string, init?: RequestInit): Promise<Response> => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          if (tab !== 'stories') {
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(tab),
            } as Response;
          }
          storiesFetchCount += 1;
          const stories = [
            {
              storyName: 'Blue story',
              storyOptionId: 'st-blue',
              color: 'BLUE',
              openItemCount: 0,
              storyViewUrl: null,
            },
            {
              storyName: 'Red story',
              storyOptionId: 'st-red',
              color: 'RED',
              openItemCount: 0,
              storyViewUrl: null,
            },
          ];
          const payload = listPayload('stories');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...payload,
              storyOptions: [
                { id: 'st-blue', name: 'Blue story', color: 'BLUE' },
                { id: 'st-red', name: 'Red story', color: 'RED' },
              ],
              storyColors: {
                'Blue story': { color: 'BLUE' },
                'Red story': { color: 'RED' },
              },
              stories:
                storiesFetchCount === 1 ? stories : [...stories].reverse(),
            }),
          } as Response;
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          } as Response;
        }
        if (url === '/api/sortstoriesbycolor' && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({}),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        } as Response;
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');

    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Sort by color' }),
      ).toBeInTheDocument();
    });
    expect(storiesFetchCount).toBe(1);

    fireEvent.click(view.getByRole('button', { name: 'Sort by color' }));

    await whenPersistedWritesSettled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });
    await whenPersistedWritesSettled();
    await waitFor(() => {
      expect(storiesFetchCount).toBe(2);
      const storyNames = Array.from(
        document.querySelectorAll(
          '.console-story-list-row .console-story-name-toggle',
        ),
      ).map((element) => element.textContent?.trim());
      expect(storyNames).toEqual(['Red story', 'Blue story']);
    });

    const sortCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === '/api/sortstoriesbycolor' && init?.method === 'POST',
    );
    expect(sortCalls).toHaveLength(1);
    expect(JSON.parse(String(sortCalls[0][1]?.body))).toEqual({
      pjcode: 'acme',
      acceptsInProgress: true,
      actionId: expect.any(String),
    });
  });

  it('shows stories in color order right after sort-by-color even when the stories snapshot is unchanged', async () => {
    jest.useFakeTimers();
    localStorage.setItem('console-story-show-archived', 'true');
    const snapshotStories = [
      {
        storyName: 'Gray story',
        storyOptionId: 'st-gray',
        color: 'GRAY',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Blue story',
        storyOptionId: 'st-blue',
        color: 'BLUE',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Green story',
        storyOptionId: 'st-green',
        color: 'GREEN',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Red story A',
        storyOptionId: 'st-red-a',
        color: 'RED',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Yellow story',
        storyOptionId: 'st-yellow',
        color: 'YELLOW',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Red story B',
        storyOptionId: 'st-red-b',
        color: 'RED',
        openItemCount: 0,
        storyViewUrl: null,
      },
    ];
    const fetchMock = jest.fn(
      async (url: string, init?: RequestInit): Promise<Response> => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          if (tab !== 'stories') {
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(tab),
            } as Response;
          }
          const payload = listPayload('stories');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...payload,
              storyOptions: [
                { id: 'st-gray', name: 'Gray story', color: 'GRAY' },
                { id: 'st-blue', name: 'Blue story', color: 'BLUE' },
                { id: 'st-green', name: 'Green story', color: 'GREEN' },
                { id: 'st-red-a', name: 'Red story A', color: 'RED' },
                { id: 'st-yellow', name: 'Yellow story', color: 'YELLOW' },
                { id: 'st-red-b', name: 'Red story B', color: 'RED' },
              ],
              storyColors: {
                'Gray story': { color: 'GRAY' },
                'Blue story': { color: 'BLUE' },
                'Green story': { color: 'GREEN' },
                'Red story A': { color: 'RED' },
                'Yellow story': { color: 'YELLOW' },
                'Red story B': { color: 'RED' },
              },
              stories: snapshotStories.map((story) => ({ ...story })),
            }),
          } as Response;
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          } as Response;
        }
        if (url === '/api/sortstoriesbycolor' && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({}),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        } as Response;
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');

    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Sort by color' }),
      ).toBeInTheDocument();
    });

    fireEvent.click(view.getByRole('button', { name: 'Sort by color' }));

    await waitFor(() => {
      const storyNames = Array.from(
        document.querySelectorAll(
          '.console-story-list-row .console-story-name-toggle',
        ),
      ).map((element) => element.textContent?.trim());
      expect(storyNames).toEqual([
        'Red story A',
        'Red story B',
        'Yellow story',
        'Blue story',
        'Green story',
        'Gray story',
      ]);
    });

    await whenPersistedWritesSettled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });
    await whenPersistedWritesSettled();
    const sortCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === '/api/sortstoriesbycolor' && init?.method === 'POST',
    );
    expect(sortCalls).toHaveLength(1);
    expect(JSON.parse(String(sortCalls[0][1]?.body))).toEqual({
      pjcode: 'acme',
      acceptsInProgress: true,
      actionId: expect.any(String),
    });
  });

  it('keeps the color order the sort answered with while the stories file still holds the order from before the sort', async () => {
    jest.useFakeTimers();
    localStorage.setItem('console-story-show-archived', 'true');
    const snapshotStories = [
      {
        storyName: 'Gray story',
        storyOptionId: 'st-gray',
        color: 'GRAY',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Blue story',
        storyOptionId: 'st-blue',
        color: 'BLUE',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Green story',
        storyOptionId: 'st-green',
        color: 'GREEN',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Red story A',
        storyOptionId: 'st-red-a',
        color: 'RED',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Yellow story',
        storyOptionId: 'st-yellow',
        color: 'YELLOW',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Red story B',
        storyOptionId: 'st-red-b',
        color: 'RED',
        openItemCount: 0,
        storyViewUrl: null,
      },
    ];
    const fetchMock = jest.fn(
      async (url: string, init?: RequestInit): Promise<Response> => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          if (tab !== 'stories') {
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(tab),
            } as Response;
          }
          const payload = listPayload('stories');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...payload,
              storyOptions: [
                { id: 'st-gray', name: 'Gray story', color: 'GRAY' },
                { id: 'st-blue', name: 'Blue story', color: 'BLUE' },
                { id: 'st-green', name: 'Green story', color: 'GREEN' },
                { id: 'st-red-a', name: 'Red story A', color: 'RED' },
                { id: 'st-yellow', name: 'Yellow story', color: 'YELLOW' },
                { id: 'st-red-b', name: 'Red story B', color: 'RED' },
              ],
              storyColors: {
                'Gray story': { color: 'GRAY' },
                'Blue story': { color: 'BLUE' },
                'Green story': { color: 'GREEN' },
                'Red story A': { color: 'RED' },
                'Yellow story': { color: 'YELLOW' },
                'Red story B': { color: 'RED' },
              },
              stories: snapshotStories.map((story) => ({ ...story })),
            }),
          } as Response;
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          } as Response;
        }
        if (url === '/api/sortstoriesbycolor' && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              stories: [
                {
                  id: 'st-red-a',
                  name: 'Red story A',
                  color: 'RED',
                  description: '',
                },
                {
                  id: 'st-red-b',
                  name: 'Red story B',
                  color: 'RED',
                  description: '',
                },
                {
                  id: 'st-yellow',
                  name: 'Yellow story',
                  color: 'YELLOW',
                  description: '',
                },
                {
                  id: 'st-blue',
                  name: 'Blue story',
                  color: 'BLUE',
                  description: '',
                },
                {
                  id: 'st-green',
                  name: 'Green story',
                  color: 'GREEN',
                  description: '',
                },
                {
                  id: 'st-gray',
                  name: 'Gray story',
                  color: 'GRAY',
                  description: '',
                },
              ],
            }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        } as Response;
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');

    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Sort by color' }),
      ).toBeInTheDocument();
    });

    fireEvent.click(view.getByRole('button', { name: 'Sort by color' }));

    await waitFor(() => {
      expect(view.getByRole('button', { name: 'Sort by color' })).toBeEnabled();
    });
    await waitFor(() => {
      const storyNames = Array.from(
        document.querySelectorAll(
          '.console-story-list-row .console-story-name-toggle',
        ),
      ).map((element) => element.textContent?.trim());
      expect(storyNames).toEqual([
        'Red story A',
        'Red story B',
        'Yellow story',
        'Blue story',
        'Green story',
        'Gray story',
      ]);
    });

    await whenPersistedWritesSettled();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });
    await whenPersistedWritesSettled();
    const sortCalls = fetchMock.mock.calls.filter(
      ([url, init]) =>
        url === '/api/sortstoriesbycolor' && init?.method === 'POST',
    );
    expect(sortCalls).toHaveLength(1);
    expect(JSON.parse(String(sortCalls[0][1]?.body))).toEqual({
      pjcode: 'acme',
      acceptsInProgress: true,
      actionId: expect.any(String),
    });
  });

  it('shows the server list while a later story write is in flight, not the answer of an earlier write', async () => {
    jest.useFakeTimers();
    try {
      localStorage.setItem('console-story-show-archived', 'true');
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const gray = {
        id: 'st-gray',
        name: 'Gray story',
        color: 'GRAY',
        description: '',
      };
      const blue = {
        id: 'st-blue',
        name: 'Blue story',
        color: 'BLUE',
        description: '',
      };
      let generatedAt = '2026-06-19T00:00:00.000Z';
      let serverStories = [gray, blue];
      let releaseAdd: () => void = () => undefined;
      const storiesPayload = () => ({
        ...listPayload('stories'),
        generatedAt,
        defaultNameWithOwner: 'o/r',
        storyOptions: serverStories.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color,
        })),
        storyColors: Object.fromEntries(
          serverStories.map((s) => [s.name, { color: s.color }]),
        ),
        stories: serverStories.map((s) => ({
          storyName: s.name,
          storyOptionId: s.id,
          color: s.color,
          openItemCount: 0,
          storyViewUrl: null,
        })),
      });
      const fetchMock = jest.fn(
        async (url: string, init?: RequestInit): Promise<Response> => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            const tab = listMatch[1];
            return {
              ok: true,
              status: 200,
              json: async () =>
                tab === 'stories' ? storiesPayload() : listPayload(tab),
            } as Response;
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            } as Response;
          }
          if (url === '/api/storycolor' && init?.method === 'POST') {
            serverStories = [{ ...gray, color: 'RED' }, blue];
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, stories: serverStories }),
            } as Response;
          }
          if (url === '/api/addstory' && init?.method === 'POST') {
            await new Promise<void>((resolve) => {
              releaseAdd = resolve;
            });
            serverStories = [
              ...serverStories,
              {
                id: 'st-new',
                name: 'Late story',
                color: 'PINK',
                description: '',
              },
            ];
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, stories: serverStories }),
            } as Response;
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          } as Response;
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Sort by color' }),
        ).toBeInTheDocument();
      });
      const styleOf = (name: string): string | null | undefined =>
        Array.from(document.querySelectorAll('.console-story-list-row'))
          .find(
            (row) =>
              row
                .querySelector('.console-story-name-toggle')
                ?.textContent?.trim() === name,
          )
          ?.querySelector('.console-storytag')
          ?.getAttribute('style');
      const grayStyleBefore = styleOf('Gray story');

      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Change color' }));
      fireEvent.click(view.getByRole('button', { name: 'RED' }));
      await whenPersistedWritesSettled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
      });
      await whenPersistedWritesSettled();
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Sort by color' }),
        ).toBeEnabled();
      });
      const grayStyleAfterColorChange = styleOf('Gray story');
      expect(grayStyleAfterColorChange).not.toBe(grayStyleBefore);

      const storiesReadsBefore = fetchMock.mock.calls.filter(([url]) =>
        /list\.json/.test(url),
      ).length;
      generatedAt = '2026-06-19T00:01:00.000Z';
      serverStories = [gray, blue];
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });
      await waitFor(() => {
        expect(
          fetchMock.mock.calls.filter(([url]) => /list\.json/.test(url)).length,
        ).toBeGreaterThan(storiesReadsBefore);
      });

      fireEvent.click(view.getByRole('button', { name: 'Add story' }));
      fireEvent.change(view.getByPlaceholderText('Story name'), {
        target: { value: 'Late story' },
      });
      fireEvent.click(view.getByRole('button', { name: 'Create' }));
      await whenPersistedWritesSettled();
      await act(async () => {
        await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
      });
      await whenPersistedWritesSettled();
      await waitFor(() => {
        expect(
          fetchMock.mock.calls.some(([url]) => url === '/api/addstory'),
        ).toBe(true);
      });

      expect(styleOf('Gray story')).toBe(grayStyleBefore);

      await act(async () => {
        releaseAdd();
        await jest.advanceTimersByTimeAsync(0);
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the color a color change answered with when a periodic refresh lands while the change is in flight', async () => {
    jest.useFakeTimers();
    try {
      localStorage.setItem('console-story-show-archived', 'true');
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const gray = {
        id: 'st-gray',
        name: 'Gray story',
        color: 'GRAY',
        description: '',
      };
      const blue = {
        id: 'st-blue',
        name: 'Blue story',
        color: 'BLUE',
        description: '',
      };
      let generatedAt = '2026-06-19T00:00:00.000Z';
      let serverStories = [gray, blue];
      let releaseColor: () => void = () => undefined;
      const storiesPayload = () => ({
        ...listPayload('stories'),
        generatedAt,
        defaultNameWithOwner: 'o/r',
        storyOptions: serverStories.map((s) => ({
          id: s.id,
          name: s.name,
          color: s.color,
        })),
        storyColors: Object.fromEntries(
          serverStories.map((s) => [s.name, { color: s.color }]),
        ),
        stories: serverStories.map((s) => ({
          storyName: s.name,
          storyOptionId: s.id,
          color: s.color,
          openItemCount: 0,
          storyViewUrl: null,
        })),
      });
      const fetchMock = jest.fn(
        async (url: string, init?: RequestInit): Promise<Response> => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            const tab = listMatch[1];
            return {
              ok: true,
              status: 200,
              json: async () =>
                tab === 'stories' ? storiesPayload() : listPayload(tab),
            } as Response;
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            } as Response;
          }
          if (url === '/api/storycolor' && init?.method === 'POST') {
            await new Promise<void>((resolve) => {
              releaseColor = resolve;
            });
            serverStories = [{ ...gray, color: 'RED' }, blue];
            return {
              ok: true,
              status: 200,
              json: async () => ({ ok: true, stories: serverStories }),
            } as Response;
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          } as Response;
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Sort by color' }),
        ).toBeInTheDocument();
      });
      const styleOf = (name: string): string | null | undefined =>
        Array.from(document.querySelectorAll('.console-story-list-row'))
          .find(
            (row) =>
              row
                .querySelector('.console-story-name-toggle')
                ?.textContent?.trim() === name,
          )
          ?.querySelector('.console-storytag')
          ?.getAttribute('style');
      const grayStyleBefore = styleOf('Gray story');

      fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
      fireEvent.click(view.getByRole('menuitem', { name: 'Change color' }));
      fireEvent.click(view.getByRole('button', { name: 'RED' }));
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      await waitFor(() => {
        expect(
          fetchMock.mock.calls.some(([url]) => url === '/api/storycolor'),
        ).toBe(true);
      });

      generatedAt = '2026-06-19T00:01:00.000Z';
      await act(async () => {
        await jest.advanceTimersByTimeAsync(60000);
      });
      await act(async () => {
        releaseColor();
        await jest.advanceTimersByTimeAsync(0);
      });
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Sort by color' }),
        ).toBeEnabled();
      });

      const grayStyleAfterColorChange = styleOf('Gray story');
      expect(grayStyleAfterColorChange).not.toBe(grayStyleBefore);
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the color a color change answered with while the stories file still holds the color from before the change', async () => {
    jest.useFakeTimers();
    localStorage.setItem('console-story-show-archived', 'true');
    const snapshotStories = [
      {
        storyName: 'Gray story',
        storyOptionId: 'st-gray',
        color: 'GRAY',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Blue story',
        storyOptionId: 'st-blue',
        color: 'BLUE',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Green story',
        storyOptionId: 'st-green',
        color: 'GREEN',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Red story A',
        storyOptionId: 'st-red-a',
        color: 'RED',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Yellow story',
        storyOptionId: 'st-yellow',
        color: 'YELLOW',
        openItemCount: 0,
        storyViewUrl: null,
      },
      {
        storyName: 'Red story B',
        storyOptionId: 'st-red-b',
        color: 'RED',
        openItemCount: 0,
        storyViewUrl: null,
      },
    ];
    const fetchMock = jest.fn(
      async (url: string, init?: RequestInit): Promise<Response> => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          if (tab !== 'stories') {
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(tab),
            } as Response;
          }
          const payload = listPayload('stories');
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...payload,
              defaultNameWithOwner: 'o/r',
              storyOptions: [
                { id: 'st-gray', name: 'Gray story', color: 'GRAY' },
                { id: 'st-blue', name: 'Blue story', color: 'BLUE' },
                { id: 'st-green', name: 'Green story', color: 'GREEN' },
                { id: 'st-red-a', name: 'Red story A', color: 'RED' },
                { id: 'st-yellow', name: 'Yellow story', color: 'YELLOW' },
                { id: 'st-red-b', name: 'Red story B', color: 'RED' },
              ],
              storyColors: {
                'Gray story': { color: 'GRAY' },
                'Blue story': { color: 'BLUE' },
                'Green story': { color: 'GREEN' },
                'Red story A': { color: 'RED' },
                'Yellow story': { color: 'YELLOW' },
                'Red story B': { color: 'RED' },
              },
              stories: snapshotStories.map((story) => ({ ...story })),
            }),
          } as Response;
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          } as Response;
        }
        if (url === '/api/storycolor' && init?.method === 'POST') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ok: true,
              stories: [
                {
                  id: 'st-gray',
                  name: 'Gray story',
                  color: 'RED',
                  description: '',
                },
                {
                  id: 'st-blue',
                  name: 'Blue story',
                  color: 'BLUE',
                  description: '',
                },
                {
                  id: 'st-green',
                  name: 'Green story',
                  color: 'GREEN',
                  description: '',
                },
                {
                  id: 'st-red-a',
                  name: 'Red story A',
                  color: 'RED',
                  description: '',
                },
                {
                  id: 'st-yellow',
                  name: 'Yellow story',
                  color: 'YELLOW',
                  description: '',
                },
                {
                  id: 'st-red-b',
                  name: 'Red story B',
                  color: 'RED',
                  description: '',
                },
              ],
            }),
          } as Response;
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        } as Response;
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');

    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Sort by color' }),
      ).toBeInTheDocument();
    });

    const [firstMoreOptions] = view.getAllByRole('button', {
      name: 'More options',
    });
    fireEvent.click(firstMoreOptions);
    fireEvent.click(view.getByRole('menuitem', { name: 'Change color' }));
    fireEvent.click(view.getByRole('button', { name: 'RED' }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });

    await waitFor(() => {
      expect(view.getByRole('button', { name: 'Sort by color' })).toBeEnabled();
    });
    await waitFor(() => {
      const tags = Array.from(
        document.querySelectorAll('.console-story-list-row'),
      );
      const gray = tags.find(
        (row) =>
          row
            .querySelector('.console-story-name-toggle')
            ?.textContent?.trim() === 'Gray story',
      );
      const redA = tags.find(
        (row) =>
          row
            .querySelector('.console-story-name-toggle')
            ?.textContent?.trim() === 'Red story A',
      );
      expect(
        gray?.querySelector('.console-storytag')?.getAttribute('style'),
      ).toBe(redA?.querySelector('.console-storytag')?.getAttribute('style'));
    });

    const colorCalls = fetchMock.mock.calls.filter(
      ([url, init]) => url === '/api/storycolor' && init?.method === 'POST',
    );
    expect(colorCalls).toHaveLength(1);
    expect(JSON.parse(String(colorCalls[0][1]?.body))).toEqual(
      expect.objectContaining({ storyOptionId: 'st-gray', newColor: 'RED' }),
    );
  });

  it('shows the detail screen for an item that exists only inside a story entry nested items array while the stories tab is active', async () => {
    window.history.replaceState(
      {},
      '',
      '/projects/acme/stories?k=token#item/PVTI_NESTED',
    );
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        const base = listPayload(tab);
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories'
              ? {
                  ...base,
                  stories: [
                    {
                      storyName: 'TDPM Console port',
                      storyOptionId: 'st1',
                      color: 'BLUE',
                      openItemCount: 1,
                      storyViewUrl: null,
                      items: [
                        {
                          number: 777,
                          title: 'Nested story task not in flat items',
                          url: 'https://github.com/o/r/issues/777',
                          repo: 'o/r',
                          nameWithOwner: 'o/r',
                          projectItemId: 'PVTI_NESTED',
                          itemId: 'PVTI_NESTED',
                          isPr: false,
                          relatedOpenPullRequestUrls: [],
                          story: 'TDPM Console port',
                          status: 'Done',
                          agent: null,
                          nextActionDate: null,
                          nextActionHour: null,
                          dependedIssueUrls: [],
                          labels: [],
                          createdAt: '2026-06-18T00:00:00.000Z',
                        },
                      ],
                    },
                  ],
                }
              : base,
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByText('Nested story task not in flat items'),
      ).toBeInTheDocument();
    });
    expect(document.querySelector('.console-detail-screen')).not.toBeNull();
    expect(document.querySelector('.console-story-list-container')).toBeNull();
  });

  it('does not render reorder buttons in the Triage tab', async () => {
    window.history.replaceState({}, '', '/projects/acme/triage?k=token');
    const { queryAllByRole, container } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        container.querySelector(
          '.console-tab-geninfo[title="2026-06-19T00:00:00.000Z"]',
        ),
      ).not.toBeNull();
    });
    expect(queryAllByRole('button', { name: 'Move up' })).toHaveLength(0);
  });
});

const twoItemPrPayload = () => ({
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  storyOptions: [{ id: 'st1', name: 'TDPM Console port', color: 'BLUE' }],
  storyColors: { 'TDPM Console port': { color: 'BLUE' } },
  items: [
    {
      number: 851,
      title: 'Add serveConsole subcommand',
      url: 'https://github.com/o/r/pull/851',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_1',
      itemId: 'PVTI_1',
      isPr: true,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Awaiting Owner',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      executiveSummary: AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY,
      createdAt: '2026-06-17T00:00:00.000Z',
    },
    {
      number: 852,
      title: 'Add server-side console API handlers',
      url: 'https://github.com/o/r/pull/852',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_2',
      itemId: 'PVTI_2',
      isPr: true,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Awaiting Owner',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      executiveSummary: AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY,
      createdAt: '2026-06-17T01:00:00.000Z',
    },
  ],
});

const touchEvent = (
  type: string,
  point: { clientX: number; clientY: number },
  property: 'touches' | 'changedTouches',
): TouchEvent => {
  const event = new Event(type, { bubbles: true }) as TouchEvent;
  Object.defineProperty(event, property, {
    value: [point],
    configurable: true,
  });
  return event;
};

const swipeDetailScreen = (
  element: HTMLElement,
  from: { clientX: number; clientY: number },
  to: { clientX: number; clientY: number },
): void => {
  element.dispatchEvent(touchEvent('touchstart', from, 'touches'));
  element.dispatchEvent(touchEvent('touchmove', to, 'touches'));
  element.dispatchEvent(touchEvent('touchend', to, 'changedTouches'));
};

describe('ConsolePage swipe navigation', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('navigates to the next item on a left swipe of the opened detail screen', async () => {
    const { container, getByText, findByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();
    expect(window.location.hash).toBe('#item/PVTI_1');

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );

    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });
  });

  it('navigates to the previous item on a right swipe of the opened detail screen', async () => {
    const { container, getByText, findByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByText('Add server-side console API handlers'),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add server-side console API handlers'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();
    expect(window.location.hash).toBe('#item/PVTI_2');

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 40, clientY: 100 },
      { clientX: 240, clientY: 110 },
    );

    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_1');
    });
  });
});

describe('ConsolePage auto-advance', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('advances the detail view to the next pending item after an action', async () => {
    jest.useFakeTimers();
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();
      expect(window.location.hash).toBe('#item/PVTI_1');

      fireEvent.click(getByText('Approve & Merge'));

      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('stays on the list when ok & Awaiting Workspace is clicked from the list', async () => {
    jest.useFakeTimers();
    try {
      const { getAllByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
        ).toHaveLength(2);
      });
      expect(window.location.hash).toBe('');

      fireEvent.click(
        getAllByRole('button', { name: 'ok & Awaiting Workspace' })[0],
      );

      act(() => {
        jest.advanceTimersByTime(5100);
      });

      await waitFor(() => {
        expect(window.location.hash).toBe('');
      });
      expect(document.querySelector('.console-detail-screen')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('removes the acted item from the list immediately when ok & Awaiting Workspace is clicked from the list', async () => {
    jest.useFakeTimers();
    try {
      const { getAllByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
        ).toHaveLength(2);
      });

      fireEvent.click(
        getAllByRole('button', { name: 'ok & Awaiting Workspace' })[0],
      );

      await waitFor(() => {
        expect(
          getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
        ).toHaveLength(1);
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('restores the item when Undo is clicked after ok & Awaiting Workspace from the list', async () => {
    jest.useFakeTimers();
    try {
      const { getAllByRole, getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
        ).toHaveLength(2);
      });

      fireEvent.click(
        getAllByRole('button', { name: 'ok & Awaiting Workspace' })[0],
      );

      await waitFor(() => {
        expect(
          getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
        ).toHaveLength(1);
      });

      fireEvent.click(getByRole('button', { name: 'Undo' }));

      await waitFor(() => {
        expect(
          getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
        ).toHaveLength(2);
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

const AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME =
  'Show executive summary & action button on Awaiting Owner list (all projects)';
const AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY =
  'Needs owner decision on rollout plan.';

describe('ConsolePage awaiting owner list visibility setting', () => {
  const installFetchForVisibilitySetting = (): void => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.startsWith('/api/comments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comments: [
              {
                author: 'bot',
                body: AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY,
                createdAt: '2026-06-19T00:00:00.000Z',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    installFetchForVisibilitySetting();
  });

  it('shows the new switch as on by default when Max settings is opened for the first time', async () => {
    const { getByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    await waitFor(() => {
      expect(
        getByRole('switch', {
          name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME,
        }),
      ).toHaveAttribute('aria-checked', 'true');
    });
  });

  it('shows the executive summary text and the ok & Awaiting Workspace button for every prs tab item while the setting is on (default, never changed)', async () => {
    const { getAllByRole, getAllByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
      ).toHaveLength(2);
    });
    await waitFor(() => {
      expect(
        getAllByText(AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY),
      ).toHaveLength(2);
    });
  });

  it('turning the switch off and saving removes the executive summary and the ok & Awaiting Workspace button from the prs tab list, persists the setting, and keeps the title clickable', async () => {
    const {
      getByText,
      getByRole,
      getAllByRole,
      queryAllByRole,
      queryByRole,
      queryAllByText,
      getByLabelText,
    } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getAllByRole('button', { name: 'ok & Awaiting Workspace' }),
      ).toHaveLength(2);
    });

    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    const toggle = await waitFor(() =>
      getByRole('switch', { name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME }),
    );
    fireEvent.click(toggle);
    fireEvent.click(getByLabelText('Save max settings'));

    await waitFor(() => {
      expect(queryByRole('dialog', { name: 'Max settings' })).toBeNull();
    });

    const stored = localStorage.getItem(
      'tdpm-awaiting-owner-list-visibility-settings',
    );
    expect(stored).not.toBeNull();
    expect(JSON.parse(stored as string)).toEqual({
      showExecutiveSummaryAndActionButton: false,
    });

    await waitFor(() => {
      expect(
        queryAllByRole('button', { name: 'ok & Awaiting Workspace' }),
      ).toHaveLength(0);
    });
    expect(
      queryAllByText(AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY),
    ).toHaveLength(0);
    expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();

    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(window.location.hash).toBe('#item/PVTI_1');
  });

  it('keeps the todo-by-human tab list showing zero ok & Awaiting Workspace buttons when the setting is off (no regression on other tabs)', async () => {
    localStorage.setItem(
      'tdpm-awaiting-owner-list-visibility-settings',
      JSON.stringify({ showExecutiveSummaryAndActionButton: false }),
    );
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    installFetch();
    const { getByText, queryAllByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByText('Notify finished issue preparation'),
      ).toBeInTheDocument();
    });
    expect(
      queryAllByRole('button', { name: 'ok & Awaiting Workspace' }),
    ).toHaveLength(0);
  });

  it('shows the switch still off after reopening Max settings on a fresh render (simulated page reload) when the setting was saved off', async () => {
    localStorage.setItem(
      'tdpm-awaiting-owner-list-visibility-settings',
      JSON.stringify({ showExecutiveSummaryAndActionButton: false }),
    );
    const { getByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    await waitFor(() => {
      expect(
        getByRole('switch', {
          name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME,
        }),
      ).toHaveAttribute('aria-checked', 'false');
    });
  });

  it('discards an unsaved toggle when Max settings is closed with the close button, reverting to on when reopened', async () => {
    const { getByText, getByRole, getByLabelText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    const toggle = await waitFor(() =>
      getByRole('switch', { name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME }),
    );
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(getByLabelText('Close max settings'));

    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    await waitFor(() => {
      expect(
        getByRole('switch', {
          name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME,
        }),
      ).toHaveAttribute('aria-checked', 'true');
    });
  });

  it('keeps the toggle off and Max settings open with an error when turning the switch off and the max settings save fails', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.startsWith('/api/comments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comments: [
              {
                author: 'bot',
                body: AWAITING_OWNER_LIST_VISIBILITY_COMMENT_BODY,
                createdAt: '2026-06-19T00:00:00.000Z',
              },
            ],
          }),
        };
      }
      if (url === '/api/projectsettings') {
        return {
          ok: false,
          status: 500,
          text: async () => 'Internal Server Error',
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { getByText, getByRole, getByLabelText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });

    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    const toggle = await waitFor(() =>
      getByRole('switch', { name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME }),
    );
    fireEvent.click(toggle);
    fireEvent.click(getByLabelText('Save max settings'));

    await waitFor(() => {
      expect(getByRole('alert').textContent).toBe('Internal Server Error');
    });

    expect(getByRole('dialog', { name: 'Max settings' })).toBeInTheDocument();
    expect(
      getByRole('switch', { name: AWAITING_OWNER_LIST_VISIBILITY_SWITCH_NAME }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  describe('comment fold settings in Max settings', () => {
    it('shows the saved comment fold counts when Max settings opens', async () => {
      localStorage.setItem(
        'tdpm-comment-fold-settings',
        JSON.stringify({ oldestCount: 3, latestCount: 4 }),
      );
      const { getByText, getByRole, getByLabelText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Open max settings' }));
      await waitFor(() => {
        expect(getByLabelText('Oldest')).toHaveValue(3);
      });
      expect(getByLabelText('Latest')).toHaveValue(4);
    });

    it('saves the edited comment fold counts to localStorage when Save max settings is clicked', async () => {
      const { getByText, getByRole, getByLabelText, queryByRole } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Open max settings' }));
      const oldest = await waitFor(() => getByLabelText('Oldest'));
      fireEvent.change(oldest, { target: { value: '5' } });
      fireEvent.click(getByLabelText('Save max settings'));
      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Max settings' })).toBeNull();
      });
      const stored = localStorage.getItem('tdpm-comment-fold-settings');
      expect(JSON.parse(stored as string)).toEqual({
        oldestCount: 5,
        latestCount: 2,
      });
    });

    it('discards unsaved comment fold edits when Max settings is closed and reopened', async () => {
      const { getByText, getByRole, getByLabelText, queryByRole } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Open max settings' }));
      const oldest = await waitFor(() => getByLabelText('Oldest'));
      fireEvent.change(oldest, { target: { value: '9' } });
      fireEvent.click(getByLabelText('Close max settings'));
      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Max settings' })).toBeNull();
      });
      fireEvent.click(getByRole('button', { name: 'Open max settings' }));
      await waitFor(() => {
        expect(getByLabelText('Oldest')).toHaveValue(2);
      });
      expect(localStorage.getItem('tdpm-comment-fold-settings')).toBeNull();
    });

    it('does not render the comment fold inputs in the timer dialog', async () => {
      const { getByText, getByRole, queryByLabelText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Timer' }));
      expect(queryByLabelText('Oldest')).toBeNull();
      expect(queryByLabelText('Latest')).toBeNull();
    });
  });
});

describe('ConsolePage scroll reset', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('resets the window scroll position to the top when an item is opened', async () => {
    const scrollTo = jest.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    const { getByText, findByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });

    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  it('resets the window scroll position to the top on each item switch', async () => {
    const scrollTo = jest.fn();
    window.scrollTo = scrollTo as unknown as typeof window.scrollTo;
    const { container, getByText, findByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });

    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();
    scrollTo.mockClear();

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );

    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });
    expect(scrollTo).toHaveBeenCalledWith({ top: 0 });
  });

  it('updates the timer bar remaining time every second when an active timer is present', async () => {
    jest.useFakeTimers();
    const endsAt = new Date(Date.now() + 900 * 1000).toISOString();
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(listMatch[1]),
            timerEndsAt: endsAt,
            timerTotalSeconds: 1800,
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => expect(getByRole('progressbar')).toBeInTheDocument());
      const bar = getByRole('progressbar');
      const initialValueNow = bar.getAttribute('aria-valuenow');
      act(() => {
        jest.advanceTimersByTime(1001);
      });
      await waitFor(() => {
        expect(bar.getAttribute('aria-valuenow')).not.toBe(initialValueNow);
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage comment composer isolation', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (url.includes('/api/comment')) {
        const requestBody =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as { body: string })
            : { body: '' };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comment: {
              author: 'you',
              body: requestBody.body,
              createdAt: '2026-06-19T02:00:00.000Z',
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('does not show a comment posted on one item under the next item', async () => {
    const {
      container,
      getByText,
      findByText,
      getByPlaceholderText,
      queryByText,
    } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });

    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'first item only comment' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(getByText('first item only comment')).toBeInTheDocument();
    });

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );

    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });
    expect(queryByText('first item only comment')).toBeNull();
  });
});

describe('ConsolePage draft preservation', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      void init;
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('restores the typed text when returning to a task after navigating away', async () => {
    const { container, getByText, findByText, getByPlaceholderText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });

    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'work in progress' },
    });

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();

    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });

    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 40, clientY: 100 },
      { clientX: 240, clientY: 110 },
    );
    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
        'work in progress',
      );
    });
  });

  it('shows a thrown upload error after the user has navigated to another task', async () => {
    let rejectUpload!: (reason: unknown) => void;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (url === '/api/upload') {
        return new Promise((_, reject) => {
          rejectUpload = reject;
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const {
      container,
      getByText,
      getByLabelText,
      getByPlaceholderText,
      findByText,
    } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    const textarea = await waitFor(() =>
      getByPlaceholderText('Leave a comment…'),
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('first.png')] },
    });
    await waitFor(() => {
      expect(rejectUpload).toBeDefined();
      expect(textarea).toHaveValue('\n\n\n![uploading first.png]()\n');
    });

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });

    rejectUpload(new Error('page thrown upload failure'));
    expect(await findByText(/page thrown upload failure/)).toBeVisible();
    const persistedDrafts = JSON.parse(
      localStorage.getItem('console-comment-drafts') ?? '[]',
    ) as [string, string][];
    expect(persistedDrafts).not.toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          'https://github.com/o/r/pull/851',
          expect.stringContaining('uploading'),
        ]),
      ]),
    );
  });

  it('shows a thrown upload error after the user has returned to the same task', async () => {
    let rejectUpload!: (reason: unknown) => void;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (url === '/api/upload') {
        return new Promise((_, reject) => {
          rejectUpload = reject;
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const {
      container,
      getByText,
      getByLabelText,
      getByPlaceholderText,
      findByText,
    } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    const textarea = await waitFor(() =>
      getByPlaceholderText('Leave a comment…'),
    );
    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [createUploadTestFile('first.png')] },
    });
    await waitFor(() => {
      expect(rejectUpload).toBeDefined();
      expect(textarea).toHaveValue('\n\n\n![uploading first.png]()\n');
    });

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });

    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 40, clientY: 100 },
      { clientX: 240, clientY: 110 },
    );
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_1');
    });

    rejectUpload(new Error('page return thrown upload failure'));
    expect(await findByText(/page return thrown upload failure/)).toBeVisible();
    const persistedDrafts = JSON.parse(
      localStorage.getItem('console-comment-drafts') ?? '[]',
    ) as [string, string][];
    expect(persistedDrafts).not.toEqual(
      expect.arrayContaining([
        expect.arrayContaining([
          'https://github.com/o/r/pull/851',
          expect.stringContaining('uploading'),
        ]),
      ]),
    );
  });

  it('restores the draft present at click time when Undo is clicked after Comment & Awaiting Workspace, once the task is reopened', async () => {
    jest.useFakeTimers();
    try {
      const { container, getByText, findByText, getByPlaceholderText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'should survive undo' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));

      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });

      fireEvent.click(getByText('Undo'));

      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 1000);
      });

      const postCalls = (global.fetch as jest.Mock).mock.calls.filter(
        ([, init]: [string, RequestInit | undefined]) =>
          init?.method === 'POST',
      );
      expect(postCalls.length).toBe(0);

      const detailScreen = container.querySelector('.console-detail-screen');
      expect(detailScreen).not.toBeNull();

      swipeDetailScreen(
        detailScreen as HTMLElement,
        { clientX: 40, clientY: 100 },
        { clientX: 240, clientY: 110 },
      );
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_1');
      });

      await waitFor(() => {
        expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
          'should survive undo',
        );
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('leaves the comment input empty once the task is reopened after Comment & Awaiting Workspace commits for real without Undo', async () => {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (init?.method === 'POST' && url.endsWith('/api/comment')) {
        const requestBody = JSON.parse(String(init.body)) as { body: string };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comment: {
              id: 7,
              author: 'you',
              body: requestBody.body,
              createdAt: '2026-06-19T02:00:00.000Z',
            },
          }),
        };
      }
      if (init?.method === 'POST' && url.endsWith('/api/triage')) {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    jest.useFakeTimers();
    try {
      const { getByText, findByText, getByPlaceholderText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'posted for real' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));

      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });

      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS - 100);
      });
      await act(async () => {
        jest.advanceTimersByTime(200);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          fetchMock.mock.calls.some(
            ([callUrl, callInit]) =>
              String(callUrl).endsWith('/api/comment') &&
              (callInit as RequestInit | undefined)?.method === 'POST',
          ),
        ).toBe(true);
      });

      await act(async () => {
        window.location.hash = '#item/PVTI_1';
        window.dispatchEvent(new Event('hashchange'));
      });
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_1');
      });

      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
      });
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage comment draft reload persistence', () => {
  const installDraftReloadFetch = (): void => {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (url.includes('/api/comment')) {
        const requestBody =
          typeof init?.body === 'string'
            ? (JSON.parse(init.body) as { body: string })
            : { body: '' };
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comment: {
              author: 'you',
              body: requestBody.body,
              createdAt: '2026-06-19T02:00:00.000Z',
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    installDraftReloadFetch();
  });

  it('keeps the rejected comment in the submit queue with its reason, and not in the composer, when the rejection arrives after the owner has moved to another item', async () => {
    const triage: { answer?: () => void } = {};
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (init?.method === 'POST' && url.endsWith('/api/triage')) {
        return new Promise((resolve) => {
          triage.answer = () =>
            resolve({
              ok: false,
              status: 400,
              text: async () =>
                JSON.stringify({
                  error:
                    'Status changed since this action was queued: expected "Todo" but the issue\'s Status is now "Done". Please re-check the issue and act again.',
                  commentPosted: false,
                }),
              json: async () => ({}),
            });
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    jest.useFakeTimers();
    try {
      const { getByText, findByText, getByPlaceholderText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'survives the project switch' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });

      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS - 100);
      });
      await act(async () => {
        jest.advanceTimersByTime(200);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(triage.answer).toBeDefined();
      });
      expect(window.location.hash).toBe('#item/PVTI_2');

      await act(async () => {
        triage.answer?.();
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(async () => {
        expect(await readDurableSubmits()).toContainEqual(
          expect.objectContaining({
            failedReason: expect.any(String),
            composerDraftBody: 'survives the project switch',
          }),
        );
      });

      await act(async () => {
        window.location.hash = '#item/PVTI_1';
        window.dispatchEvent(new Event('hashchange'));
      });
      await waitFor(() => {
        expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not put the rejected comment back in the composer when the owner is back on the acted item and the rejection arrives', async () => {
    const triage: { answer?: () => void } = {};
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () =>
            listMatch[1] === 'prs'
              ? twoItemPrPayload()
              : { ...twoItemPrPayload(), items: [] },
        };
      }
      if (init?.method === 'POST' && url.endsWith('/api/triage')) {
        return new Promise((resolve) => {
          triage.answer = () =>
            resolve({
              ok: false,
              status: 400,
              text: async () =>
                JSON.stringify({
                  error:
                    'Status changed since this action was queued: expected "Todo" but the issue\'s Status is now "Done". Please re-check the issue and act again.',
                  commentPosted: false,
                }),
              json: async () => ({}),
            });
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    jest.useFakeTimers();
    try {
      const { getByText, findByText, getByPlaceholderText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'shown after the rejection' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });

      act(() => {
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS - 100);
      });
      await act(async () => {
        jest.advanceTimersByTime(200);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() => {
        expect(triage.answer).toBeDefined();
      });

      await act(async () => {
        window.location.hash = '#item/PVTI_1';
        window.dispatchEvent(new Event('hashchange'));
      });
      await waitFor(() => {
        expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
      });

      await act(async () => {
        triage.answer?.();
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(async () => {
        expect(await readDurableSubmits()).toContainEqual(
          expect.objectContaining({
            failedReason: expect.any(String),
            composerDraftBody: 'shown after the rejection',
          }),
        );
      });
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the undone comment in the composer when the owner is back on the acted item and presses Undo', async () => {
    jest.useFakeTimers();
    try {
      const { getByText, findByText, getByPlaceholderText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'undone text' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });

      await act(async () => {
        window.location.hash = '#item/PVTI_1';
        window.dispatchEvent(new Event('hashchange'));
      });
      await waitFor(() => {
        expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
      });

      fireEvent.click(getByText('Undo'));

      await waitFor(() => {
        expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
          'undone text',
        );
      });
    } finally {
      jest.useRealTimers();
    }
  });
  it('shows the same unsent draft text for the task that held it after the page is unmounted and remounted (simulated reload)', async () => {
    const { getByText, findByText, getByPlaceholderText, unmount } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'typed just before the page reloaded' },
    });

    unmount();
    installDraftReloadFetch();

    const reloaded = render(<ConsolePage />);
    expect(await reloaded.findByText('Approve & Merge')).toBeInTheDocument();
    expect(reloaded.getByPlaceholderText('Leave a comment…')).toHaveValue(
      'typed just before the page reloaded',
    );
  });

  it("keeps each task's own unsent draft separate, for two tasks each holding a different draft, after a simulated reload", async () => {
    const { container, getByText, findByText, getByPlaceholderText, unmount } =
      render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'draft for task one' },
    });

    const detailScreen = container.querySelector('.console-detail-screen');
    expect(detailScreen).not.toBeNull();
    swipeDetailScreen(
      detailScreen as HTMLElement,
      { clientX: 240, clientY: 100 },
      { clientX: 40, clientY: 110 },
    );
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_2');
    });

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'draft for task two' },
    });

    unmount();
    installDraftReloadFetch();

    const reloaded = render(<ConsolePage />);
    await waitFor(() => {
      expect(reloaded.getByPlaceholderText('Leave a comment…')).toHaveValue(
        'draft for task two',
      );
    });

    const reloadedDetailScreen = reloaded.container.querySelector(
      '.console-detail-screen',
    );
    expect(reloadedDetailScreen).not.toBeNull();
    swipeDetailScreen(
      reloadedDetailScreen as HTMLElement,
      { clientX: 40, clientY: 100 },
      { clientX: 240, clientY: 110 },
    );
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_1');
    });
    expect(reloaded.getByPlaceholderText('Leave a comment…')).toHaveValue(
      'draft for task one',
    );
  });

  it('shows an empty comment field for a task that never held an unsent draft', async () => {
    const { getByText, findByText, getByPlaceholderText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(
        getByText('Add server-side console API handlers'),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add server-side console API handlers'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
  });

  it('does not restore a draft after a simulated reload once its comment was submitted successfully', async () => {
    const { getByText, findByText, getByPlaceholderText, unmount } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'about to be submitted' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(getByText('about to be submitted')).toBeInTheDocument();
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue('');
    });

    unmount();
    installDraftReloadFetch();

    const reloaded = render(<ConsolePage />);
    await waitFor(() => {
      expect(reloaded.getByText('Approve & Merge')).toBeInTheDocument();
    });
    expect(reloaded.getByPlaceholderText('Leave a comment…')).toHaveValue('');
  });

  it('does not retain typed text in the task-creation dialog after a simulated reload', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const storiesTabPayload = () => ({
      ...listPayload('stories'),
      defaultNameWithOwner: 'o/r',
    });
    const installStoriesFetch = (): void => {
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'stories' ? storiesTabPayload() : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;
    };
    installStoriesFetch();

    const { getByRole, getByPlaceholderText, queryByRole, unmount } = render(
      <ConsolePage />,
    );

    await waitFor(() => {
      expect(getByRole('button', { name: '+ Add task' })).toBeInTheDocument();
    });

    fireEvent.click(getByRole('button', { name: '+ Add task' }));
    await waitFor(() => {
      expect(
        getByRole('dialog', { name: 'Add task to TDPM Console port' }),
      ).toBeInTheDocument();
    });

    fireEvent.change(getByPlaceholderText('Issue title'), {
      target: { value: 'typed into the task creation dialog' },
    });
    fireEvent.click(getByRole('button', { name: 'Cancel' }));

    await waitFor(() => {
      expect(
        queryByRole('dialog', { name: 'Add task to TDPM Console port' }),
      ).toBeNull();
    });

    unmount();
    installStoriesFetch();

    const reloaded = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        reloaded.getByRole('button', { name: '+ Add task' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(reloaded.getByRole('button', { name: '+ Add task' }));
    await waitFor(() => {
      expect(
        reloaded.getByRole('dialog', { name: 'Add task to TDPM Console port' }),
      ).toBeInTheDocument();
    });
    expect(reloaded.getByPlaceholderText('Issue title')).toHaveValue('');
  });

  it('continues to accept typed comment text with no error indicator, and still shows that text after navigating to another task and back within the page, when localStorage.setItem throws', async () => {
    const { container, getByText, findByText, getByPlaceholderText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    expect(await findByText('Approve & Merge')).toBeInTheDocument();

    const setItemSpy = jest
      .spyOn(Storage.prototype, 'setItem')
      .mockImplementation(() => {
        throw new Error('simulated failure');
      });
    const errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
    try {
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'typed while storage writes are throwing' },
      });

      expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
        'typed while storage writes are throwing',
      );
      expect(container.querySelector('.console-error-toast')).toBeNull();
      expect(container.querySelector('.console-composer-error')).toBeNull();
      expect(getByText('Approve & Merge')).toBeInTheDocument();

      const detailScreen = container.querySelector('.console-detail-screen');
      expect(detailScreen).not.toBeNull();

      swipeDetailScreen(
        detailScreen as HTMLElement,
        { clientX: 240, clientY: 100 },
        { clientX: 40, clientY: 110 },
      );
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });

      swipeDetailScreen(
        detailScreen as HTMLElement,
        { clientX: 40, clientY: 100 },
        { clientX: 240, clientY: 110 },
      );
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_1');
      });

      expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
        'typed while storage writes are throwing',
      );
    } finally {
      setItemSpy.mockRestore();
      errorSpy.mockRestore();
    }
  });
});

describe('ConsolePage auto-advance tab', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    installFetch();
  });

  it('auto-advances from Todo by human to Awaiting Owner after the active tab is driven to zero', async () => {
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByText('Notify finished issue preparation'),
        ).toBeInTheDocument();
      });

      fireEvent.click(getByText('Notify finished issue preparation'));
      fireEvent.click(await findByText('Close'));

      act(() => {
        jest.advanceTimersByTime(5100);
      });

      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      expect(
        within(tabBar())
          .getByText('Awaiting Owner')
          .closest('a')
          ?.getAttribute('aria-current'),
      ).toBe('page');
    } finally {
      jest.useRealTimers();
    }
  });

  it('renders the gear button in the tab bar', async () => {
    const { getByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    const gearBtn = getByRole('button', { name: 'Timer' });
    expect(gearBtn).toBeInTheDocument();
    expect(gearBtn.closest('nav.console-tabbar')).not.toBeNull();
  });

  it('opens the settings dialog when the gear button is clicked', async () => {
    const { getByText, getByRole, queryByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    expect(queryByRole('dialog')).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Timer' }));
    expect(getByRole('dialog')).toBeInTheDocument();
    expect(getByRole('dialog')).toHaveAttribute('aria-label', 'Timer');
  });

  it('re-fetches the project list when Settings opens after the initial load failed', async () => {
    const baseFetch = global.fetch as unknown as (
      url: string,
      options?: RequestInit,
    ) => Promise<unknown>;
    let projectListCalls = 0;
    global.fetch = jest.fn(async (url: string, options?: RequestInit) => {
      if (url === '/api/projects') {
        projectListCalls += 1;
        if (projectListCalls === 1) {
          return { ok: false, status: 503, json: async () => ({}) };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return baseFetch(url, options);
    }) as unknown as typeof fetch;

    const { getByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    await waitFor(() => {
      expect(projectListCalls).toBe(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    fireEvent.click(getByRole('button', { name: 'Timer' }));
    expect(projectListCalls).toBe(2);
    const dialog = getByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByText('acme')).toBeInTheDocument();
    });
    expect(within(dialog).queryByRole('alert')).toBeNull();
  });

  it('renders the max settings button in the tab bar', async () => {
    const { getByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    const maxBtn = getByRole('button', { name: 'Open max settings' });
    expect(maxBtn).toBeInTheDocument();
    expect(maxBtn.closest('nav.console-tabbar')).not.toBeNull();
  });

  it('renders the max settings button with the gear icon', async () => {
    const { getByText, getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    const maxBtn = getByRole('button', { name: 'Open max settings' });
    expect(maxBtn.textContent?.trim()).toBe('⚙');
  });

  it('shows the max settings button even when no project is selected', async () => {
    window.history.replaceState({}, '', '/');
    const { getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('button', { name: 'Open max settings' }),
      ).toBeInTheDocument();
    });
  });

  it('opens the max settings dialog when the max settings button is clicked', async () => {
    const { getByText, getByRole, queryByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    expect(queryByRole('dialog', { name: 'Max settings' })).toBeNull();
    fireEvent.click(getByRole('button', { name: 'Open max settings' }));
    await waitFor(() => {
      expect(getByRole('dialog', { name: 'Max settings' })).toBeInTheDocument();
    });
  });

  it('saves timer settings to localStorage and closes the dialog when Save and Close is clicked', async () => {
    const { getByText, getByRole, queryByRole, getByLabelText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Timer' }));
    fireEvent.click(getByLabelText('Timer Mode'));
    fireEvent.click(getByText('Save and Close'));
    expect(queryByRole('dialog')).toBeNull();
    const stored = localStorage.getItem('tdpm-timer-settings');
    expect(stored).not.toBeNull();
    const parsed: unknown = JSON.parse(stored as string);
    expect(parsed).toMatchObject({ timerMode: true });
  });

  it('redirects to the first project with minutes > 0 when timer mode is on and pjcode is null', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 30 } }),
    );
    installFetch({
      pjcodes: ['acme'],
      actionableCounts: {
        todoByHumanCounts: { acme: 1 },
        awaitingOwnerCounts: {},
      },
    });
    window.history.replaceState({}, '', '/');
    const { navigateReplaceState } = jest.requireMock<{
      navigateReplaceState: jest.Mock;
    }>('../lib/navigation');
    navigateReplaceState.mockClear();
    render(<ConsolePage />);
    await waitFor(() => {
      expect(navigateReplaceState).toHaveBeenCalledWith(
        '/projects/acme/todo-by-human',
      );
    });
  });

  describe('initial project selection when timer mode is on and no project is selected', () => {
    type ProjectsPayload = Record<string, unknown>;

    const navigationPathsAfterProjectListLoads = async (
      projectMinutes: Record<string, number>,
      projectsPayload: ProjectsPayload,
    ): Promise<string[]> => {
      localStorage.setItem(
        'tdpm-timer-settings',
        JSON.stringify({ timerMode: true, projectMinutes }),
      );
      window.history.replaceState({}, '', '/');
      let projectListServed = false;
      global.fetch = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => listPayload(listMatch[1]),
          };
        }
        if (url === '/api/projects') {
          projectListServed = true;
          return {
            ok: true,
            status: 200,
            json: async () => projectsPayload,
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      }) as unknown as typeof fetch;
      const { navigateReplaceState } = jest.requireMock<{
        navigateReplaceState: jest.Mock;
      }>('../lib/navigation');
      navigateReplaceState.mockClear();
      const { unmount } = render(<ConsolePage />);
      await waitFor(() => {
        expect(projectListServed).toBe(true);
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      unmount();
      const navigatedPaths = navigateReplaceState.mock.calls.map(
        (call: [string]) => call[0],
      );
      return [...new Set(navigatedPaths)];
    };

    it('selects the first candidate project holding a positive todo-by-human or awaiting-owner count and skips candidates whose counts are zero or absent', async () => {
      const scenarios: {
        name: string;
        projectMinutes: Record<string, number>;
        projectsPayload: ProjectsPayload;
        expectedPaths: string[];
      }[] = [
        {
          name: 'the first candidate has zero counts and the second has a positive todo-by-human count',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 2 },
              awaitingOwnerCounts: { acme: 0, beta: 0 },
            },
          },
          expectedPaths: ['/projects/beta/todo-by-human'],
        },
        {
          name: 'the first candidate has zero counts and the second has only a positive awaiting-owner count',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 0 },
              awaitingOwnerCounts: { acme: 0, beta: 3 },
            },
          },
          expectedPaths: ['/projects/beta/todo-by-human'],
        },
        {
          name: 'the first candidate is absent from both count records',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { beta: 1 },
              awaitingOwnerCounts: {},
            },
          },
          expectedPaths: ['/projects/beta/todo-by-human'],
        },
        {
          name: 'the first candidate has a positive todo-by-human count and the second also qualifies',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 1, beta: 1 },
              awaitingOwnerCounts: {},
            },
          },
          expectedPaths: ['/projects/acme/todo-by-human'],
        },
        {
          name: 'the first candidate has only a positive awaiting-owner count and the second has a positive todo-by-human count',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 1 },
              awaitingOwnerCounts: { acme: 1, beta: 0 },
            },
          },
          expectedPaths: ['/projects/acme/todo-by-human'],
        },
        {
          name: 'the first candidate has a positive count but zero minutes',
          projectMinutes: { acme: 0, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 1, beta: 1 },
              awaitingOwnerCounts: {},
            },
          },
          expectedPaths: ['/projects/beta/todo-by-human'],
        },
        {
          name: 'only the third candidate has a positive count',
          projectMinutes: { acme: 30, beta: 30, gamma: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta', 'gamma'],
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 0, gamma: 4 },
              awaitingOwnerCounts: { acme: 0, beta: 0, gamma: 0 },
            },
          },
          expectedPaths: ['/projects/gamma/todo-by-human'],
        },
      ];

      const observed: { name: string; navigatedPaths: string[] }[] = [];
      for (const scenario of scenarios) {
        observed.push({
          name: scenario.name,
          navigatedPaths: await navigationPathsAfterProjectListLoads(
            scenario.projectMinutes,
            scenario.projectsPayload,
          ),
        });
      }

      expect(observed).toEqual(
        scenarios.map((scenario) => ({
          name: scenario.name,
          navigatedPaths: scenario.expectedPaths,
        })),
      );
    });

    it('selects no project when no candidate has both positive minutes and a positive todo-by-human or awaiting-owner count', async () => {
      const scenarios: {
        name: string;
        projectMinutes: Record<string, number>;
        projectsPayload: ProjectsPayload;
      }[] = [
        {
          name: 'every candidate has zero todo-by-human and zero awaiting-owner counts',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 0 },
              awaitingOwnerCounts: { acme: 0, beta: 0 },
            },
          },
        },
        {
          name: 'both count records are empty',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: {},
              awaitingOwnerCounts: {},
            },
          },
        },
        {
          name: 'the response carries no actionableCounts',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: { pjcodes: ['acme', 'beta'] },
        },
        {
          name: 'the response carries a null actionableCounts',
          projectMinutes: { acme: 30, beta: 30 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: null,
          },
        },
        {
          name: 'every candidate has a positive count but zero minutes',
          projectMinutes: { acme: 0, beta: 0 },
          projectsPayload: {
            pjcodes: ['acme', 'beta'],
            actionableCounts: {
              todoByHumanCounts: { acme: 1, beta: 1 },
              awaitingOwnerCounts: { acme: 1, beta: 1 },
            },
          },
        },
      ];

      const observed: { name: string; navigatedPaths: string[] }[] = [];
      for (const scenario of scenarios) {
        observed.push({
          name: scenario.name,
          navigatedPaths: await navigationPathsAfterProjectListLoads(
            scenario.projectMinutes,
            scenario.projectsPayload,
          ),
        });
      }

      expect(observed).toEqual(
        scenarios.map((scenario) => ({
          name: scenario.name,
          navigatedPaths: [],
        })),
      );
    });

    it('selects a candidate project when a background project-list re-fetch with unchanged project codes and minutes brings a positive todo-by-human or awaiting-owner count after an initial load that selected no project', async () => {
      const projectMinutes = { acme: 30, beta: 30 };
      const pjcodes = ['acme', 'beta'];
      const scenarios: {
        name: string;
        refetchedProjectsPayload: ProjectsPayload;
      }[] = [
        {
          name: 'the re-fetch gives the second candidate a positive todo-by-human count',
          refetchedProjectsPayload: {
            pjcodes,
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 2 },
              awaitingOwnerCounts: { acme: 0, beta: 0 },
            },
          },
        },
        {
          name: 'the re-fetch gives the second candidate a positive awaiting-owner count',
          refetchedProjectsPayload: {
            pjcodes,
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 0 },
              awaitingOwnerCounts: { acme: 0, beta: 3 },
            },
          },
        },
      ];
      const projectsPayloadWithoutQualifyingCandidate: ProjectsPayload = {
        pjcodes,
        actionableCounts: {
          todoByHumanCounts: { acme: 0, beta: 0 },
          awaitingOwnerCounts: { acme: 0, beta: 0 },
        },
      };
      const { navigateReplaceState } = jest.requireMock<{
        navigateReplaceState: jest.Mock;
      }>('../lib/navigation');

      const observed: {
        name: string;
        pathsBeforeRefetch: string[];
        pathsAfterRefetch: string[];
      }[] = [];
      for (const scenario of scenarios) {
        localStorage.setItem(
          'tdpm-timer-settings',
          JSON.stringify({ timerMode: true, projectMinutes }),
        );
        window.history.replaceState({}, '', '/');
        let projectListFetchCount = 0;
        global.fetch = jest.fn(async (url: string) => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            return {
              ok: true,
              status: 200,
              json: async () => listPayload(listMatch[1]),
            };
          }
          if (url === '/api/projects') {
            projectListFetchCount += 1;
            const servedPayload =
              projectListFetchCount === 1
                ? projectsPayloadWithoutQualifyingCandidate
                : scenario.refetchedProjectsPayload;
            return {
              ok: true,
              status: 200,
              json: async () => servedPayload,
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          };
        }) as unknown as typeof fetch;
        navigateReplaceState.mockClear();
        jest.useFakeTimers({
          doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
        });
        try {
          const { unmount } = render(<ConsolePage />);
          await act(async () => {
            await jest.advanceTimersByTimeAsync(0);
          });
          expect(projectListFetchCount).toBe(1);
          const pathsBeforeRefetch = navigateReplaceState.mock.calls.map(
            (call: [string]) => call[0],
          );
          await act(async () => {
            await jest.advanceTimersByTimeAsync(
              CONSOLE_TAB_REFRESH_INTERVAL_MS,
            );
          });
          expect(projectListFetchCount).toBe(2);
          const pathsAfterRefetch = navigateReplaceState.mock.calls.map(
            (call: [string]) => call[0],
          );
          unmount();
          observed.push({
            name: scenario.name,
            pathsBeforeRefetch,
            pathsAfterRefetch: [...new Set(pathsAfterRefetch)],
          });
        } finally {
          jest.useRealTimers();
        }
      }

      expect(observed).toEqual(
        scenarios.map((scenario) => ({
          name: scenario.name,
          pathsBeforeRefetch: [],
          pathsAfterRefetch: ['/projects/beta/todo-by-human'],
        })),
      );
    });
  });

  it('shows the stories tab badge count as the number of non-GRAY stories', async () => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 3,
                  storyViewUrl: null,
                },
                {
                  storyName: 'regular / workflow improvement',
                  storyOptionId: 'st2',
                  color: 'GRAY',
                  openItemCount: 2,
                  storyViewUrl: null,
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { container } = render(<ConsolePage />);

    await waitFor(() => {
      const tabs = [...container.querySelectorAll('.console-tab')];
      const storiesTab = tabs.find((el) => el.textContent?.includes('Stories'));
      expect(storiesTab).toBeTruthy();
      expect(storiesTab?.querySelector('.console-tab-badge')?.textContent).toBe(
        '1',
      );
    });
  });

  it('shows the queued tab badge count when queued items are present', async () => {
    const queuedItem = {
      number: 900,
      title: 'Queued task waiting',
      url: 'https://github.com/o/r/issues/900',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_900',
      itemId: 'PVTI_900',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Awaiting Workspace',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-06-17T00:00:00.000Z',
    };
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'queued') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...listPayload(''),
              agentOptions: [],
              items: [queuedItem],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { container } = render(<ConsolePage />);

    await waitFor(() => {
      const tabs = [...container.querySelectorAll('.console-tab')];
      const queuedTab = tabs.find((el) => el.textContent?.includes('Queued'));
      expect(queuedTab).toBeTruthy();
      expect(queuedTab?.querySelector('.console-tab-badge')?.textContent).toBe(
        '1',
      );
    });
  });

  it('migrates a stored console-story-show-archived true to showing gray stories when no console-story-hide-archived value is stored', async () => {
    localStorage.setItem('console-story-show-archived', 'true');
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 3,
                  storyViewUrl: null,
                },
                {
                  storyName: 'regular / workflow improvement',
                  storyOptionId: 'st2',
                  color: 'GRAY',
                  openItemCount: 2,
                  storyViewUrl: null,
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { findByText, findByRole } = render(<ConsolePage />);
    expect(
      await findByText('regular / workflow improvement'),
    ).toBeInTheDocument();
    expect(
      await findByRole('switch', { name: 'Hide archived' }),
    ).toHaveAttribute('aria-checked', 'false');
  });

  it('writes false to console-story-hide-archived in localStorage when the Hide archived switch is clicked', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 3,
                  storyViewUrl: null,
                },
                {
                  storyName: 'regular / workflow improvement',
                  storyOptionId: 'st2',
                  color: 'GRAY',
                  openItemCount: 2,
                  storyViewUrl: null,
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { findByRole } = render(<ConsolePage />);
    const archivedSwitch = await findByRole('switch', {
      name: 'Hide archived',
    });
    fireEvent.click(archivedSwitch);
    expect(localStorage.getItem('console-story-hide-archived')).toBe('false');
  });

  it('ignores the retired console-story-show-done key, so Done tasks stay hidden by default', async () => {
    localStorage.setItem('console-story-show-done', 'true');
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              statusOptions: [
                { id: 'done', name: 'Done', color: 'GRAY' },
                { id: 's1', name: 'Awaiting Workspace', color: 'BLUE' },
              ],
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 3,
                  storyViewUrl: null,
                },
                {
                  storyName: 'Completed Story',
                  storyOptionId: 'st3',
                  color: 'BLUE',
                  openItemCount: 1,
                  storyViewUrl: null,
                  items: [
                    {
                      number: 777,
                      title: 'Nested done task',
                      url: 'https://github.com/o/r/issues/777',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_DONE',
                      itemId: 'PVTI_DONE',
                      isPr: false,
                      relatedOpenPullRequestUrls: [],
                      story: 'Completed Story',
                      status: 'Done',
                      agent: null,
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: [],
                      createdAt: '2026-06-18T00:00:00.000Z',
                    },
                  ],
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { findByText, findByRole, queryByRole, container } = render(
      <ConsolePage />,
    );
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    expect(queryByRole('switch', { name: 'Done' })).toBeNull();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).not.toContain('Nested done task');
  });

  it('does not write console-story-show-done to localStorage when another toggle is clicked', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    installFetch();

    const { findByRole } = render(<ConsolePage />);
    fireEvent.click(await findByRole('switch', { name: 'Hide archived' }));
    expect(localStorage.getItem('console-story-hide-archived')).toBe('false');
    expect(localStorage.getItem('console-story-show-done')).toBeNull();
  });

  it('does not render the Archived or Done switches on a non-Stories tab', async () => {
    const { queryByRole, getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    expect(queryByRole('switch', { name: 'Hide archived' })).toBeNull();
    expect(queryByRole('switch', { name: 'Done' })).toBeNull();
  });

  it('renders the Hide archived switch and no Done switch on the Stories tab', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    installFetch();

    const { findByRole, queryByRole } = render(<ConsolePage />);
    expect(
      await findByRole('switch', { name: 'Hide archived' }),
    ).toBeInTheDocument();
    expect(queryByRole('switch', { name: 'Done' })).toBeNull();
  });

  it('renders the new story in the list immediately after handleStoryAdd succeeds without waiting for a poll cycle', async () => {
    jest.useFakeTimers();
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 1,
                  storyViewUrl: null,
                },
              ],
              defaultNameWithOwner: 'o/r',
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/addstory') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            stories: [
              {
                id: 'st1',
                name: 'TDPM Console port',
                color: 'BLUE',
                description: '',
              },
              {
                id: 'st_new',
                name: 'My brand new story',
                color: 'RED',
                description: '',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByRole, getByPlaceholderText, findByText } = render(
      <ConsolePage />,
    );

    await waitFor(() => {
      expect(getByRole('button', { name: 'Add story' })).toBeInTheDocument();
    });

    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'My brand new story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });

    expect(await findByText('My brand new story')).toBeInTheDocument();
  });

  it('preserves the existing stories list when the addstory response has no stories field', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 1,
                  storyViewUrl: null,
                },
              ],
              defaultNameWithOwner: 'o/r',
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/addstory') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByRole, getByPlaceholderText, findByText } = render(
      <ConsolePage />,
    );

    await waitFor(() => {
      expect(getByRole('button', { name: 'Add story' })).toBeInTheDocument();
    });

    expect(await findByText('TDPM Console port')).toBeInTheDocument();

    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'Some new story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));

    expect(await findByText('TDPM Console port')).toBeInTheDocument();
  });

  it('does not navigate to the next project automatically when prs count drops to zero on data refresh in timer mode', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, beta: 30 },
      }),
    );
    let prsCallCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'prs') {
          prsCallCount += 1;
          return {
            ok: true,
            status: 200,
            json: async () =>
              prsCallCount === 1
                ? listPayload('prs')
                : { ...listPayload('prs'), items: [] },
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText, queryByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      await act(async () => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(
          queryByText('Add serveConsole subcommand'),
        ).not.toBeInTheDocument();
      });
      expect(navigatePush).not.toHaveBeenCalledWith('/projects/beta');
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-fetches the project list in the background after 60 seconds while timer mode is enabled', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 30 } }),
    );
    let projectsCallCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        projectsCallCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      await act(async () => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(projectsCallCount).toBeGreaterThanOrEqual(2);
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not navigate away from an open item detail screen when the background project-list re-fetch resolves with a changed project list', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 30 } }),
    );
    window.history.replaceState(
      {},
      '',
      '/projects/acme/failed-preparation?k=token',
    );
    const failedPreparationItem = {
      number: 900,
      title: 'Fix flaky CI step',
      url: 'https://github.com/o/r/issues/900',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_9',
      itemId: 'PVTI_9',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Failed Preparation',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-06-18T00:00:00.000Z',
    };
    const listCallCountByTab: Record<string, number> = {};
    let projectsCallCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        listCallCountByTab[tab] = (listCallCountByTab[tab] ?? 0) + 1;
        if (tab === 'failed-preparation') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...listPayload(tab),
              items: [failedPreparationItem],
            }),
          };
        }
        if (
          (tab === 'prs' || tab === 'todo-by-human') &&
          listCallCountByTab[tab] >= 2
        ) {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ...listPayload(tab), items: [] }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        projectsCallCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () =>
            projectsCallCount === 1
              ? { pjcodes: ['acme'] }
              : {
                  pjcodes: ['acme', 'beta'],
                  actionableCounts: actionableCountsWithBetaTodoByHumanItem,
                },
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();

    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText, container } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Fix flaky CI step')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Fix flaky CI step'));
      await waitFor(() => {
        expect(
          container.querySelector('.console-detail-title-text'),
        ).not.toBeNull();
      });
      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(
        container.querySelector('.console-detail-title-text')?.textContent,
      ).toContain('Fix flaky CI step');
      expect(
        container.querySelector('.console-detail-number')?.textContent,
      ).toBe('#900');

      await act(async () => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(projectsCallCount).toBeGreaterThanOrEqual(2);
        expect(listCallCountByTab.prs).toBeGreaterThanOrEqual(2);
        expect(listCallCountByTab['todo-by-human']).toBeGreaterThanOrEqual(2);
      });

      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(
        container.querySelector('.console-detail-title-text')?.textContent,
      ).toContain('Fix flaky CI step');
      expect(
        container.querySelector('.console-detail-number')?.textContent,
      ).toBe('#900');
      expect(navigatePush).not.toHaveBeenCalledWith(
        '/projects/beta/todo-by-human',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not re-fetch the project list in the background when timer mode is disabled', async () => {
    let projectsCallCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        projectsCallCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      await act(async () => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      expect(projectsCallCount).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('automatically navigates to the next project when the initial load shows no prs or todo items in timer mode', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, beta: 30 },
      }),
    );
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...listPayload(tab), items: [] }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    render(<ConsolePage />);
    await waitFor(() => {
      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
    });
  });

  it('switches within 120 seconds to the first candidate project with actionable items and never to a candidate without any, after the displayed project reaches zero actionable items in timer mode', async () => {
    const automaticSwitchDeadlineMs = 120000;
    const candidateWithoutActionableItems = 'beta';
    const candidateWithActionableItems = 'gamma';
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: {
          acme: 30,
          [candidateWithoutActionableItems]: 30,
          [candidateWithActionableItems]: 30,
        },
      }),
    );
    const displayedProjectFailedPreparationItem = {
      number: 900,
      title: 'Fix flaky CI step',
      url: 'https://github.com/o/r/issues/900',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_9',
      itemId: 'PVTI_9',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Failed Preparation',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-06-18T00:00:00.000Z',
    };
    let displayedProjectTodoByHumanAndAwaitingOwnerAreEmpty = false;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'failed-preparation') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...listPayload(tab),
              items: [displayedProjectFailedPreparationItem],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () =>
            displayedProjectTodoByHumanAndAwaitingOwnerAreEmpty
              ? { ...listPayload(tab), items: [] }
              : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        const displayedProjectActionableCount =
          displayedProjectTodoByHumanAndAwaitingOwnerAreEmpty ? 0 : 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: [
              'acme',
              candidateWithoutActionableItems,
              candidateWithActionableItems,
            ],
            actionableCounts: {
              todoByHumanCounts: {
                acme: displayedProjectActionableCount,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 1,
              },
              awaitingOwnerCounts: {
                acme: displayedProjectActionableCount,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      expect(navigatePush).not.toHaveBeenCalled();

      displayedProjectTodoByHumanAndAwaitingOwnerAreEmpty = true;
      const refreshCount = Math.floor(
        automaticSwitchDeadlineMs / CONSOLE_TAB_REFRESH_INTERVAL_MS,
      );
      for (let refresh = 0; refresh < refreshCount; refresh += 1) {
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
      }

      await waitFor(() => {
        expect(navigatePush).toHaveBeenCalledWith(
          `/projects/${candidateWithActionableItems}/todo-by-human`,
        );
      });
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithoutActionableItems}/todo-by-human`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('switches within 120 seconds to the first candidate project with actionable items after a live refresh removes the auto-opened item from every tab list in timer mode', async () => {
    const automaticSwitchDeadlineMs = 120000;
    const candidateWithoutActionableItems = 'beta';
    const candidateWithActionableItems = 'gamma';
    const autoOpenedItemTitle = 'Notify finished issue preparation';
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: {
          acme: 30,
          [candidateWithoutActionableItems]: 30,
          [candidateWithActionableItems]: 30,
        },
      }),
    );
    let displayedProjectTabListsAreEmpty = false;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        const tabListServesAutoOpenedItem =
          tab === 'todo-by-human' && !displayedProjectTabListsAreEmpty;
        return {
          ok: true,
          status: 200,
          json: async () =>
            tabListServesAutoOpenedItem
              ? listPayload(tab)
              : { ...listPayload(tab), items: [] },
        };
      }
      if (url === '/api/projects') {
        const displayedProjectActionableCount = displayedProjectTabListsAreEmpty
          ? 0
          : 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: [
              'acme',
              candidateWithoutActionableItems,
              candidateWithActionableItems,
            ],
            actionableCounts: {
              todoByHumanCounts: {
                acme: displayedProjectActionableCount,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 1,
              },
              awaitingOwnerCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getByText, queryByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText(autoOpenedItemTitle)).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(window.location.hash).toBe('#item/PVTI_2');
      });
      expect(navigatePush).not.toHaveBeenCalled();

      displayedProjectTabListsAreEmpty = true;
      const refreshCount = Math.floor(
        automaticSwitchDeadlineMs / CONSOLE_TAB_REFRESH_INTERVAL_MS,
      );
      for (let refresh = 0; refresh < refreshCount; refresh += 1) {
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
      }

      await waitFor(() => {
        expect(queryByText(autoOpenedItemTitle)).not.toBeInTheDocument();
        expect(navigatePush).toHaveBeenCalledWith(
          `/projects/${candidateWithActionableItems}/todo-by-human`,
        );
      });
      expect(navigatePush).toHaveBeenCalledTimes(1);
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithoutActionableItems}/todo-by-human`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not switch projects within 120 seconds while the opened item is still shown in the displayed project, even when the displayed project has zero actionable items in timer mode', async () => {
    const automaticSwitchDeadlineMs = 120000;
    const candidateWithoutActionableItems = 'beta';
    const candidateWithActionableItems = 'gamma';
    const openedItemTitle = 'Fix flaky CI step';
    window.history.replaceState(
      {},
      '',
      '/projects/acme/failed-preparation?k=token#item/PVTI_9',
    );
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: {
          acme: 30,
          [candidateWithoutActionableItems]: 30,
          [candidateWithActionableItems]: 30,
        },
      }),
    );
    const displayedProjectFailedPreparationItem = {
      number: 900,
      title: openedItemTitle,
      url: 'https://github.com/o/r/issues/900',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_9',
      itemId: 'PVTI_9',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Failed Preparation',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-06-18T00:00:00.000Z',
    };
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(tab),
            items:
              tab === 'failed-preparation'
                ? [displayedProjectFailedPreparationItem]
                : [],
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: [
              'acme',
              candidateWithoutActionableItems,
              candidateWithActionableItems,
            ],
            actionableCounts: {
              todoByHumanCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 1,
              },
              awaitingOwnerCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getAllByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getAllByText(openedItemTitle).length).toBeGreaterThan(0);
      });

      const refreshCount = Math.floor(
        automaticSwitchDeadlineMs / CONSOLE_TAB_REFRESH_INTERVAL_MS,
      );
      for (let refresh = 0; refresh < refreshCount; refresh += 1) {
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
      }

      expect(getAllByText(openedItemTitle).length).toBeGreaterThan(0);
      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithoutActionableItems}/todo-by-human`,
      );
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithActionableItems}/todo-by-human`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('switches to the first candidate project with actionable items as soon as the user closes the opened item of a displayed project that has zero actionable items in timer mode', async () => {
    const candidateWithoutActionableItems = 'beta';
    const candidateWithActionableItems = 'gamma';
    const openedItemTitle = 'Fix flaky CI step';
    const openedItemTabLabel = 'Failed Preparation';
    window.history.replaceState(
      {},
      '',
      '/projects/acme/failed-preparation?k=token#item/PVTI_9',
    );
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: {
          acme: 30,
          [candidateWithoutActionableItems]: 30,
          [candidateWithActionableItems]: 30,
        },
      }),
    );
    const displayedProjectFailedPreparationItem = {
      number: 900,
      title: openedItemTitle,
      url: 'https://github.com/o/r/issues/900',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_9',
      itemId: 'PVTI_9',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Failed Preparation',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-06-18T00:00:00.000Z',
    };
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(tab),
            items:
              tab === 'failed-preparation'
                ? [displayedProjectFailedPreparationItem]
                : [],
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: [
              'acme',
              candidateWithoutActionableItems,
              candidateWithActionableItems,
            ],
            actionableCounts: {
              todoByHumanCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 1,
              },
              awaitingOwnerCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getAllByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getAllByText(openedItemTitle).length).toBeGreaterThan(0);
      });
      await waitFor(() => {
        expect(fetchMock).toHaveBeenCalledWith('/api/projects');
      });
      await act(async () => {
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(navigatePush).not.toHaveBeenCalled();

      await act(async () => {
        fireEvent.click(within(tabBar()).getByText(openedItemTabLabel));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(navigatePush).toHaveBeenCalledTimes(1);
      expect(navigatePush).toHaveBeenCalledWith(
        `/projects/${candidateWithActionableItems}/todo-by-human`,
      );
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithoutActionableItems}/todo-by-human`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not switch projects within 120 seconds in timer mode when the active tab list of the displayed project is restored from the local cache without the opened item while the Awaiting Owner and Todo by human lists are live and empty', async () => {
    const automaticSwitchDeadlineMs = 120000;
    const openedItemTitle = 'Fix flaky CI step';
    const activeTabName = 'failed-preparation';
    window.history.replaceState(
      {},
      '',
      `/projects/acme/${activeTabName}?k=token#item/PVTI_9`,
    );
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, beta: 30, gamma: 30 },
      }),
    );
    const displayedProjectFailedPreparationItem = {
      number: 900,
      title: openedItemTitle,
      url: 'https://github.com/o/r/issues/900',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_9',
      itemId: 'PVTI_9',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: 'TDPM Console port',
      status: 'Failed Preparation',
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: '2026-06-18T00:00:00.000Z',
    };
    let activeTabListIsServedOnlyFromCache = false;
    const cacheServingEmptyActiveTabList = {
      put: jest.fn(),
      match: jest.fn(async (url: string) => {
        if (
          !activeTabListIsServedOnlyFromCache ||
          !url.includes(`/${activeTabName}/`)
        ) {
          return undefined;
        }
        return new Response(
          JSON.stringify({ ...listPayload(activeTabName), items: [] }),
          { headers: { 'Content-Type': 'application/json' } },
        );
      }),
    };
    const originalCachesDescriptor = Object.getOwnPropertyDescriptor(
      global,
      'caches',
    );
    Object.defineProperty(global, 'caches', {
      writable: true,
      configurable: true,
      value: { open: jest.fn(async () => cacheServingEmptyActiveTabList) },
    });
    let failedActiveTabRequests = 0;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === activeTabName && activeTabListIsServedOnlyFromCache) {
          failedActiveTabRequests += 1;
          throw new Error('Network unavailable');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(tab),
            items:
              tab === activeTabName
                ? [displayedProjectFailedPreparationItem]
                : [],
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta', 'gamma'],
            actionableCounts: {
              todoByHumanCounts: { acme: 0, beta: 0, gamma: 1 },
              awaitingOwnerCounts: { acme: 0, beta: 0, gamma: 0 },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      const { getAllByText, queryByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getAllByText(openedItemTitle).length).toBeGreaterThan(0);
      });
      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(navigatePush).not.toHaveBeenCalled();

      activeTabListIsServedOnlyFromCache = true;
      const refreshCount = Math.floor(
        automaticSwitchDeadlineMs / CONSOLE_TAB_REFRESH_INTERVAL_MS,
      );
      for (let refresh = 0; refresh < refreshCount; refresh += 1) {
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
      }

      await waitFor(() => {
        expect(failedActiveTabRequests).toBeGreaterThanOrEqual(1);
      });
      expect(getAllByText(openedItemTitle).length).toBeGreaterThan(0);
      expect(queryByText(openedItemTitle)).toBeInTheDocument();
      expect(navigatePush).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      if (originalCachesDescriptor === undefined) {
        delete (global as Record<string, unknown>).caches;
      } else {
        Object.defineProperty(global, 'caches', originalCachesDescriptor);
      }
    }
  });

  it('does not switch projects within 120 seconds in timer mode while the active tab list of the displayed project has not loaded yet and an item of it is selected from the address', async () => {
    const automaticSwitchDeadlineMs = 120000;
    const candidateWithoutActionableItems = 'beta';
    const candidateWithActionableItems = 'gamma';
    const activeTabName = 'failed-preparation';
    window.history.replaceState(
      {},
      '',
      `/projects/acme/${activeTabName}?k=token#item/PVTI_9`,
    );
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: {
          acme: 30,
          [candidateWithoutActionableItems]: 30,
          [candidateWithActionableItems]: 30,
        },
      }),
    );
    const listRequestCountByTab: Record<string, number> = {};
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        listRequestCountByTab[tab] = (listRequestCountByTab[tab] ?? 0) + 1;
        if (tab === activeTabName) {
          throw new Error('Network unavailable');
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...listPayload(tab), items: [] }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: [
              'acme',
              candidateWithoutActionableItems,
              candidateWithActionableItems,
            ],
            actionableCounts: {
              todoByHumanCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 1,
              },
              awaitingOwnerCounts: {
                acme: 0,
                [candidateWithoutActionableItems]: 0,
                [candidateWithActionableItems]: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      render(<ConsolePage />);
      await waitFor(() => {
        expect(listRequestCountByTab[activeTabName]).toBeGreaterThanOrEqual(1);
        expect(listRequestCountByTab.prs).toBeGreaterThanOrEqual(1);
        expect(listRequestCountByTab['todo-by-human']).toBeGreaterThanOrEqual(
          1,
        );
      });
      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(navigatePush).not.toHaveBeenCalled();

      const refreshCount = Math.floor(
        automaticSwitchDeadlineMs / CONSOLE_TAB_REFRESH_INTERVAL_MS,
      );
      for (let refresh = 0; refresh < refreshCount; refresh += 1) {
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
      }

      await waitFor(() => {
        expect(listRequestCountByTab[activeTabName]).toBeGreaterThan(
          refreshCount,
        );
        expect(listRequestCountByTab.prs).toBeGreaterThan(refreshCount);
      });
      expect(window.location.hash).toBe('#item/PVTI_9');
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithoutActionableItems}/todo-by-human`,
      );
      expect(navigatePush).not.toHaveBeenCalledWith(
        `/projects/${candidateWithActionableItems}/todo-by-human`,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not navigate to another project within 150 seconds in timer mode while the displayed project has no todo-by-human items but a positive awaiting-owner count and another project is eligible', async () => {
    const displayedProjectCode = 'acme';
    const eligibleCandidateProjectCode = 'beta';
    const observationDurationMs = 150000;
    const remainderAfterTwoRefreshesMs =
      observationDurationMs - 2 * CONSOLE_TAB_REFRESH_INTERVAL_MS;
    const todoByHumanPathPattern = /^\/projects\/([^/]+)\/todo-by-human/;
    const displayedProjectAwaitingOwnerCount = 3;
    const awaitingOwnerItemTemplate = listPayload('prs').items[0];
    const displayedProjectAwaitingOwnerItems = Array.from(
      { length: displayedProjectAwaitingOwnerCount },
      (_, index) => ({
        ...awaitingOwnerItemTemplate,
        number: 1001 + index,
        title: `Awaiting Owner item ${1001 + index}`,
        url: `https://github.com/o/r/issues/${1001 + index}`,
        isPr: false,
        projectItemId: `PVTI_AWAITING_OWNER_${index}`,
        itemId: `PVTI_AWAITING_OWNER_${index}`,
      }),
    );
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: {
          [displayedProjectCode]: 30,
          [eligibleCandidateProjectCode]: 30,
        },
      }),
    );
    let projectsFetchCount = 0;
    const listFetchCountByTab: Record<string, number> = {};
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        listFetchCountByTab[tab] = (listFetchCountByTab[tab] ?? 0) + 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(tab),
            items: tab === 'prs' ? displayedProjectAwaitingOwnerItems : [],
          }),
        };
      }
      if (url === '/api/projects') {
        projectsFetchCount += 1;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: [displayedProjectCode, eligibleCandidateProjectCode],
            actionableCounts: {
              todoByHumanCounts: {
                [displayedProjectCode]: 0,
                [eligibleCandidateProjectCode]: 1,
              },
              awaitingOwnerCounts: {
                [displayedProjectCode]: displayedProjectAwaitingOwnerCount,
                [eligibleCandidateProjectCode]: 0,
              },
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers({
      doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
    });
    try {
      render(<ConsolePage />);
      await waitFor(() => {
        expect(projectsFetchCount).toBeGreaterThanOrEqual(1);
        expect(listFetchCountByTab.prs).toBeGreaterThanOrEqual(1);
        expect(listFetchCountByTab['todo-by-human']).toBeGreaterThanOrEqual(1);
        expect(
          within(tabBar())
            .getByText('Awaiting Owner')
            .closest('a')
            ?.querySelector('.console-tab-badge')?.textContent,
        ).toBe(String(displayedProjectAwaitingOwnerCount));
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(0);
      });

      const projectsFetchCountAfterEachStep = [projectsFetchCount];
      for (const stepDurationMs of [
        CONSOLE_TAB_REFRESH_INTERVAL_MS,
        CONSOLE_TAB_REFRESH_INTERVAL_MS,
        remainderAfterTwoRefreshesMs,
      ]) {
        await act(async () => {
          await jest.advanceTimersByTimeAsync(stepDurationMs);
        });
        projectsFetchCountAfterEachStep.push(projectsFetchCount);
      }

      expect(projectsFetchCountAfterEachStep[1]).toBeGreaterThan(
        projectsFetchCountAfterEachStep[0],
      );
      expect(projectsFetchCountAfterEachStep[2]).toBeGreaterThan(
        projectsFetchCountAfterEachStep[1],
      );
      expect(
        within(tabBar()).getByRole('button', { name: displayedProjectCode }),
      ).toBeInTheDocument();
      const navigatedToOtherProjectTodoByHumanPaths = navigatePush.mock.calls
        .map((call: [string]) => call[0])
        .filter((path) => {
          const match = path.match(todoByHumanPathPattern);
          return match !== null && match[1] !== displayedProjectCode;
        });
      expect(navigatedToOtherProjectTodoByHumanPaths).toEqual([]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('navigates to the next project immediately when a completing action is queued after the project timer elapses, before the undo grace period ends or the write is sent', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    const fetchMock = jest.fn(
      async (url: string, init?: { method?: string }) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => listPayload(listMatch[1]),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pjcodes: ['acme', 'beta'],
              actionableCounts: actionableCountsWithBetaTodoByHumanItem,
            }),
          };
        }
        void init;
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.click(getByText('Approve & Merge'));

      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
      expect(navigatePush).toHaveBeenCalledTimes(1);
      const postCallsBeforeGraceElapses = fetchMock.mock.calls.filter(
        (call) => call[1]?.method === 'POST',
      );
      expect(postCallsBeforeGraceElapses.length).toBe(0);

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not navigate to another project when a new task is created after the project timer elapses while a task is open, and keeps that task open', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(listMatch[1]),
            defaultNameWithOwner: 'o/r',
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            issueUrl: 'https://github.com/example/repo/issues/99',
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText, getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const dialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(dialog).getByLabelText('Title'), {
        target: { value: 'Follow-up task created from an open task' },
      });
      fireEvent.change(within(dialog).getByLabelText('Body'), {
        target: { value: 'Follow-up body' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(navigatePush).not.toHaveBeenCalled();
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not navigate to another project when a fleet task is created after the project timer elapses while a task is open, and keeps that task open', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(listMatch[1]),
            defaultNameWithOwner: 'o/r',
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            fleetTaskCreateUrl: 'https://github.com/example/repo/issues/new',
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            issueUrl: 'https://github.com/example/repo/issues/99',
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText, getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Follow-up fleet task created from an open task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await jest.advanceTimersByTimeAsync(10000);
      });

      expect(navigatePush).not.toHaveBeenCalled();
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('navigates to the next project immediately when a completing action is queued after DEFAULT_TIMER_MINUTES elapses for an unconfigured project, before the undo grace period ends', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { beta: 5 } }),
    );
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(16 * 60 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.click(getByText('Approve & Merge'));

      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');

      act(() => {
        jest.advanceTimersByTime(5100);
      });
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('navigates immediately when the timer has elapsed and shows the error toast on the already-switched-to screen without navigating back when the write later fails', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      if (init?.method === 'POST') {
        return {
          ok: false,
          status: 500,
          text: async () => JSON.stringify({ error: 'merge failed' }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();

      fireEvent.click(getByText('Add serveConsole subcommand'));
      fireEvent.click(await findByText('Approve & Merge'));

      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
      expect(navigatePush).toHaveBeenCalledTimes(1);

      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getByText(/^Operation failed:/)).toBeInTheDocument();
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not navigate again when a retried write succeeds after the timer-elapsed project switch already navigated once', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    let postCallCount = 0;
    global.fetch = jest.fn(async (url: string, init?: { method?: string }) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      if (init?.method === 'POST') {
        postCallCount += 1;
        if (postCallCount === 1) {
          return {
            ok: false,
            status: 500,
            text: async () => JSON.stringify({ error: 'merge failed' }),
          };
        }
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();

      fireEvent.click(getByText('Add serveConsole subcommand'));
      fireEvent.click(await findByText('Approve & Merge'));

      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
      expect(navigatePush).toHaveBeenCalledTimes(1);

      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(getByText(/^Operation failed:/)).toBeInTheDocument();
      expect(postCallCount).toBe(1);
      expect(navigatePush).toHaveBeenCalledTimes(1);

      await act(async () => {
        fireEvent.click(getByText('Retry'));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(postCallCount).toBe(2);
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not send the write, but does not undo the already-occurred project switch, when the action is undone within the grace period even though the timer had already elapsed', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    const fetchMock = jest.fn(
      async (url: string, init?: { method?: string }) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => listPayload(listMatch[1]),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pjcodes: ['acme', 'beta'],
              actionableCounts: actionableCountsWithBetaTodoByHumanItem,
            }),
          };
        }
        void init;
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    jest.useFakeTimers({ now: 0 });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();
      fireEvent.click(getByText('Approve & Merge'));

      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');

      fireEvent.click(getByText('Undo'));

      act(() => {
        jest.advanceTimersByTime(6000);
      });

      const postCalls = fetchMock.mock.calls.filter(
        (call) => call[1]?.method === 'POST',
      );
      expect(postCalls.length).toBe(0);
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not send the write, but does not undo the already-occurred project switch, when the action is undone within the grace period even though completing it would have brought the remaining count to zero', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, beta: 30 },
      }),
    );
    const fetchMock = jest.fn(
      async (url: string, init?: { method?: string }) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'todo-by-human'
                ? { ...listPayload(tab), items: [] }
                : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              pjcodes: ['acme', 'beta'],
              actionableCounts: actionableCountsWithBetaTodoByHumanItem,
            }),
          };
        }
        void init;
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      },
    );
    global.fetch = fetchMock as unknown as typeof fetch;
    const mountTime = Date.parse('2026-06-19T00:01:00.000Z');
    jest.useFakeTimers({ now: mountTime });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();
      fireEvent.click(getByText('Approve & Merge'));

      await act(async () => {
        await settlePersistence();
      });
      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');

      fireEvent.click(getByText('Undo'));

      act(() => {
        jest.advanceTimersByTime(6000);
      });

      const postCalls = fetchMock.mock.calls.filter(
        (call) => call[1]?.method === 'POST',
      );
      expect(postCalls.length).toBe(0);
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('navigates exactly once, immediately, when the timer-elapsed condition and the remaining-count-zero condition both hold for the same newly enqueued action', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
    );
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'todo-by-human'
              ? { ...listPayload(tab), items: [] }
              : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const mountTime = Date.parse('2026-06-19T00:01:00.000Z');
    jest.useFakeTimers({ now: mountTime });
    try {
      const { getByText, findByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      jest.setSystemTime(mountTime + 61 * 1000);
      const { navigatePush } = jest.requireMock<{
        navigatePush: jest.Mock;
      }>('../lib/navigation');
      navigatePush.mockClear();

      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      fireEvent.click(getByText('Approve & Merge'));

      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
      expect(navigatePush).toHaveBeenCalledTimes(1);

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage story-labeled item Delete Story button', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        const base = listPayload(tab);
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'todo-by-human'
              ? {
                  ...base,
                  items: [
                    {
                      number: 999,
                      title: 'TDPM Console port story issue',
                      url: 'https://github.com/o/r/issues/999',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_ST1',
                      itemId: 'PVTI_ST1',
                      isPr: false,
                      relatedOpenPullRequestUrls: [],
                      story: 'TDPM Console port',
                      status: 'Todo by human',
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: ['story'],
                      createdAt: '2026-06-18T00:00:00.000Z',
                    },
                  ],
                }
              : base,
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
  });

  it('shows Delete Story in the danger zone when a story-labeled item matching a story entry is selected', async () => {
    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('TDPM Console port story issue')).toBeInTheDocument();
    });
    fireEvent.click(getByText('TDPM Console port story issue'));
    await waitFor(() => {
      expect(getByText('⚠')).toBeInTheDocument();
    });
    fireEvent.click(getByText('⚠'));
    await waitFor(() => {
      expect(getByText('Delete Story')).toBeInTheDocument();
    });
  });

  it('does not show Delete Story in the danger zone when the selected item has no story label', async () => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { getByText, queryByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByText('Notify finished issue preparation'),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByText('Notify finished issue preparation'));
    await waitFor(() => {
      expect(getByText('⚠')).toBeInTheDocument();
    });
    fireEvent.click(getByText('⚠'));
    expect(queryByText('Delete Story')).toBeNull();
  });

  it('advances to the next pending item instead of returning to the list after Delete Story', async () => {
    jest.useFakeTimers();
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        const base = listPayload(tab);
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'todo-by-human'
              ? {
                  ...base,
                  items: [
                    {
                      number: 999,
                      title: 'TDPM Console port story issue',
                      url: 'https://github.com/o/r/issues/999',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_ST1',
                      itemId: 'PVTI_ST1',
                      isPr: false,
                      relatedOpenPullRequestUrls: [],
                      story: 'TDPM Console port',
                      status: 'Todo by human',
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: ['story'],
                      createdAt: '2026-06-18T00:00:00.000Z',
                    },
                    {
                      number: 1000,
                      title: 'Next task after story deletion',
                      url: 'https://github.com/o/r/issues/1000',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_NT2',
                      itemId: 'PVTI_NT2',
                      isPr: false,
                      relatedOpenPullRequestUrls: [],
                      story: 'TDPM Console port',
                      status: 'Todo by human',
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: [],
                      createdAt: '2026-06-18T00:00:01.000Z',
                    },
                  ],
                }
              : base,
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/deletestory') {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;

    const { getByText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('TDPM Console port story issue')).toBeInTheDocument();
    });
    fireEvent.click(getByText('TDPM Console port story issue'));
    await waitFor(() => {
      expect(getByText('⚠')).toBeInTheDocument();
    });
    fireEvent.click(getByText('⚠'));
    await waitFor(() => {
      expect(getByText('Delete Story')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Delete Story'));
    await waitFor(() => {
      expect(getByText('Keep child tasks')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Keep child tasks'));

    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });
    await waitFor(() => {
      expect(window.location.hash).toBe('#item/PVTI_NT2');
    });
    const deleteStoryCall = (
      fetchMock.mock.calls as unknown as [string, { body: string }][]
    ).find(([url]) => url === '/api/deletestory');
    if (deleteStoryCall === undefined)
      throw new Error('expected a request to /api/deletestory');
    expect(JSON.parse(deleteStoryCall[1].body)).toEqual({
      pjcode: 'acme',
      storyOptionId: expect.any(String),
      acceptsInProgress: true,
      actionId: expect.any(String),
    });
  });
});

describe('ConsolePage task creation action queue', () => {
  const storiesTabPayload = () => ({
    ...listPayload('stories'),
    defaultNameWithOwner: 'o/r',
  });

  const blockedCreateReleases: Array<() => void> = [];

  const installFetchWithBlockingCreate = (): jest.Mock => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories' ? storiesTabPayload() : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/createissue') {
        // Held until the test ends: releaseBlockedCreates settles it, so a
        // later test's flush of the shared persisted queue is not stuck behind it.
        return new Promise<unknown>((resolve) => {
          blockedCreateReleases.push(() =>
            resolve({
              ok: false,
              status: 400,
              json: async () => ({ ok: false, error: 'released at test end' }),
            }),
          );
        });
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const installFetchWithFailingCreate = (): jest.Mock => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories' ? storiesTabPayload() : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: false,
          status: 500,
          json: async () => ({
            ok: false,
            issueCreated: false,
            error: 'Failed to create the task. Please try again.',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  afterEach(() => {
    for (const release of blockedCreateReleases.splice(0)) release();
  });

  it('closes the create-task dialog immediately when Create is pressed, before postConsoleCreateIssue resolves', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithBlockingCreate();
      const { queryByRole, getByRole, getByLabelText } = render(
        <ConsolePage />,
      );

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'My new task' },
      });

      fireEvent.click(getByRole('button', { name: 'Create' }));

      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows a task-created undo toast immediately after Create is pressed', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithBlockingCreate();
      const { queryByText, getByRole, getByLabelText } = render(
        <ConsolePage />,
      );

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'My new task' },
      });

      fireEvent.click(getByRole('button', { name: 'Create' }));

      await waitFor(() => {
        expect(
          queryByText(/Creating task — "My new task"/),
        ).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not call postConsoleCreateIssue when Undo is clicked within 5 seconds', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installFetchWithBlockingCreate();
      const { getByRole, getByLabelText } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'My new task' },
      });

      fireEvent.click(getByRole('button', { name: 'Create' }));

      await waitFor(() => {
        expect(getByRole('button', { name: 'Undo' })).toBeInTheDocument();
      });

      fireEvent.click(getByRole('button', { name: 'Undo' }));

      act(() => {
        jest.advanceTimersByTime(6000);
      });

      const createIssueCalls = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/createissue',
      );
      expect(createIssueCalls.length).toBe(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends a page-submitted create once when the queue flush runs while that create is in flight', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installFetchWithBlockingCreate();
      const { getByRole, getByLabelText } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'My new task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await settlePersistence();
      });

      act(() => {
        jest.advanceTimersByTime(6000);
      });
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        await flushPersistedConsoleActions();
        await settlePersistence();
      });

      const createIssueCalls = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/createissue',
      );
      expect(createIssueCalls.length).toBe(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('calls postConsoleCreateIssue once after 5 seconds elapse without Undo', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'stories' ? storiesTabPayload() : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              issueUrl: 'https://github.com/o/r/issues/100',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole, getByLabelText } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'My new task' },
      });

      fireEvent.click(getByRole('button', { name: 'TDPM Console port' }));
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await settlePersistence();
      });

      act(() => {
        jest.advanceTimersByTime(4900);
      });

      const createCallsBefore = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/createissue',
      );
      expect(createCallsBefore.length).toBe(0);

      await act(async () => {
        jest.advanceTimersByTime(200);
        await Promise.resolve();
        await Promise.resolve();
      });

      const createCallsAfter = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/createissue',
      );
      expect(createCallsAfter.length).toBe(1);
      const createBody = JSON.parse(
        (createCallsAfter[0] as unknown as [string, RequestInit])[1]
          .body as string,
      ) as { storyName: string; body: string | null };
      expect(createBody.storyName).toBe('TDPM Console port');
      expect(createBody.body).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes body from dialog to postConsoleCreateIssue when body is filled in', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'stories' ? storiesTabPayload() : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              issueUrl: 'https://github.com/o/r/issues/100',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole, getByLabelText } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'Task with body text' },
      });
      fireEvent.change(getByLabelText('Body'), {
        target: { value: 'This is the task body' },
      });

      fireEvent.click(getByRole('button', { name: 'TDPM Console port' }));
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await settlePersistence();
      });

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      const createCallsAfter = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/createissue',
      );
      expect(createCallsAfter.length).toBe(1);
      const createBody = JSON.parse(
        (createCallsAfter[0] as unknown as [string, RequestInit])[1]
          .body as string,
      ) as { storyName: string; body: string | null };
      expect(createBody.storyName).toBe('TDPM Console port');
      expect(createBody.body).toBe('This is the task body');
    } finally {
      jest.useRealTimers();
    }
  });

  it('renders an SVG icon inside the Create new task button', async () => {
    installFetchWithBlockingCreate();
    const { getByRole } = render(<ConsolePage />);

    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });

    const button = getByRole('button', { name: 'Create new task' });
    expect(button.querySelector('svg')).toBeInTheDocument();
  });

  it('opens IssueCreateModalDialog with title and story pre-filled when Edit is clicked after story task creation failure', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories' ? storiesTabPayload() : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: false,
          status: 500,
          text: async () => '',
          json: async () => ({}),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByRole, getByPlaceholderText } = render(<ConsolePage />);

    await waitFor(() => {
      expect(getByRole('button', { name: '+ Add task' })).toBeInTheDocument();
    });

    fireEvent.click(getByRole('button', { name: '+ Add task' }));

    await waitFor(() => {
      expect(
        getByRole('dialog', { name: 'Add task to TDPM Console port' }),
      ).toBeInTheDocument();
    });

    fireEvent.change(getByPlaceholderText('Issue title'), {
      target: { value: 'My draft task' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));

    await waitFor(
      () => {
        expect(getByRole('button', { name: 'Edit' })).toBeInTheDocument();
      },
      { timeout: 5000 },
    );

    fireEvent.click(getByRole('button', { name: 'Edit' }));

    await waitFor(() => {
      expect(
        getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });

    const fullDialog = getByRole('dialog', { name: 'Create new task' });
    expect(within(fullDialog).getByLabelText('Title')).toHaveValue(
      'My draft task',
    );
    expect(
      within(fullDialog).getByRole('button', {
        name: /TDPM Console port/,
        pressed: true,
      }),
    ).toBeInTheDocument();
  });

  it('reopens the header create-task dialog with retained values and the failure reason when the project-destination create request fails after the undo window elapses', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFailingCreate();
      const { getByRole } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Failing project task' },
      });
      fireEvent.change(within(openDialog).getByLabelText('Body'), {
        target: { value: 'Failing project body' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', {
          name: /TDPM Console port/,
        }),
      );
      fireEvent.click(
        within(openDialog).getByRole('button', { name: /^developer$/i }),
      );

      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(
        () => {
          expect(
            getByRole('dialog', { name: 'Create new task' }),
          ).toBeInTheDocument();
        },
        { timeout: 5000 },
      );
      const reopenedDialog = getByRole('dialog', { name: 'Create new task' });
      expect(within(reopenedDialog).getByLabelText('Title')).toHaveValue(
        'Failing project task',
      );
      expect(within(reopenedDialog).getByLabelText('Body')).toHaveValue(
        'Failing project body',
      );
      expect(
        within(reopenedDialog)
          .getByRole('button', { name: /TDPM Console port/ })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        within(reopenedDialog)
          .getByRole('button', { name: /^developer$/i })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(
        within(reopenedDialog)
          .getByRole('button', { name: 'Project' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(within(reopenedDialog).getByRole('alert').textContent).toBe(
        'Failed to create the task. Please try again.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('reuses the actionId when the owner closes and reopens the create-task dialog after the listing-unavailable notice, and uses a new actionId once the title changes', async () => {
    jest.useFakeTimers();
    try {
      const requestBodies: Array<{ actionId?: string }> = [];
      const fetchMock = jest.fn(
        async (url: string, options?: { body?: string }) => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            const tab = listMatch[1];
            return {
              ok: true,
              status: 200,
              json: async () =>
                tab === 'stories' ? storiesTabPayload() : listPayload(tab),
            };
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            };
          }
          if (url === '/api/createissue') {
            requestBodies.push(
              JSON.parse(options?.body ?? '{}') as { actionId?: string },
            );
            return {
              ok: false,
              status: 500,
              json: async () => ({
                ok: false,
                listingUnavailable: true,
                error: 'Failed to create the task. Please try again.',
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          };
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      const openCreateDialog = async (): Promise<void> => {
        fireEvent.click(getByRole('button', { name: 'Create new task' }));
        await waitFor(() => {
          expect(
            getByRole('dialog', { name: 'Create new task' }),
          ).toBeInTheDocument();
        });
      };

      const submitWithTitle = async (title: string): Promise<void> => {
        const dialog = getByRole('dialog', { name: 'Create new task' });
        fireEvent.change(within(dialog).getByLabelText('Title'), {
          target: { value: title },
        });
        fireEvent.change(within(dialog).getByLabelText('Body'), {
          target: { value: 'Reopened body' },
        });
        for (const name of [/TDPM Console port/, /^developer$/i]) {
          const option = within(dialog).getByRole('button', { name });
          if (option.getAttribute('aria-pressed') !== 'true') {
            fireEvent.click(option);
          }
        }
        fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30000);
        });
      };

      const closeCreateDialog = (): void => {
        const dialog = getByRole('dialog', { name: 'Create new task' });
        fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      };

      await openCreateDialog();
      await submitWithTitle('Reopened listing task');
      expect(document.body.textContent ?? '').toMatch(/could not be reached/i);
      const firstActionId = requestBodies[0].actionId;
      const requestsAfterFirstSubmit = requestBodies.length;

      closeCreateDialog();
      await openCreateDialog();
      await submitWithTitle('Reopened listing task');

      expect(requestBodies.length).toBeGreaterThan(requestsAfterFirstSubmit);
      expect(requestBodies[requestsAfterFirstSubmit].actionId).toBe(
        firstActionId,
      );
      const requestsAfterSecondSubmit = requestBodies.length;

      closeCreateDialog();
      await openCreateDialog();
      await submitWithTitle('Changed reopened task');

      expect(requestBodies.length).toBeGreaterThan(requestsAfterSecondSubmit);
      expect(requestBodies[requestsAfterSecondSubmit].actionId).not.toBe(
        firstActionId,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows no created notice, no error toast and no failure dialog, and logs the failed attachment, when an upload fails after the issue was created', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const issueUrl = 'https://github.com/example/repo/issues/77';
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'stories' ? storiesTabPayload() : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ ok: true, issueUrl }),
          };
        }
        if (url === '/api/upload') {
          return {
            ok: false,
            status: 500,
            text: async () => 'upload failed',
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Created with failing attachment' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', { name: /TDPM Console port/ }),
      );
      fireEvent.click(
        within(openDialog).getByRole('button', { name: /^developer$/i }),
      );

      const testFile = new File(['x'], 'attachment.png', {
        type: 'image/png',
      });
      (
        testFile as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
      ).arrayBuffer = async () => new Uint8Array([120]).buffer;
      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [testFile],
        configurable: true,
      });
      await act(async () => {
        fireEvent.change(fileInput);
      });
      await waitFor(() => {
        expect(
          document.querySelector('.console-task-create-dialog-file-name'),
        ).toBeInTheDocument();
      });

      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(document.body.textContent ?? '').not.toMatch(/was created, but/);
      expect(document.querySelector('.console-error-toast')).toBeNull();
      expect(document.querySelector('.console-create-issue-notice')).toBeNull();
      const loggedMessages = consoleErrorSpy.mock.calls.map((call) =>
        call.map(String).join(' '),
      );
      expect(
        loggedMessages.some(
          (message) =>
            hasUrlToken(message, issueUrl) &&
            message.includes('attachment.png') &&
            message.includes('retried automatically'),
        ),
      ).toBe(true);
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('does not claim a task was created in the error banner when postConsoleCreateIssue itself fails', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFailingCreate();
      const { getByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Pure creation failure task' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(
        () => {
          expect(
            container.querySelector('.console-error-toast-message'),
          ).not.toBeNull();
        },
        { timeout: 5000 },
      );
      const toastTitle = container.querySelector('.console-error-toast-title');
      const toastMessage = container.querySelector(
        '.console-error-toast-message',
      );
      expect(toastTitle?.textContent ?? '').not.toContain('Task created');
      expect(toastMessage?.textContent ?? '').not.toContain('Task created');
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows no created notice and logs the failed attachment, and shows no failure dialog, when the upload fails after an incomplete create step', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'stories' ? storiesTabPayload() : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              ok: false,
              issueCreated: true,
              issueUrl: 'https://github.com/example/repo/issues/77',
              failedStep: 'updateStory',
              error: 'story update failed',
            }),
          };
        }
        if (url === '/api/upload') {
          return {
            ok: false,
            status: 500,
            text: async () => 'upload failed',
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Task with a failing attachment' },
      });
      fireEvent.change(within(openDialog).getByLabelText('Body'), {
        target: { value: 'Body text for the retried task' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', { name: /TDPM Console port/ }),
      );
      fireEvent.click(
        within(openDialog).getByRole('button', { name: /^developer$/i }),
      );

      const testFile = new File(['x'], 'attachment.png', {
        type: 'image/png',
      });
      (
        testFile as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
      ).arrayBuffer = async () => new Uint8Array([120]).buffer;
      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [testFile],
        configurable: true,
      });
      await act(async () => {
        fireEvent.change(fileInput);
      });
      await waitFor(() => {
        expect(
          document.querySelector('.console-task-create-dialog-file-name'),
        ).toBeInTheDocument();
      });

      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(
        document.querySelector('.console-error-toast-retry'),
      ).not.toBeNull();
      expect(document.body.textContent ?? '').not.toMatch(/was created, but/);
      expect(document.querySelector('.console-create-issue-notice')).toBeNull();
      const loggedMessages = consoleErrorSpy.mock.calls.map((call) =>
        call.map(String).join(' '),
      );
      expect(
        loggedMessages.some(
          (message) =>
            hasUrlToken(message, 'https://github.com/example/repo/issues/77') &&
            message.includes('attachment.png'),
        ),
      ).toBe(true);

      const createIssueCalls = fetchMock.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      ) as unknown as Array<[string, RequestInit]>;
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const createRequestBodies = createIssueCalls.map(
        ([, options]: [string, RequestInit]) =>
          JSON.parse(options.body as string) as { actionId?: string },
      );
      expect(
        createRequestBodies.every(
          (requestBody) =>
            requestBody.actionId === createRequestBodies[0].actionId,
        ),
      ).toBe(true);
      const uploadCalls = fetchMock.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/upload',
      );
      expect(uploadCalls).toHaveLength(1);
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  type CreateScenarioResponses = {
    create: { ok: boolean; status: number; body: Record<string, unknown> };
    upload: { ok: boolean; status: number; body: unknown } | null;
    comment: { ok: boolean; status: number; body: Record<string, unknown> };
  };

  const CREATE_SCENARIO_ISSUE_URL = 'https://github.com/example/repo/issues/88';

  const createdResponse = {
    ok: true,
    status: 200,
    body: { ok: true, issueUrl: CREATE_SCENARIO_ISSUE_URL },
  };

  const incompleteStepResponse = {
    ok: false,
    status: 500,
    body: {
      ok: false,
      issueCreated: true,
      issueUrl: CREATE_SCENARIO_ISSUE_URL,
      failedStep: 'updateStory',
      error: 'story update failed',
    },
  };

  const commentPostedResponse = {
    ok: true,
    status: 200,
    body: {
      ok: true,
      comment: {
        id: 1,
        author: 'bot',
        body: 'x',
        createdAt: '2026-06-19T00:00:00.000Z',
      },
    },
  };

  const installCreateScenarioFetch = (
    responses: CreateScenarioResponses,
  ): jest.Mock => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories' ? storiesTabPayload() : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      const scripted =
        url === '/api/createissue'
          ? responses.create
          : url === '/api/upload'
            ? responses.upload
            : url === '/api/comment'
              ? responses.comment
              : null;
      if (scripted !== null) {
        return {
          ok: scripted.ok,
          status: scripted.status,
          json: async () => scripted.body,
          text: async () => JSON.stringify(scripted.body),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const submitCreateScenarioTask = async (
    attachmentName: string | null,
  ): Promise<void> => {
    const { getByRole } = screen;
    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });
    fireEvent.click(getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(
        getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    const openDialog = getByRole('dialog', { name: 'Create new task' });
    fireEvent.change(within(openDialog).getByLabelText('Title'), {
      target: { value: 'Scenario task' },
    });
    fireEvent.click(
      within(openDialog).getByRole('button', { name: /TDPM Console port/ }),
    );
    fireEvent.click(
      within(openDialog).getByRole('button', { name: /^developer$/i }),
    );
    if (attachmentName !== null) {
      const testFile = new File(['x'], attachmentName, { type: 'image/png' });
      (
        testFile as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
      ).arrayBuffer = async () => new Uint8Array([120]).buffer;
      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [testFile],
        configurable: true,
      });
      await act(async () => {
        fireEvent.change(fileInput);
      });
      await waitFor(() => {
        expect(
          document.querySelector('.console-task-create-dialog-file-name'),
        ).toBeInTheDocument();
      });
    }
    fireEvent.click(within(openDialog).getByRole('button', { name: 'Create' }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30000);
    });
  };

  const createNoticeText = (): string | null =>
    document.querySelector('.console-create-issue-notice')?.textContent ?? null;

  it('shows no created notice when only a post-creation step of a task without files is incomplete', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: incompleteStepResponse,
        upload: null,
        comment: commentPostedResponse,
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask(null);

      expect(createNoticeText()).toBeNull();
      expect(
        consoleErrorSpy.mock.calls.some((call) =>
          hasUrlToken(call.map(String).join(' '), CREATE_SCENARIO_ISSUE_URL),
        ),
      ).toBe(true);
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('keeps showing the created notice when the summary comment fails to post', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: createdResponse,
        upload: { ok: true, status: 200, body: { markdown: '![a.png](u)' } },
        comment: {
          ok: false,
          status: 500,
          body: { ok: false, error: 'comment endpoint down' },
        },
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask('a.png');

      const noticeText = createNoticeText();
      expect(noticeText).toContain(CREATE_SCENARIO_ISSUE_URL);
      expect(noticeText).toContain('The summary comment failed to post');
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('keeps showing the created notice with only the permanent sentence when an attachment fails permanently', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: createdResponse,
        upload: {
          ok: false,
          status: 400,
          body: { error: 'file is not an accepted type' },
        },
        comment: commentPostedResponse,
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask('huge.png');

      const noticeText = createNoticeText();
      expect(noticeText).toContain(CREATE_SCENARIO_ISSUE_URL);
      expect(noticeText).toContain('will not be retried');
      expect(noticeText).toContain('huge.png');
      expect(noticeText).not.toContain('retried automatically');
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('clears a shown created notice when that task is reported delivered and keeps it for another task', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: createdResponse,
        upload: {
          ok: false,
          status: 400,
          body: { error: 'file is not an accepted type' },
        },
        comment: commentPostedResponse,
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask('huge.png');
      expect(createNoticeText()).toContain(CREATE_SCENARIO_ISSUE_URL);

      act(() => {
        publishConsoleCreateTaskDelivered(
          'https://github.com/example/repo/issues/999',
        );
      });
      expect(createNoticeText()).toContain(CREATE_SCENARIO_ISSUE_URL);

      act(() => {
        publishConsoleCreateTaskDelivered(CREATE_SCENARIO_ISSUE_URL);
      });
      expect(createNoticeText()).toBeNull();
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('keeps showing the unconfirmed-creation text of a resumed task even when a delivery is reported', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: {
          ok: false,
          status: 500,
          body: {
            ok: false,
            listingUnavailable: true,
            error: 'Failed to create the task. Please try again.',
          },
        },
        upload: null,
        comment: commentPostedResponse,
      });
      localStorage.setItem(
        'tdpm-console.pendingCreateTask',
        JSON.stringify({
          actionId: 'resume-unconfirmed',
          pjcode: 'acme',
          nameWithOwner: 'o/r',
          title: 'Resumed unconfirmed task',
          storyName: '',
          agentOptionId: null,
          body: null,
        }),
      );
      render(<ConsolePage />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(createNoticeText()).toMatch(/could not be reached/i);

      act(() => {
        publishConsoleCreateTaskDelivered(CREATE_SCENARIO_ISSUE_URL);
      });
      expect(createNoticeText()).toMatch(/could not be reached/i);
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('shows no notice for a resumed task with an incomplete step and logs it with console.error', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: incompleteStepResponse,
        upload: null,
        comment: commentPostedResponse,
      });
      localStorage.setItem(
        'tdpm-console.pendingCreateTask',
        JSON.stringify({
          actionId: 'resume-incomplete',
          pjcode: 'acme',
          nameWithOwner: 'o/r',
          title: 'Resumed incomplete task',
          storyName: '',
          agentOptionId: null,
          body: null,
        }),
      );
      render(<ConsolePage />);
      await act(async () => {
        await jest.advanceTimersByTimeAsync(30000);
      });

      expect(createNoticeText()).toBeNull();
      expect(
        consoleErrorSpy.mock.calls.some((call) =>
          hasUrlToken(call.map(String).join(' '), CREATE_SCENARIO_ISSUE_URL),
        ),
      ).toBe(true);
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('reopens the create dialog with the permanent sentence when an attachment fails permanently in the header dialog flow', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: createdResponse,
        upload: {
          ok: false,
          status: 400,
          body: { error: 'file is not an accepted type' },
        },
        comment: commentPostedResponse,
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask('huge.png');

      const dialog = screen.getByRole('dialog', { name: 'Create new task' });
      expect(dialog.textContent ?? '').toContain('will not be retried');
      expect(dialog.textContent ?? '').not.toContain('retried automatically');
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('reopens the create dialog with the comment failure when the summary comment fails to post in the header dialog flow', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: createdResponse,
        upload: { ok: true, status: 200, body: { markdown: '![a.png](u)' } },
        comment: {
          ok: false,
          status: 500,
          body: { ok: false, error: 'comment endpoint down' },
        },
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask('a.png');

      const dialog = screen.getByRole('dialog', { name: 'Create new task' });
      expect(dialog.textContent ?? '').toContain(
        'The summary comment failed to post',
      );
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('reopens the create dialog with the unconfirmed text when the creation cannot be confirmed in the header dialog flow', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      installCreateScenarioFetch({
        create: {
          ok: false,
          status: 500,
          body: {
            ok: false,
            listingUnavailable: true,
            error: 'Failed to create the task. Please try again.',
          },
        },
        upload: null,
        comment: commentPostedResponse,
      });
      render(<ConsolePage />);
      await submitCreateScenarioTask(null);

      const dialog = screen.getByRole('dialog', { name: 'Create new task' });
      expect(dialog.textContent ?? '').toMatch(/could not be reached/i);
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('does not cross-contaminate attachments between two tasks when the second is created while the first commit is still in-flight', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.fn(
        async (url: string, options?: { body?: string }) => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            const tab = listMatch[1];
            return {
              ok: true,
              status: 200,
              json: async () =>
                tab === 'stories' ? storiesTabPayload() : listPayload(tab),
            };
          }
          if (url === '/api/projects') {
            return {
              ok: true,
              status: 200,
              json: async () => ({ pjcodes: ['acme'] }),
            };
          }
          if (url === '/api/createissue') {
            const requestBody = JSON.parse(options?.body ?? '{}') as {
              title: string;
            };
            const issueUrl =
              requestBody.title === 'Task A'
                ? 'https://github.com/o/r/issues/801'
                : 'https://github.com/o/r/issues/802';
            return {
              ok: true,
              status: 200,
              json: async () => ({ issueUrl }),
            };
          }
          if (url === '/api/upload') {
            const requestBody = JSON.parse(options?.body ?? '{}') as {
              fileName: string;
            };
            return {
              ok: true,
              status: 200,
              json: async () => ({
                markdown: `![${requestBody.fileName}](https://example.com/${requestBody.fileName})`,
              }),
            };
          }
          if (url === '/api/comment') {
            const requestBody = JSON.parse(options?.body ?? '{}') as {
              url: string;
              body: string;
            };
            return {
              ok: true,
              status: 200,
              json: async () => ({
                comment: {
                  id: 1,
                  author: 'bot',
                  body: requestBody.body,
                  createdAt: '2026-06-19T00:00:00.000Z',
                },
              }),
            };
          }
          return {
            ok: true,
            status: 200,
            json: async () => ({ body: '# body' }),
          };
        },
      );
      global.fetch = fetchMock as unknown as typeof fetch;

      const attachFile = async (fileName: string): Promise<void> => {
        const testFile = new File(['x'], fileName, { type: 'image/png' });
        (
          testFile as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
        ).arrayBuffer = async () => new Uint8Array([120]).buffer;
        const fileInput = document.querySelector(
          'input[type="file"]',
        ) as HTMLInputElement;
        Object.defineProperty(fileInput, 'files', {
          value: [testFile],
          configurable: true,
        });
        await act(async () => {
          fireEvent.change(fileInput);
        });
        await waitFor(() => {
          expect(
            document.querySelector('.console-task-create-dialog-file-name'),
          ).toBeInTheDocument();
        });
      };

      const { getByRole, queryByRole } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const dialogA = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(dialogA).getByLabelText('Title'), {
        target: { value: 'Task A' },
      });
      await attachFile('a.png');

      fireEvent.click(within(dialogA).getByRole('button', { name: 'Create' }));

      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const dialogB = getByRole('dialog', { name: 'Create new task' });
      expect(within(dialogB).getByLabelText('Title')).toHaveValue('');
      fireEvent.change(within(dialogB).getByLabelText('Title'), {
        target: { value: 'Task B' },
      });
      await attachFile('b.png');

      fireEvent.click(within(dialogB).getByRole('button', { name: 'Create' }));

      await waitFor(
        () => {
          expect(
            fetchMock.mock.calls.filter(
              (call) => call[0] === '/api/createissue',
            ),
          ).toHaveLength(2);
        },
        { timeout: 15000 },
      );

      const createIssueCalls = fetchMock.mock.calls.filter(
        (call) => call[0] === '/api/createissue',
      );
      expect(createIssueCalls.length).toBe(2);

      const commentRequestBodies = fetchMock.mock.calls
        .filter((call) => call[0] === '/api/comment')
        .map(
          (call) =>
            JSON.parse(call[1]?.body ?? '{}') as { url: string; body: string },
        );
      const commentForTaskA = commentRequestBodies.find(
        (c) => c.url === 'https://github.com/o/r/issues/801',
      );
      const commentForTaskB = commentRequestBodies.find(
        (c) => c.url === 'https://github.com/o/r/issues/802',
      );

      expect(commentForTaskA?.body ?? '').toContain('a.png');
      expect(commentForTaskA?.body ?? '').not.toContain('b.png');
      expect(commentForTaskB?.body ?? '').toContain('b.png');
      expect(commentForTaskB?.body ?? '').not.toContain('a.png');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage story selection auto-reset', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  it('falls back to No story in the create-task dialog when the selected story disappears from the list', async () => {
    jest.useFakeTimers();
    try {
      let currentStoryOptionId = 'st1';
      let currentStoryName = 'TDPM Console port';
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          if (tab === 'stories') {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                ...listPayload('stories'),
                defaultNameWithOwner: 'o/r',
                stories: [
                  {
                    storyName: currentStoryName,
                    storyOptionId: currentStoryOptionId,
                    color: 'BLUE',
                    openItemCount: 1,
                    storyViewUrl: null,
                  },
                ],
              }),
            };
          }
          return { ok: true, status: 200, json: async () => listPayload(tab) };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));

      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });

      const dialog = getByRole('dialog', { name: 'Create new task' });
      expect(
        within(dialog).getByRole('button', { name: 'No story' }),
      ).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'TDPM Console port' }),
      );
      expect(
        within(dialog)
          .getByText('TDPM Console port')
          .closest('button')
          ?.getAttribute('aria-pressed'),
      ).toBe('true');

      currentStoryOptionId = 'st2';
      currentStoryName = 'New project story';

      await act(async () => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });

      await waitFor(() => {
        expect(
          within(getByRole('dialog', { name: 'Create new task' }))
            .getByRole('button', { name: 'No story' })
            .getAttribute('aria-pressed'),
        ).toBe('true');
      });
      expect(
        within(getByRole('dialog', { name: 'Create new task' }))
          .getByText('New project story')
          .closest('button')
          ?.getAttribute('aria-pressed'),
      ).toBe('false');
    } finally {
      jest.useRealTimers();
    }
  });

  it('pre-selects the first story after a previous create-task submission was reset', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          return {
            ok: true,
            status: 200,
            json: async () =>
              tab === 'stories'
                ? { ...listPayload(tab), defaultNameWithOwner: 'o/r' }
                : listPayload(tab),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              issueUrl: 'https://github.com/o/r/issues/100',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole, getByLabelText } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'First task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));

      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const dialog = getByRole('dialog', { name: 'Create new task' });
      expect(
        within(dialog).getByRole('button', { name: 'No story' }),
      ).toHaveAttribute('aria-pressed', 'true');
      fireEvent.click(
        within(dialog).getByRole('button', { name: 'TDPM Console port' }),
      );
      expect(
        within(dialog)
          .getByText('TDPM Console port')
          .closest('button')
          ?.getAttribute('aria-pressed'),
      ).toBe('true');

      fireEvent.change(within(dialog).getByLabelText('Title'), {
        target: { value: 'Second task' },
      });
      fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
      await act(async () => {
        await settlePersistence();
      });

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      const createIssueCalls = fetchMock.mock.calls.filter(
        (call) => call[0] === '/api/createissue',
      );
      expect(createIssueCalls).toHaveLength(2);
      const secondCreateBody = JSON.parse(
        (createIssueCalls[1] as unknown as [string, RequestInit])[1]
          .body as string,
      ) as { storyName: string };
      expect(secondCreateBody.storyName).toBe('TDPM Console port');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage workflow issue creation', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  const installFetchWithFleetUrl = (
    fleetTaskCreateUrl: string | null,
    createIssueOk = true,
    workflowLists: {
      workflowStoryEntries: unknown[];
      workflowAgentOptions: unknown[];
    } | null = null,
  ) => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories'
              ? { ...listPayload(tab), defaultNameWithOwner: 'o/r' }
              : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () =>
            fleetTaskCreateUrl !== null
              ? {
                  pjcodes: ['acme'],
                  fleetTaskCreateUrl,
                  ...(workflowLists ?? {}),
                }
              : { pjcodes: ['acme'] },
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.startsWith('/api/comments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comments: [
              {
                author: 'bot',
                body: 'Workflow test comment body.',
                createdAt: '2026-06-19T00:00:00.000Z',
              },
            ],
          }),
        };
      }
      if (url === '/api/createissue') {
        if (!createIssueOk) {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              ok: false,
              issueCreated: false,
              error: 'Failed to create the task. Please try again.',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            issueUrl:
              'https://github.com/HiromiShikata/test-secretary-repo/issues/100',
          }),
        };
      }
      if (url === '/api/upload') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            markdown: '![test.png](https://example.com/test.png)',
          }),
        };
      }
      if (url === '/api/comment') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comment: {
              author: 'bot',
              body: '![test.png](https://example.com/test.png)',
              createdAt: '2026-06-19T00:00:00.000Z',
            },
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  };

  it('does not render the create workflow issue button when fleetTaskCreateUrl is null', async () => {
    installFetchWithFleetUrl(null);
    const { getByText, queryAllByTitle } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(getByText('Workflow test comment body.')).toBeInTheDocument();
    });
    expect(
      queryAllByTitle('Create workflow improvement issue from this comment'),
    ).toHaveLength(0);
  });

  it('renders the create workflow issue button on a comment when fleetTaskCreateUrl is non-null', async () => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const { getByText, getAllByTitle } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(
        getAllByTitle('Create workflow improvement issue from this comment')
          .length,
      ).toBeGreaterThan(0);
    });
  });

  it('pre-populates the comment-triggered create-task dialog with empty title and comment body as blockquote prefixed by item url and title', async () => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(
        getAllByTitle('Create workflow improvement issue from this comment')
          .length,
      ).toBeGreaterThan(0);
    });
    const createBtn = getAllByTitle(
      'Create workflow improvement issue from this comment',
    )[0];
    fireEvent.click(createBtn);
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    expect((getByLabelText('Title') as HTMLTextAreaElement).value).toBe('');
    expect((getByLabelText('Body') as HTMLTextAreaElement).value).toBe(
      'https://github.com/o/r/pull/851\n\nAdd serveConsole subcommand\n\n\n\n\n\n> Workflow test comment body.',
    );
  });

  it('closes the comment-triggered dialog and shows undo toast when Create is clicked', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const {
        getByText,
        getAllByTitle,
        getByRole,
        queryByRole,
        getByLabelText,
      } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      await waitFor(() => {
        expect(
          getAllByTitle('Create workflow improvement issue from this comment')
            .length,
        ).toBeGreaterThan(0);
      });
      const createBtn = getAllByTitle(
        'Create workflow improvement issue from this comment',
      )[0];
      fireEvent.click(createBtn);
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'New workflow task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await waitFor(() => {
        expect(queryByRole('dialog')).toBeNull();
      });
      expect(
        getByText(/Creating task — "New workflow task"/),
      ).toBeInTheDocument();
    } finally {
      jest.useRealTimers();
    }
  });

  it('calls postConsoleCreateIssue with correct nameWithOwner after the undo window elapses', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      await waitFor(() => {
        expect(
          getAllByTitle('Create workflow improvement issue from this comment')
            .length,
        ).toBeGreaterThan(0);
      });
      const createBtn = getAllByTitle(
        'Create workflow improvement issue from this comment',
      )[0];
      fireEvent.click(createBtn);
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'My fleet task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.nameWithOwner).toBe(
        'HiromiShikata/test-secretary-repo',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows an error toast when postConsoleCreateIssue fails after the undo window elapses', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
        false,
      );
      const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      await waitFor(() => {
        expect(
          getAllByTitle('Create workflow improvement issue from this comment')
            .length,
        ).toBeGreaterThan(0);
      });
      const createBtn = getAllByTitle(
        'Create workflow improvement issue from this comment',
      )[0];
      fireEvent.click(createBtn);
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'Failing task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(
        () => {
          expect(
            getByText(
              'Operation failed: Failed to create the task. Please try again.',
            ),
          ).toBeInTheDocument();
        },
        { timeout: 5000 },
      );
      const reopenedDialog = getByRole('dialog');
      expect(reopenedDialog).toBeInTheDocument();
      expect(getByLabelText('Title')).toHaveValue('Failing task');
      expect(
        getByRole('button', { name: 'Workflow' }).getAttribute('aria-pressed'),
      ).toBe('true');
      expect(within(reopenedDialog).getByRole('alert').textContent).toBe(
        'Failed to create the task. Please try again.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes storyName and agentOptionId to postConsoleCreateIssue when selected in comment dialog', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      await waitFor(() => {
        expect(
          getAllByTitle('Create workflow improvement issue from this comment')
            .length,
        ).toBeGreaterThan(0);
      });
      const createBtn = getAllByTitle(
        'Create workflow improvement issue from this comment',
      )[0];
      fireEvent.click(createBtn);
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      const dialog = getByRole('dialog');
      fireEvent.click(within(dialog).getByText('developer'));
      fireEvent.click(within(dialog).getByText('TDPM Console port'));
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'Story agent task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.storyName).toBe('TDPM Console port');
      expect(requestBody.agentOptionId).toBe('ag1');
    } finally {
      jest.useRealTimers();
    }
  });

  type FleetScenario = {
    create: { ok: boolean; status: number; body: Record<string, unknown> };
    upload: { ok: boolean; status: number; body: unknown } | null;
    comment: { ok: boolean; status: number; body: Record<string, unknown> };
  };

  const FLEET_SCENARIO_ISSUE_URL = 'https://github.com/example/repo/issues/91';

  const fleetIncompleteStep = {
    ok: false,
    status: 500,
    body: {
      ok: false,
      issueCreated: true,
      issueUrl: FLEET_SCENARIO_ISSUE_URL,
      failedStep: 'updateStory',
      error: 'story update failed',
    },
  };

  const fleetCommentPosted = {
    ok: true,
    status: 200,
    body: {
      ok: true,
      comment: {
        id: 1,
        author: 'bot',
        body: 'x',
        createdAt: '2026-06-19T00:00:00.000Z',
      },
    },
  };

  const submitFleetScenarioTask = async (
    scenario: FleetScenario,
    attachmentName: string | null,
  ): Promise<void> => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const baseFetch = global.fetch as unknown as (
      url: string,
      options?: RequestInit,
    ) => Promise<unknown>;
    global.fetch = jest.fn(async (url: string, options?: RequestInit) => {
      const scripted =
        url === '/api/createissue'
          ? scenario.create
          : url === '/api/upload'
            ? scenario.upload
            : url === '/api/comment'
              ? scenario.comment
              : null;
      if (scripted !== null) {
        return {
          ok: scripted.ok,
          status: scripted.status,
          json: async () => scripted.body,
          text: async () => JSON.stringify(scripted.body),
        };
      }
      return baseFetch(url, options);
    }) as unknown as typeof fetch;
    const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(
        getAllByTitle('Create workflow improvement issue from this comment')
          .length,
      ).toBeGreaterThan(0);
    });
    fireEvent.click(
      getAllByTitle('Create workflow improvement issue from this comment')[0],
    );
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Fleet scenario task' },
    });
    if (attachmentName !== null) {
      const testFile = new File(['x'], attachmentName, { type: 'image/png' });
      (
        testFile as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
      ).arrayBuffer = async () => new Uint8Array([120]).buffer;
      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [testFile],
        configurable: true,
      });
      await act(async () => {
        fireEvent.change(fileInput);
      });
    }
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await act(async () => {
      await settlePersistence();
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(30000);
    });
  };

  const fleetDialogTexts = (): string[] =>
    Array.from(document.querySelectorAll('[role="dialog"]')).map(
      (dialog) => dialog.textContent ?? '',
    );

  it('does not reopen the fleet create dialog or show the automatic retry text when only a post-creation step is incomplete', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      await submitFleetScenarioTask(
        {
          create: fleetIncompleteStep,
          upload: null,
          comment: fleetCommentPosted,
        },
        null,
      );

      expect(screen.queryByRole('dialog')).toBeNull();
      expect(fleetDialogTexts().join(' ')).not.toMatch(/retried automatically/);
      expect(document.querySelector('.console-create-issue-notice')).toBeNull();
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('reopens the fleet create dialog with the unconfirmed text when the creation cannot be confirmed', async () => {
    jest.useFakeTimers();
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      await submitFleetScenarioTask(
        {
          create: {
            ok: false,
            status: 500,
            body: {
              ok: false,
              listingUnavailable: true,
              error: 'Failed to create the task. Please try again.',
            },
          },
          upload: null,
          comment: fleetCommentPosted,
        },
        null,
      );

      expect(screen.getByRole('dialog').textContent ?? '').toMatch(
        /could not be reached/i,
      );
    } finally {
      consoleErrorSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it('shows an undo toast after fleet task dialog is submitted', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const { getByRole, queryByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'My fleet task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await waitFor(() => {
        expect(queryByText(/Creating task/)).toBeInTheDocument();
      });
    } finally {
      jest.useRealTimers();
    }
  });

  it('calls postConsoleCreateIssue with correct nameWithOwner and title when fleet task dialog is submitted', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'My fleet task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.nameWithOwner).toBe(
        'HiromiShikata/test-secretary-repo',
      );
      expect(requestBody.title).toBe('My fleet task');
      expect(requestBody.storyName).toBe('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('reopens the header "Create fleet task" dialog with retained values and the failure reason when its own create request fails after the undo window elapses', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
        false,
      );
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Failing fleet task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(1500);
      });

      const fleetDialogContainer = document.body.querySelector(
        '.console-fleet-task-create-dialog-container',
      );
      expect(fleetDialogContainer).not.toBeNull();
      const reopenedDialog = within(
        fleetDialogContainer as HTMLElement,
      ).getByRole('dialog');
      expect(within(reopenedDialog).getByLabelText('Title')).toHaveValue(
        'Failing fleet task',
      );
      expect(
        within(reopenedDialog)
          .getByRole('button', { name: 'Workflow' })
          .getAttribute('aria-pressed'),
      ).toBe('true');
      expect(within(reopenedDialog).getByRole('alert').textContent).toBe(
        'Failed to create the task. Please try again.',
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('switches an explicitly selected current project to the first candidate project with actionable items once the live refresh leaves it with zero actionable items', async () => {
    localStorage.setItem(
      'tdpm-timer-settings',
      JSON.stringify({
        timerMode: true,
        projectMinutes: { acme: 30, beta: 30 },
      }),
    );
    let todoCallCount = 0;
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'todo-by-human') {
          todoCallCount += 1;
          return {
            ok: true,
            status: 200,
            json: async () =>
              todoCallCount === 1
                ? listPayload('todo-by-human')
                : { ...listPayload('todo-by-human'), items: [] },
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ ...listPayload(tab), items: [] }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            actionableCounts: actionableCountsWithBetaTodoByHumanItem,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
    const { navigatePush } = jest.requireMock<{
      navigatePush: jest.Mock;
    }>('../lib/navigation');
    navigatePush.mockClear();
    jest.useFakeTimers();
    try {
      const { queryByText } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          queryByText('Notify finished issue preparation'),
        ).toBeInTheDocument();
      });
      expect(navigatePush).not.toHaveBeenCalledWith(
        '/projects/beta/todo-by-human',
      );

      const pjnameBtn = document.querySelector('.console-tab-pjname-button');
      expect(pjnameBtn).not.toBeNull();
      fireEvent.click(pjnameBtn as Element);
      const menuItems = Array.from(
        document.querySelectorAll('[role="menuitem"]'),
      );
      const acmeItem = menuItems.find((el) => el.textContent === 'acme');
      expect(acmeItem).not.toBeUndefined();
      fireEvent.click(acmeItem as Element);

      expect(navigatePush).toHaveBeenCalledWith('/projects/acme');
      navigatePush.mockClear();

      await act(async () => {
        jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
      });
      await waitFor(() => {
        expect(
          queryByText('Notify finished issue preparation'),
        ).not.toBeInTheDocument();
      });
      expect(navigatePush).toHaveBeenCalledWith('/projects/beta/todo-by-human');
      expect(navigatePush).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('reuses the actionId for the fleet dialog after the listing-unavailable notice when the owner closes and reopens it', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const baseFetch = global.fetch as unknown as jest.Mock;
      const requestBodies: Array<{ actionId?: string }> = [];
      global.fetch = jest.fn(async (url: string, options?: RequestInit) => {
        if (url === '/api/createissue') {
          requestBodies.push(
            JSON.parse(options?.body as string) as { actionId?: string },
          );
          return {
            ok: false,
            status: 500,
            json: async () => ({
              ok: false,
              listingUnavailable: true,
              error: 'Failed to create the task. Please try again.',
            }),
          };
        }
        return baseFetch(url, options);
      }) as unknown as typeof fetch;

      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });

      const fleetDialog = (): HTMLElement =>
        within(
          document.body.querySelector(
            '.console-fleet-task-create-dialog-container',
          ) as HTMLElement,
        ).getByRole('dialog');
      const openFleetDialog = async (): Promise<void> => {
        fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
        await waitFor(() => {
          expect(fleetDialog()).toBeInTheDocument();
        });
      };
      const submitWithTitle = async (title: string): Promise<void> => {
        fireEvent.change(within(fleetDialog()).getByLabelText('Title'), {
          target: { value: title },
        });
        fireEvent.click(
          within(fleetDialog()).getByRole('button', { name: /^create$/i }),
        );
        await act(async () => {
          await jest.advanceTimersByTimeAsync(30000);
        });
      };
      const closeFleetDialog = (): void => {
        fireEvent.click(
          within(fleetDialog()).getByRole('button', { name: 'Cancel' }),
        );
      };

      await openFleetDialog();
      await submitWithTitle('Reopened fleet task');
      expect(document.body.textContent ?? '').toMatch(/could not be reached/i);
      const firstActionId = requestBodies[0].actionId;
      const requestsAfterFirstSubmit = requestBodies.length;

      closeFleetDialog();
      await openFleetDialog();
      await submitWithTitle('Reopened fleet task');

      expect(requestBodies.length).toBeGreaterThan(requestsAfterFirstSubmit);
      expect(requestBodies[requestsAfterFirstSubmit].actionId).toBe(
        firstActionId,
      );
      const requestsAfterSecondSubmit = requestBodies.length;

      closeFleetDialog();
      await openFleetDialog();
      await submitWithTitle('Changed reopened fleet task');

      expect(requestBodies.length).toBeGreaterThan(requestsAfterSecondSubmit);
      expect(requestBodies[requestsAfterSecondSubmit].actionId).not.toBe(
        firstActionId,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('strips query string from fleetTaskCreateUrl when extracting nameWithOwner for fleet task dialog', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/owner/repo/issues/new?projects=org/3',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Task with query string url' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.nameWithOwner).toBe('owner/repo');
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves the draft title when the fleet task dialog is closed without creating', async () => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const { getByRole, queryByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByRole('textbox', { name: /title/i }), {
      target: { value: 'Draft fleet task' },
    });
    fireEvent.click(getByRole('button', { name: /cancel/i }));
    await waitFor(() => {
      expect(queryByRole('dialog')).not.toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    expect(getByRole('textbox', { name: /title/i })).toHaveValue(
      'Draft fleet task',
    );
  });

  it('resets the draft title to empty after the fleet task dialog is submitted', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const { getByRole, queryByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Fleet task to submit' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await waitFor(() => {
        expect(queryByRole('dialog')).not.toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      expect(getByRole('textbox', { name: /title/i })).toHaveValue('');
    } finally {
      jest.useRealTimers();
    }
  });

  it('uploads file attachments and posts comment when fleet task dialog includes files', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Fleet task with file' },
      });
      const testFile = new File(['hello'], 'test.png', { type: 'image/png' });
      (
        testFile as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
      ).arrayBuffer = async () =>
        new Uint8Array([104, 101, 108, 108, 111]).buffer;
      const fileInput = document.querySelector(
        'input[type="file"]',
      ) as HTMLInputElement;
      Object.defineProperty(fileInput, 'files', {
        value: [testFile],
        configurable: true,
      });
      await act(async () => {
        fireEvent.change(fileInput);
      });
      await waitFor(() => {
        expect(
          document.querySelector('.console-task-create-dialog-file-name'),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await act(async () => {
          await settlePersistence();
        });
        await act(async () => {
          for (let i = 0; i < 20; i++) {
            await Promise.resolve();
          }
        });
        jest.advanceTimersByTime(5100);
        for (let i = 0; i < 10; i++) {
          await Promise.resolve();
        }
      });
      const uploadCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/upload',
      );
      expect(uploadCalls.length).toBeGreaterThan(0);
      const commentCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/comment',
      );
      expect(commentCalls.length).toBeGreaterThan(0);
    } finally {
      jest.useRealTimers();
    }
  });

  it('opens the "Create new task" dialog with Project selected as the destination when a workflow repository is configured', async () => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const { getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });
    fireEvent.click(getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(
        getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    expect(
      getByRole('button', { name: 'Project' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      getByRole('button', { name: 'Workflow' }).getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('omits the Workflow destination option from the "Create new task" dialog when no workflow repository is configured', async () => {
    installFetchWithFleetUrl(null);
    const { getByRole, queryByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });
    fireEvent.click(getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(
        getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    expect(getByRole('button', { name: 'Project' })).toBeInTheDocument();
    expect(queryByRole('button', { name: 'Workflow' })).toBeNull();
  });

  it('opens the "Create fleet task" dialog with Workflow selected as the destination', async () => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const { getByRole } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    expect(
      getByRole('button', { name: 'Workflow' }).getAttribute('aria-pressed'),
    ).toBe('true');
    expect(
      getByRole('button', { name: 'Project' }).getAttribute('aria-pressed'),
    ).toBe('false');
  });

  it('sends the create request to the workflow repository when the destination is switched to Workflow from the "Create new task" dialog', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Workflow' }));
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Switched to workflow task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.nameWithOwner).toBe(
        'HiromiShikata/test-secretary-repo',
      );
      expect(requestBody.title).toBe('Switched to workflow task');
    } finally {
      jest.useRealTimers();
    }
  });

  it('sends the create request to the current project\'s own repository when the destination is switched to Project from the "Create fleet task" dialog', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Project' }));
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Switched to project task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        await jest.advanceTimersByTimeAsync(5100);
      });
      await waitFor(() => {
        expect(
          fetchSpy.mock.calls.filter(
            ([callUrl]: [string]) => callUrl === '/api/createissue',
          ).length,
        ).toBeGreaterThan(0);
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.nameWithOwner).toBe('o/r');
      expect(requestBody.title).toBe('Switched to project task');
    } finally {
      jest.useRealTimers();
    }
  });

  it('renders both header task-creation buttons when a workflow repository is configured, and only the "Create new task" button when it is not', async () => {
    installFetchWithFleetUrl(
      'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
    );
    const { getByRole, unmount } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });
    expect(
      getByRole('button', { name: 'Create fleet task' }),
    ).toBeInTheDocument();
    unmount();

    installFetchWithFleetUrl(null);
    const { getByRole: getByRoleNoFleet, queryByRole: queryByRoleNoFleet } =
      render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRoleNoFleet('button', { name: 'Create new task' }),
      ).toBeEnabled();
    });
    expect(
      queryByRoleNoFleet('button', { name: 'Create fleet task' }),
    ).toBeNull();
  });

  it('posts a storyName/agentOptionId taken from workflowStoryEntries/workflowAgentOptions, not the viewed project\'s own lists, when submitting the "Create fleet task" dialog', async () => {
    jest.useFakeTimers();
    try {
      installFetchWithFleetUrl(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
        true,
        {
          workflowStoryEntries: [
            {
              storyName: 'Fleet task',
              storyOptionId: 'opt-fleet-task',
              color: 'GREEN',
              description: '',
              openItemCount: 0,
              storyViewUrl: null,
              items: [],
            },
          ],
          workflowAgentOptions: [
            {
              id: 'agent-fleet-operator',
              name: 'fleet-operator',
              color: 'PURPLE',
            },
          ],
        },
      );
      const fetchSpy = global.fetch as jest.Mock;
      const { getByRole, queryByRole } = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });

      expect(getByRole('button', { name: 'Fleet task' })).toBeInTheDocument();
      expect(
        getByRole('button', { name: 'fleet-operator' }),
      ).toBeInTheDocument();
      expect(queryByRole('button', { name: /tdpm console port/i })).toBeNull();

      fireEvent.click(getByRole('button', { name: 'Fleet task' }));
      fireEvent.click(getByRole('button', { name: 'fleet-operator' }));
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Task sourced from workflow lists' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      const createIssueCalls = fetchSpy.mock.calls.filter(
        ([callUrl]: [string]) => callUrl === '/api/createissue',
      );
      expect(createIssueCalls.length).toBeGreaterThan(0);
      const requestBody = JSON.parse(
        (createIssueCalls[0][1] as RequestInit).body as string,
      ) as Record<string, unknown>;
      expect(requestBody.storyName).toBe('Fleet task');
      expect(requestBody.agentOptionId).toBe('agent-fleet-operator');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage task-creation failure toast after navigating away before the write confirms (#3491)', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  const defaultNameWithOwnerByPjcode: Record<string, string> = {
    acme: 'o/r',
    beta: 'other-owner/other-repo',
    gamma: 'third-owner/third-repo',
  };

  const installFetchForNavigatedAwayFailure = (
    fleetTaskCreateUrl: string | null = null,
    createIssueOk = false,
  ): jest.Mock => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const pjcodeFromUrl = listMatch[1];
        const tab = listMatch[2];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories'
              ? {
                  ...listPayload(tab),
                  defaultNameWithOwner:
                    defaultNameWithOwnerByPjcode[pjcodeFromUrl] ?? null,
                }
              : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () =>
            fleetTaskCreateUrl !== null
              ? { pjcodes: ['acme', 'beta', 'gamma'], fleetTaskCreateUrl }
              : { pjcodes: ['acme', 'beta', 'gamma'] },
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url === '/api/createissue') {
        if (!createIssueOk) {
          return {
            ok: false,
            status: 500,
            json: async () => ({
              ok: false,
              issueCreated: false,
              error: 'Failed to create the task. Please try again.',
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            issueUrl: 'https://github.com/o/r/issues/100',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const createIssueCallsFrom = (
    fetchMock: jest.Mock,
  ): [string, RequestInit][] =>
    fetchMock.mock.calls.filter(
      ([callUrl]: [string]) => callUrl === '/api/createissue',
    ) as [string, RequestInit][];

  const navigateAwayTo = async (pjcode: string): Promise<void> => {
    await act(async () => {
      window.history.pushState({}, '', `/projects/${pjcode}/prs?k=token`);
      window.dispatchEvent(new PopStateEvent('popstate'));
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it('shows the ConsoleErrorToast instead of reopening the Project-destination dialog when the operator navigated away before the write confirms, and keeps showing it through a further navigation to a third project', async () => {
    jest.useFakeTimers();
    try {
      installFetchForNavigatedAwayFailure();
      const { getByRole, queryByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Navigated-away project task' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      });

      await navigateAwayTo('beta');

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(
        () => {
          expect(
            container.querySelector('.console-error-toast-message'),
          ).not.toBeNull();
        },
        { timeout: 5000 },
      );
      expect(
        container.querySelector('.console-error-toast-message')?.textContent,
      ).toBe('Operation failed: Failed to create the task. Please try again.');
      expect(container.querySelector('.console-error-toast-retry')).not.toBe(
        null,
      );
      expect(container.querySelector('.console-error-toast-dismiss')).not.toBe(
        null,
      );
      expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();

      await navigateAwayTo('gamma');
      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });

      expect(
        container.querySelector('.console-error-toast-message')?.textContent,
      ).toBe('Operation failed: Failed to create the task. Please try again.');
      expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries the Project-destination create request to the originally captured project and repository, with every originally entered field intact, when Retry is clicked after navigating away', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installFetchForNavigatedAwayFailure();
      const { getByRole, queryByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Retried project task' },
      });
      fireEvent.change(within(openDialog).getByLabelText('Body'), {
        target: { value: 'Body for the retried project task' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', {
          name: /TDPM Console port/,
        }),
      );
      fireEvent.click(
        within(openDialog).getByRole('button', { name: /^developer$/i }),
      );
      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      });

      await navigateAwayTo('beta');

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      const retryButton = await waitFor(
        () => {
          const button = container.querySelector('.console-error-toast-retry');
          expect(button).not.toBeNull();
          return button as HTMLElement;
        },
        { timeout: 5000 },
      );
      expect(createIssueCallsFrom(fetchMock).length).toBe(
        CREATE_ISSUE_MAX_ATTEMPTS,
      );

      await act(async () => {
        fireEvent.click(retryButton);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(1500);
      });

      const createIssueCalls = createIssueCallsFrom(fetchMock);
      expect(createIssueCalls.length).toBe(CREATE_ISSUE_MAX_ATTEMPTS * 2);
      const retriedRequestBody = JSON.parse(
        createIssueCalls[1][1].body as string,
      ) as Record<string, unknown>;
      expect(retriedRequestBody.pjcode).toBe('acme');
      expect(retriedRequestBody.nameWithOwner).toBe('o/r');
      expect(retriedRequestBody.title).toBe('Retried project task');
      expect(retriedRequestBody.body).toBe('Body for the retried project task');
      expect(retriedRequestBody.storyName).toBe('TDPM Console port');
      expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('re-shows the ConsoleErrorToast rather than reopening the Project-destination dialog when the Retry resubmission itself fails again', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installFetchForNavigatedAwayFailure();
      const { getByRole, queryByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Double-failing project task' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      });

      await navigateAwayTo('beta');

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      const retryButton = await waitFor(
        () => {
          const button = container.querySelector('.console-error-toast-retry');
          expect(button).not.toBeNull();
          return button as HTMLElement;
        },
        { timeout: 5000 },
      );

      await act(async () => {
        fireEvent.click(retryButton);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(1500);
      });

      expect(createIssueCallsFrom(fetchMock).length).toBe(
        CREATE_ISSUE_MAX_ATTEMPTS * 2,
      );
      expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      await waitFor(
        () => {
          expect(
            container.querySelector('.console-error-toast-message'),
          ).not.toBeNull();
        },
        { timeout: 5000 },
      );
      expect(container.querySelector('.console-error-toast-retry')).not.toBe(
        null,
      );
      expect(container.querySelector('.console-error-toast-dismiss')).not.toBe(
        null,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('removes the ConsoleErrorToast without resubmitting when Dismiss is clicked after navigating away from a failed Project-destination creation', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installFetchForNavigatedAwayFailure();
      const { getByRole, queryByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      const openDialog = getByRole('dialog', { name: 'Create new task' });
      fireEvent.change(within(openDialog).getByLabelText('Title'), {
        target: { value: 'Dismissed project task' },
      });
      fireEvent.click(
        within(openDialog).getByRole('button', { name: 'Create' }),
      );

      await waitFor(() => {
        expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();
      });

      await navigateAwayTo('beta');

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(
        () => {
          expect(
            container.querySelector('.console-error-toast-message'),
          ).not.toBeNull();
        },
        { timeout: 5000 },
      );
      expect(queryByRole('dialog', { name: 'Create new task' })).toBeNull();

      const dismissButton = container.querySelector(
        '.console-error-toast-dismiss',
      ) as HTMLElement;
      fireEvent.click(dismissButton);

      await waitFor(() => {
        expect(
          container.querySelector('.console-error-toast-message'),
        ).toBeNull();
      });
      expect(createIssueCallsFrom(fetchMock).length).toBe(
        CREATE_ISSUE_MAX_ATTEMPTS,
      );
    } finally {
      jest.useRealTimers();
    }
  });

  it('shows the ConsoleErrorToast instead of reopening the Workflow-destination dialog when the operator navigated away before the write confirms', async () => {
    jest.useFakeTimers();
    try {
      installFetchForNavigatedAwayFailure(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const { getByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Navigated-away fleet task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));

      await waitFor(() => {
        expect(
          document.body.querySelector(
            '.console-fleet-task-create-dialog-container',
          ),
        ).toBeNull();
      });

      await navigateAwayTo('beta');

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      await waitFor(
        () => {
          expect(
            container.querySelector('.console-error-toast-message'),
          ).not.toBeNull();
        },
        { timeout: 5000 },
      );
      expect(
        container.querySelector('.console-error-toast-message')?.textContent,
      ).toBe('Operation failed: Failed to create the task. Please try again.');
      expect(container.querySelector('.console-error-toast-retry')).not.toBe(
        null,
      );
      expect(container.querySelector('.console-error-toast-dismiss')).not.toBe(
        null,
      );
      expect(
        document.body.querySelector(
          '.console-fleet-task-create-dialog-container',
        ),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries the Workflow-destination create request to the originally captured project and workflow repository, with every originally entered field intact, when Retry is clicked after navigating away', async () => {
    jest.useFakeTimers();
    try {
      const fetchMock = installFetchForNavigatedAwayFailure(
        'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
      );
      const { getByRole, container } = render(<ConsolePage />);

      await waitFor(() => {
        expect(
          getByRole('button', { name: 'Create fleet task' }),
        ).toBeInTheDocument();
      });
      fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
      await waitFor(() => {
        expect(getByRole('dialog')).toBeInTheDocument();
      });
      fireEvent.change(getByRole('textbox', { name: /title/i }), {
        target: { value: 'Retried fleet task' },
      });
      fireEvent.change(getByRole('textbox', { name: /body/i }), {
        target: { value: 'Body for the retried fleet task' },
      });
      fireEvent.click(getByRole('button', { name: /^create$/i }));

      await waitFor(() => {
        expect(
          document.body.querySelector(
            '.console-fleet-task-create-dialog-container',
          ),
        ).toBeNull();
      });

      await navigateAwayTo('beta');

      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });

      const retryButton = await waitFor(
        () => {
          const button = container.querySelector('.console-error-toast-retry');
          expect(button).not.toBeNull();
          return button as HTMLElement;
        },
        { timeout: 5000 },
      );
      expect(createIssueCallsFrom(fetchMock).length).toBe(
        CREATE_ISSUE_MAX_ATTEMPTS,
      );

      await act(async () => {
        fireEvent.click(retryButton);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
        jest.advanceTimersByTime(1000);
        await Promise.resolve();
        await Promise.resolve();
        await jest.advanceTimersByTimeAsync(1500);
      });

      const createIssueCalls = createIssueCallsFrom(fetchMock);
      expect(createIssueCalls.length).toBe(CREATE_ISSUE_MAX_ATTEMPTS * 2);
      const retriedRequestBody = JSON.parse(
        createIssueCalls[1][1].body as string,
      ) as Record<string, unknown>;
      expect(retriedRequestBody.pjcode).toBe('acme');
      expect(retriedRequestBody.nameWithOwner).toBe(
        'HiromiShikata/test-secretary-repo',
      );
      expect(retriedRequestBody.title).toBe('Retried fleet task');
      expect(retriedRequestBody.body).toBe('Body for the retried fleet task');
      expect(
        document.body.querySelector(
          '.console-fleet-task-create-dialog-container',
        ),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage stale cache snapshot tab lock', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
  });

  afterEach(() => {
    Object.defineProperty(global, 'caches', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  it('keeps todo-by-human as the active tab when its snapshot is served from the browser Cache API with zero items while prs has fresh items', async () => {
    const cachedTodoPayload = { ...listPayload('todo-by-human'), items: [] };
    const mockCache = {
      put: jest.fn(),
      match: jest.fn(async (url: string) =>
        url.includes('/todo-by-human/')
          ? new Response(JSON.stringify(cachedTodoPayload), {
              headers: { 'Content-Type': 'application/json' },
            })
          : undefined,
      ),
    };
    Object.defineProperty(global, 'caches', {
      writable: true,
      configurable: true,
      value: { open: jest.fn(async () => mockCache) },
    });

    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'todo-by-human') {
          throw new Error('Network unavailable');
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    render(<ConsolePage />);

    await waitFor(() => {
      expect(
        within(tabBar())
          .getByText('Awaiting Owner')
          .closest('a')
          ?.querySelector('.console-tab-badge')?.textContent,
      ).toBe('1');
    });
    await act(async () => {});
    expect(window.location.pathname).toBe('/projects/acme/todo-by-human');
  });
});

describe('ConsolePage selected item story color threading', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
  });

  it('threads the resolved story option id of the selected item into the detail color lookup instead of the colliding display name', async () => {
    const collidingTodoByHumanPayload = {
      pjcode: 'acme',
      generatedAt: '2026-06-19T00:00:00.000Z',
      statusOptions: [{ id: 's1', name: 'Todo by human', color: 'BLUE' }],
      agentOptions: [],
      storyOptions: [
        { id: 'story-option-xyz', name: 'Collision Story', color: 'PURPLE' },
      ],
      storyColors: {
        'Collision Story': { color: 'RED' },
        'story-option-xyz': { color: 'PURPLE' },
      },
      stories: [],
      items: [
        {
          number: 900,
          title: 'Item with colliding story name',
          url: 'https://github.com/o/r/issues/900',
          repo: 'o/r',
          nameWithOwner: 'o/r',
          projectItemId: 'PVTI_900',
          itemId: 'PVTI_900',
          isPr: false,
          relatedOpenPullRequestUrls: [],
          story: 'Collision Story',
          storyOptionId: 'story-option-xyz',
          status: 'Todo by human',
          nextActionDate: null,
          nextActionHour: null,
          dependedIssueUrls: [],
          labels: [],
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      ],
    };
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'todo-by-human') {
          return {
            ok: true,
            status: 200,
            json: async () => collidingTodoByHumanPayload,
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const { getByText, container } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByText('Item with colliding story name')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Item with colliding story name'));
    await waitFor(() => {
      expect(container.querySelector('.console-story-dot')).not.toBeNull();
    });
    const dot = container.querySelector('.console-story-dot') as HTMLElement;
    expect(dot).toHaveStyle({ backgroundColor: colorFromEnum('PURPLE').dot });
    expect(dot.style.backgroundColor).not.toBe(colorFromEnum('RED').dot);
  });
});

describe('ConsolePage offline action queue', () => {
  const pullRequestUrl = 'https://github.com/o/r/pull/851';

  type PostResponder = (url: string, init: RequestInit) => Promise<unknown>;

  const readStoredOfflineQueue = async (): Promise<
    Record<string, unknown>[]
  > => {
    await whenPersistedWritesSettled();
    return (await durableSubmitQueueStore.listActions()).filter(
      (action) => action.failedReason === undefined,
    );
  };

  const readStoredDeliveryQueue = (): Promise<Record<string, unknown>[]> =>
    readDurableSubmits();

  const respondWithPostedComment: PostResponder = async (_url, init) => ({
    ok: true,
    status: 200,
    json: async () => ({
      comment: {
        id: 7,
        author: 'you',
        body: (JSON.parse(String(init.body)) as { body: string }).body,
        createdAt: '2026-06-19T02:00:00.000Z',
      },
    }),
  });

  const respondWithNetworkFailure: PostResponder = async () => {
    throw new TypeError('Failed to fetch');
  };

  const installOfflineQueueFetch = (
    respondToPost: PostResponder,
  ): jest.Mock => {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        return respondToPost(url, init);
      }
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => listPayload(listMatch[1]),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.startsWith('/api/issuetitle')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            state: 'open',
            merged: false,
            isPullRequest: false,
            title: 'Notify finished issue preparation',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const postedRequestBodies = (
    fetchMock: jest.Mock,
    apiPath: string,
  ): unknown[] =>
    fetchMock.mock.calls
      .filter(
        ([url, init]) =>
          String(url).endsWith(apiPath) &&
          (init as RequestInit | undefined)?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

  const requestActionId = (body: unknown): unknown =>
    body !== null && typeof body === 'object' && 'actionId' in body
      ? body.actionId
      : undefined;

  const openPullRequestDetail = async (
    view: ReturnType<typeof render>,
  ): Promise<void> => {
    await waitFor(() => {
      expect(view.getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(view.getByText('Add serveConsole subcommand'));
    expect(await view.findByText('Approve & Merge')).toBeInTheDocument();
    consoleActionNowSpy?.mockReturnValue(3501);
  };

  const dismissUndoToast = async (container: HTMLElement): Promise<void> => {
    const dismissButton = await waitFor(() => {
      const button = container.querySelector('.console-undo-toast-dismiss');
      expect(button).not.toBeNull();
      return button as HTMLElement;
    });
    fireEvent.click(dismissButton);
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  let consoleActionNowSpy: jest.SpyInstance | undefined;

  const pinConsoleActionTiming = (): void => {
    consoleActionNowSpy = jest.spyOn(Date, 'now').mockReturnValue(1000);
  };

  it('sends exactly one /api/comment request carrying the project, the item URL and the body when a comment is posted online', async () => {
    const fetchMock = installOfflineQueueFetch(respondWithPostedComment);
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Looks good from here.' },
    });
    fireEvent.click(view.getByText('Comment'));

    await waitFor(() => {
      expect(postedRequestBodies(fetchMock, '/api/comment')).toHaveLength(1);
    });
    await waitFor(() => {
      expect(view.getByText('Looks good from here.')).toBeInTheDocument();
    });
    expect(postedRequestBodies(fetchMock, '/api/comment')).toEqual([
      {
        pjcode: 'acme',
        url: pullRequestUrl,
        body: 'Looks good from here.',
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'comment',
      },
    ]);
    expect(await readStoredOfflineQueue()).toEqual([]);
  });

  it('shows the host rejection and holds nothing when /api/comment answers HTTP 500 online', async () => {
    const fetchMock = installOfflineQueueFetch(async () => ({
      ok: false,
      status: 500,
      text: async () => '',
    }));
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Rejected on the merits.' },
    });
    fireEvent.click(view.getByText('Comment'));

    expect(await view.findByText('Failed: HTTP 500.')).toBeInTheDocument();
    expect(postedRequestBodies(fetchMock, '/api/comment')).toHaveLength(1);
    expect(await readStoredOfflineQueue()).toEqual([]);
    expect(await readDurableSubmits()).toEqual([
      expect.objectContaining({ failedReason: expect.any(String) }),
    ]);
    expect(view.container.querySelector('.console-offline-panel')).toBeNull();
  });

  it('holds a board action in the offline queue without an error toast when its request fails because the network is unavailable', async () => {
    installOfflineQueueFetch(respondWithNetworkFailure);
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.click(view.getByText('Close'));
    await dismissUndoToast(view.container);

    await waitFor(async () => {
      expect(await readStoredOfflineQueue()).toHaveLength(1);
    });
    expect((await readStoredOfflineQueue())[0]).toMatchObject({
      itemUrl: pullRequestUrl,
      apiPath: '/api/triage',
      requestBody: {
        pjcode: 'acme',
        action: 'close',
        issueUrl: pullRequestUrl,
        projectItemId: 'PVTI_1',
        acceptsInProgress: true,
      },
    });
    expect(view.container.querySelector('.console-error-toast')).toBeNull();
  });

  it('persists and replays the press-time timing for a composer comment whose online request fails because the network is unavailable', async () => {
    pinConsoleActionTiming();
    const fetchMock = installOfflineQueueFetch(respondWithNetworkFailure);
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Written in a tunnel.' },
    });
    fireEvent.click(view.getByText('Comment'));

    let persistedActions: Record<string, unknown>[] = [];
    await waitFor(async () => {
      persistedActions = (await readStoredDeliveryQueue()).filter(
        (entry) => entry.apiPath === '/api/comment',
      );
      expect(persistedActions.length).toBeGreaterThan(0);
    });

    const actionId = persistedActions[0].actionId;
    const entriesForAction = persistedActions.filter(
      (entry) => entry.actionId === actionId,
    );
    expect(entriesForAction.length).toBeGreaterThan(0);
    for (const entry of entriesForAction) {
      const requestBody = entry.requestBody as Record<string, unknown>;
      expect(requestBody.openedToActionMs).toBe(2501);
      expect(requestBody.elapsedAction).toBe('comment');
    }

    fetchMock.mockImplementation(async (url: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? respondWithPostedComment(url, init)
        : { ok: true, status: 200, json: async () => ({}) },
    );
    await act(async () => {
      await deliverPersistedConsoleAction(
        entriesForAction[0] as unknown as ConsoleOfflineQueuedAction,
      );
    });

    expect(postedRequestBodies(fetchMock, '/api/comment')).toContainEqual(
      expect.objectContaining({
        openedToActionMs: 2501,
        elapsedAction: 'comment',
      }),
    );
  });

  it('holds both the confirmed comment and the close of Confirmed & Close in order when its request fails because the network is unavailable', async () => {
    pinConsoleActionTiming();
    installOfflineQueueFetch(respondWithNetworkFailure);
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.click(view.getByText('Confirmed & Close'));
    await dismissUndoToast(view.container);

    await waitFor(async () => {
      expect(await readStoredOfflineQueue()).toHaveLength(2);
    });
    expect(await readStoredOfflineQueue()).toEqual([
      expect.objectContaining({
        itemUrl: pullRequestUrl,
        apiPath: '/api/comment',
        requestBody: {
          pjcode: 'acme',
          url: pullRequestUrl,
          body: 'confirmed',
          actionId: expect.any(String),
          acceptsInProgress: true,
          openedToActionMs: 2501,
          elapsedAction: 'confirmed_and_close',
        },
      }),
      expect.objectContaining({
        itemUrl: pullRequestUrl,
        apiPath: '/api/triage',
        requestBody: {
          pjcode: 'acme',
          action: 'close',
          issueUrl: pullRequestUrl,
          projectItemId: 'PVTI_1',
          expectedStatusName: 'Awaiting Owner',
          actionId: expect.any(String),
          acceptsInProgress: true,
        },
      }),
    ]);
    expect(view.container.querySelector('.console-error-toast')).toBeNull();
  });

  const respondWithOperationSucceeded: PostResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
  });

  const respondWithSetStatusWithCommentSucceeded: PostResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({ ok: true, commentPosted: true, statusSet: true }),
  });

  const respondWithHostRejection: PostResponder = async () => ({
    ok: false,
    status: 500,
    text: async () => '',
  });

  const respondToCommentAsPostedAndOtherRequestsWith =
    (respondToOtherRequests: PostResponder): PostResponder =>
    (url, init) =>
      url.endsWith('/api/comment')
        ? respondWithPostedComment(url, init)
        : respondToOtherRequests(url, init);

  const closeRequestBodyBaseForPullRequest = {
    pjcode: 'acme',
    action: 'close',
    issueUrl: pullRequestUrl,
    projectItemId: 'PVTI_1',
    actionId: expect.any(String),
    acceptsInProgress: true,
  };

  const closeRequestBodyForPullRequest = {
    ...closeRequestBodyBaseForPullRequest,
  };

  const commentAndCloseRequestBodyForPullRequest = {
    ...closeRequestBodyBaseForPullRequest,
  };

  const closeOfflineRequestBodyForPullRequest = {
    ...closeRequestBodyBaseForPullRequest,
    expectedStatusName: 'Awaiting Owner',
  };

  it('sends the confirmed comment and the close of Confirmed & Close once each and holds nothing when both requests succeed online', async () => {
    const fetchMock = installOfflineQueueFetch(
      respondToCommentAsPostedAndOtherRequestsWith(
        respondWithOperationSucceeded,
      ),
    );
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.click(view.getByText('Confirmed & Close'));
    await dismissUndoToast(view.container);

    await waitFor(() => {
      expect(postedRequestBodies(fetchMock, '/api/triage')).toHaveLength(1);
    });
    expect(postedRequestBodies(fetchMock, '/api/comment')).toEqual([
      {
        pjcode: 'acme',
        url: pullRequestUrl,
        body: 'confirmed',
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'confirmed_and_close',
      },
    ]);
    expect(postedRequestBodies(fetchMock, '/api/triage')).toEqual([
      closeRequestBodyForPullRequest,
    ]);
    expect(await readStoredOfflineQueue()).toEqual([]);
    expect(view.container.querySelector('.console-error-toast')).toBeNull();
  });

  it('shows the host rejection and holds nothing when the confirmed comment of Confirmed & Close was posted and the close answers HTTP 500 online', async () => {
    const fetchMock = installOfflineQueueFetch(
      respondToCommentAsPostedAndOtherRequestsWith(respondWithHostRejection),
    );
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.click(view.getByText('Confirmed & Close'));
    await dismissUndoToast(view.container);

    await waitFor(() => {
      expect(
        view.container.querySelector('.console-error-toast'),
      ).not.toBeNull();
    });
    expect(await readStoredOfflineQueue()).toEqual([]);
    expect(await readDurableSubmits()).toContainEqual(
      expect.objectContaining({
        apiPath: '/api/triage',
        failedReason: 'HTTP 500',
      }),
    );
    expect(view.container.querySelector('.console-offline-panel')).toBeNull();
    expect(postedRequestBodies(fetchMock, '/api/comment')).toEqual([
      {
        pjcode: 'acme',
        url: pullRequestUrl,
        body: 'confirmed',
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'confirmed_and_close',
      },
    ]);
    expect(postedRequestBodies(fetchMock, '/api/triage')).toEqual([
      closeRequestBodyForPullRequest,
    ]);
  });

  it('holds both the comment and the close of Comment & Close in order without an error toast when its request fails because the network is unavailable', async () => {
    pinConsoleActionTiming();
    installOfflineQueueFetch(respondWithNetworkFailure);
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);

    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Closing in a tunnel.' },
    });
    fireEvent.click(view.getByText('Comment & Close'));
    await dismissUndoToast(view.container);

    await waitFor(async () => {
      expect(await readStoredOfflineQueue()).toHaveLength(2);
    });
    expect(await readStoredOfflineQueue()).toEqual([
      expect.objectContaining({
        itemUrl: pullRequestUrl,
        apiPath: '/api/comment',
        requestBody: {
          pjcode: 'acme',
          url: pullRequestUrl,
          body: 'Closing in a tunnel.',
          actionId: expect.any(String),
          acceptsInProgress: true,
          openedToActionMs: 2501,
          elapsedAction: 'comment_and_close',
        },
      }),
      expect.objectContaining({
        itemUrl: pullRequestUrl,
        apiPath: '/api/triage',
        requestBody: closeOfflineRequestBodyForPullRequest,
      }),
    ]);
    expect(view.container.querySelector('.console-error-toast')).toBeNull();
  });

  const awaitingWorkspaceRequestBodyForPullRequest = {
    pjcode: 'acme',
    action: 'set_status',
    issueUrl: pullRequestUrl,
    projectItemId: 'PVTI_1',
    statusName: 'Awaiting Workspace',
    expectedStatusName: 'Awaiting Owner',
    acceptsInProgress: true,
  };

  const respondWithPostedCommentsAndTriageRequestsInTurn = (
    respondToFirstTriageRequest: PostResponder,
    respondToLaterTriageRequests: PostResponder,
  ): PostResponder => {
    let triageRequestCount = 0;
    return respondToCommentAsPostedAndOtherRequestsWith((url, init) => {
      if (!url.endsWith('/api/triage')) {
        return respondWithOperationSucceeded(url, init);
      }
      triageRequestCount += 1;
      return triageRequestCount === 1
        ? respondToFirstTriageRequest(url, init)
        : respondToLaterTriageRequests(url, init);
    });
  };

  const findErrorToastRetryButton = (
    container: HTMLElement,
  ): Promise<HTMLElement> =>
    waitFor(() => {
      const button = container.querySelector('.console-error-toast-retry');
      expect(button).not.toBeNull();
      return button as HTMLElement;
    });

  type CommentThenSecondRequestAction = {
    actionName: string;
    startAction: (view: ReturnType<typeof render>) => Promise<void>;
    expectedCommentBody: string;
    expectedSecondRequestBody: Record<string, unknown>;
    expectedSecondRequestOfflinePayload: Record<string, unknown>;
  };

  const commentThenSecondRequestActions: CommentThenSecondRequestAction[] = [
    {
      actionName: 'Confirmed & Close from the detail',
      startAction: async (view) => {
        await openPullRequestDetail(view);
        fireEvent.click(view.getByText('Confirmed & Close'));
      },
      expectedCommentBody: 'confirmed',
      expectedSecondRequestBody: closeRequestBodyForPullRequest,
      expectedSecondRequestOfflinePayload:
        closeOfflineRequestBodyForPullRequest,
    },
    {
      actionName: 'Comment & Close from the detail',
      startAction: async (view) => {
        await openPullRequestDetail(view);
        fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
          target: { value: 'Closing after the outage.' },
        });
        fireEvent.click(view.getByText('Comment & Close'));
      },
      expectedCommentBody: 'Closing after the outage.',
      expectedSecondRequestBody: commentAndCloseRequestBodyForPullRequest,
      expectedSecondRequestOfflinePayload:
        closeOfflineRequestBodyForPullRequest,
    },
    {
      actionName: 'ok & Awaiting Workspace from the detail',
      startAction: async (view) => {
        await openPullRequestDetail(view);
        fireEvent.click(
          view.getByRole('button', { name: 'ok & Awaiting Workspace' }),
        );
      },
      expectedCommentBody: 'ok',
      expectedSecondRequestBody: {
        ...awaitingWorkspaceRequestBodyForPullRequest,
        commentBody: 'ok',
        setStatusWhenCommentFails: true,
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'ok_and_awaiting_workspace',
        elapsedValue: 'Awaiting Workspace',
      },
      expectedSecondRequestOfflinePayload: {
        ...awaitingWorkspaceRequestBodyForPullRequest,
        commentBody: 'ok',
        openedToActionMs: 2501,
        elapsedAction: 'ok_and_awaiting_workspace',
        elapsedValue: 'Awaiting Workspace',
      },
    },
    {
      actionName: 'Comment & Awaiting Workspace from the detail',
      startAction: async (view) => {
        await openPullRequestDetail(view);
        fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
          target: { value: 'Moving after the outage.' },
        });
        fireEvent.click(view.getByText('Comment & Awaiting Workspace'));
      },
      expectedCommentBody: 'Moving after the outage.',
      expectedSecondRequestBody: {
        ...awaitingWorkspaceRequestBodyForPullRequest,
        commentBody: 'Moving after the outage.',
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'comment_and_awaiting_workspace',
        elapsedValue: 'Awaiting Workspace',
      },
      expectedSecondRequestOfflinePayload: {
        ...awaitingWorkspaceRequestBodyForPullRequest,
        commentBody: 'Moving after the outage.',
        openedToActionMs: 2501,
        elapsedAction: 'comment_and_awaiting_workspace',
        elapsedValue: 'Awaiting Workspace',
      },
    },
    {
      actionName: 'ok & Awaiting Workspace from the list',
      startAction: async (view) => {
        const [okAndAwaitingWorkspaceButton] = await view.findAllByRole(
          'button',
          { name: 'ok & Awaiting Workspace' },
        );
        fireEvent.click(okAndAwaitingWorkspaceButton);
      },
      expectedCommentBody: 'ok',
      expectedSecondRequestBody: {
        ...awaitingWorkspaceRequestBodyForPullRequest,
        commentBody: 'ok',
        setStatusWhenCommentFails: true,
        actionId: expect.any(String),
        acceptsInProgress: true,
      },
      expectedSecondRequestOfflinePayload: {
        ...awaitingWorkspaceRequestBodyForPullRequest,
        commentBody: 'ok',
      },
    },
  ];

  it.each(commentThenSecondRequestActions)(
    'retries $actionName without duplicating its comment when its request answered HTTP 500 online',
    async ({ startAction, expectedCommentBody, expectedSecondRequestBody }) => {
      pinConsoleActionTiming();
      const isCombined = 'commentBody' in expectedSecondRequestBody;
      const fetchMock = installOfflineQueueFetch(
        respondWithPostedCommentsAndTriageRequestsInTurn(
          respondWithHostRejection,
          isCombined
            ? respondWithSetStatusWithCommentSucceeded
            : respondWithOperationSucceeded,
        ),
      );
      const view = render(<ConsolePage />);
      await startAction(view);
      await dismissUndoToast(view.container);
      const retryButton = await findErrorToastRetryButton(view.container);
      const originalTriageActionId = requestActionId(
        postedRequestBodies(fetchMock, '/api/triage')[0],
      );
      expect(typeof originalTriageActionId).toBe('string');
      const originalCommentActionId = requestActionId(
        postedRequestBodies(fetchMock, '/api/comment')[0],
      );
      expect(postedRequestBodies(fetchMock, '/api/comment')).toEqual(
        isCombined
          ? []
          : [
              {
                pjcode: 'acme',
                url: pullRequestUrl,
                body: expectedCommentBody,
                actionId: expect.any(String),
                acceptsInProgress: true,
                openedToActionMs: 2501,
                elapsedAction:
                  expectedCommentBody === 'confirmed'
                    ? 'confirmed_and_close'
                    : 'comment_and_close',
              },
            ],
      );

      fireEvent.click(retryButton);

      await waitFor(() => {
        expect(postedRequestBodies(fetchMock, '/api/triage')).toHaveLength(2);
      });
      expect(postedRequestBodies(fetchMock, '/api/comment')).toEqual(
        isCombined
          ? []
          : [
              {
                pjcode: 'acme',
                url: pullRequestUrl,
                body: expectedCommentBody,
                actionId: expect.any(String),
                acceptsInProgress: true,
                openedToActionMs: 2501,
                elapsedAction:
                  expectedCommentBody === 'confirmed'
                    ? 'confirmed_and_close'
                    : 'comment_and_close',
              },
            ],
      );
      expect(postedRequestBodies(fetchMock, '/api/triage')).toEqual([
        expectedSecondRequestBody,
        expectedSecondRequestBody,
      ]);
      expect(
        postedRequestBodies(fetchMock, '/api/triage').map(requestActionId),
      ).toEqual([originalTriageActionId, originalTriageActionId]);
      if (originalCommentActionId !== undefined) {
        expect(
          postedRequestBodies(fetchMock, '/api/comment').map(requestActionId),
        ).toEqual([originalCommentActionId]);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(await readStoredOfflineQueue()).toEqual([]);
      expect(view.container.querySelector('.console-error-toast')).toBeNull();
    },
  );

  const respondWithCommentsInTurnAndOtherRequestsSucceeded = (
    respondToFirstComment: PostResponder,
    respondToLaterComments: PostResponder,
  ): PostResponder => {
    let commentRequestCount = 0;
    return (url, init) => {
      if (!url.endsWith('/api/comment')) {
        return respondWithOperationSucceeded(url, init);
      }
      commentRequestCount += 1;
      return commentRequestCount === 1
        ? respondToFirstComment(url, init)
        : respondToLaterComments(url, init);
    };
  };

  it('retries Confirmed & Close by sending the confirmed comment again and then the close when the confirmed comment answered HTTP 500 online', async () => {
    const fetchMock = installOfflineQueueFetch(
      respondWithCommentsInTurnAndOtherRequestsSucceeded(
        respondWithHostRejection,
        respondWithPostedComment,
      ),
    );
    const view = render(<ConsolePage />);
    await openPullRequestDetail(view);
    fireEvent.click(view.getByText('Confirmed & Close'));
    await dismissUndoToast(view.container);
    const retryButton = await findErrorToastRetryButton(view.container);
    expect(postedRequestBodies(fetchMock, '/api/triage')).toEqual([]);
    const originalCommentActionId = requestActionId(
      postedRequestBodies(fetchMock, '/api/comment')[0],
    );

    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(postedRequestBodies(fetchMock, '/api/triage')).toHaveLength(1);
    });
    expect(postedRequestBodies(fetchMock, '/api/comment')).toEqual([
      {
        pjcode: 'acme',
        url: pullRequestUrl,
        body: 'confirmed',
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'confirmed_and_close',
      },
      {
        pjcode: 'acme',
        url: pullRequestUrl,
        body: 'confirmed',
        actionId: expect.any(String),
        acceptsInProgress: true,
        openedToActionMs: expect.any(Number),
        elapsedAction: 'confirmed_and_close',
      },
    ]);
    expect(postedRequestBodies(fetchMock, '/api/triage')).toEqual([
      closeRequestBodyForPullRequest,
    ]);
    expect(
      postedRequestBodies(fetchMock, '/api/comment').map(requestActionId),
    ).toEqual([originalCommentActionId, originalCommentActionId]);
    expect(await readStoredOfflineQueue()).toEqual([]);
    expect(view.container.querySelector('.console-error-toast')).toBeNull();
  });
});

describe('createIssueWithAttachments attachment submission progress', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  const pjcode = 'acme';
  const nameWithOwner = 'o/r';
  const ISSUE_URL = 'https://github.com/o/r/issues/321';

  const markdownFor = (fileName: string): string =>
    `![${fileName}](https://example.com/${fileName})`;

  const makeFile = (name: string): File => {
    const file = new File(['x'], name);
    (
      file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }
    ).arrayBuffer = async () => new Uint8Array([120]).buffer;
    return file;
  };

  const buildProgress = (
    priorIssueUrl: string | null,
    priorUploaded: Array<[string, string]>,
    priorCommented: string[],
  ): AttachmentSubmissionProgress => ({
    issueUrl: priorIssueUrl,
    uploadedMarkdownByFileName: new Map(priorUploaded),
    permanentFailureByFileName: new Map(),
    commentedFileNames: new Set(priorCommented),
  });

  type FileAttempt = { name: string; outcome: 'success' | 'failure' };

  type ExpectedOutcome =
    | { kind: 'resolves' }
    | { kind: 'rejectsPropagated'; message: string }
    | {
        kind: 'createdWithNotice';
        failedFileNames: string[];
        commentPostError: string | null;
      };

  type Row = {
    name: string;
    priorIssueUrl: string | null;
    priorUploaded: Array<[string, string]>;
    priorCommented: string[];
    files: FileAttempt[];
    createIssueBehavior: 'success' | 'failure';
    commentBehavior: 'success' | 'apiFailure' | 'notCalled';
    expectCreateIssueCalls: number;
    expectAttachmentCalls: number;
    expectCommentCalls: number;
    expectOutcome: ExpectedOutcome;
    expectFinalUploaded: string[];
    expectFinalCommented: string[];
    expectCommentBodyIncludes?: string[];
  };

  const rows: Row[] = [
    {
      name: 'row 1: fresh, no files -> issue created, no comment',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [],
      createIssueBehavior: 'success',
      commentBehavior: 'notCalled',
      expectCreateIssueCalls: 1,
      expectAttachmentCalls: 0,
      expectCommentCalls: 0,
      expectOutcome: { kind: 'resolves' },
      expectFinalUploaded: [],
      expectFinalCommented: [],
    },
    {
      name: 'row 2: fresh, [A] succeeds -> issue created, comment with A posted',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [{ name: 'A.png', outcome: 'success' }],
      createIssueBehavior: 'success',
      commentBehavior: 'success',
      expectCreateIssueCalls: 1,
      expectAttachmentCalls: 1,
      expectCommentCalls: 1,
      expectOutcome: { kind: 'resolves' },
      expectFinalUploaded: ['A.png'],
      expectFinalCommented: ['A.png'],
      expectCommentBodyIncludes: [markdownFor('A.png')],
    },
    {
      name: 'row 3: fresh, [A,B], A succeeds/B fails -> comment with A only, created notice naming B',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [
        { name: 'A.png', outcome: 'success' },
        { name: 'B.png', outcome: 'failure' },
      ],
      createIssueBehavior: 'success',
      commentBehavior: 'success',
      expectCreateIssueCalls: 1,
      expectAttachmentCalls: 2,
      expectCommentCalls: 1,
      expectOutcome: {
        kind: 'createdWithNotice',
        failedFileNames: ['B.png'],
        commentPostError: null,
      },
      expectFinalUploaded: ['A.png'],
      expectFinalCommented: ['A.png'],
      expectCommentBodyIncludes: [markdownFor('A.png')],
    },
    {
      name: 'row 4: fresh, [A,B], A fails but B still succeeds independently -> comment with B only, created notice naming A',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [
        { name: 'A.png', outcome: 'failure' },
        { name: 'B.png', outcome: 'success' },
      ],
      createIssueBehavior: 'success',
      commentBehavior: 'success',
      expectCreateIssueCalls: 1,
      expectAttachmentCalls: 2,
      expectCommentCalls: 1,
      expectOutcome: {
        kind: 'createdWithNotice',
        failedFileNames: ['A.png'],
        commentPostError: null,
      },
      expectFinalUploaded: ['B.png'],
      expectFinalCommented: ['B.png'],
      expectCommentBodyIncludes: [markdownFor('B.png')],
    },
    {
      name: 'row 5: fresh, [A,B] both fail -> no comment, created notice naming both',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [
        { name: 'A.png', outcome: 'failure' },
        { name: 'B.png', outcome: 'failure' },
      ],
      createIssueBehavior: 'success',
      commentBehavior: 'notCalled',
      expectCreateIssueCalls: 1,
      expectAttachmentCalls: 2,
      expectCommentCalls: 0,
      expectOutcome: {
        kind: 'createdWithNotice',
        failedFileNames: ['A.png', 'B.png'],
        commentPostError: null,
      },
      expectFinalUploaded: [],
      expectFinalCommented: [],
    },
    {
      name: 'row 6: fresh, [A,B] both succeed but the comment-post call itself fails -> created notice naming the comment failure, keeps both uploads',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [
        { name: 'A.png', outcome: 'success' },
        { name: 'B.png', outcome: 'success' },
      ],
      createIssueBehavior: 'success',
      commentBehavior: 'apiFailure',
      expectCreateIssueCalls: 1,
      expectAttachmentCalls: 2,
      expectCommentCalls: 1,
      expectOutcome: {
        kind: 'createdWithNotice',
        failedFileNames: [],
        commentPostError: 'comment post failed',
      },
      expectFinalUploaded: ['A.png', 'B.png'],
      expectFinalCommented: [],
      expectCommentBodyIncludes: [markdownFor('A.png'), markdownFor('B.png')],
    },
    {
      name: 'row 7: existing issue, B still pending -> no new issue, B uploads and comment succeeds',
      priorIssueUrl: ISSUE_URL,
      priorUploaded: [],
      priorCommented: [],
      files: [{ name: 'B.png', outcome: 'success' }],
      createIssueBehavior: 'failure',
      commentBehavior: 'success',
      expectCreateIssueCalls: 0,
      expectAttachmentCalls: 1,
      expectCommentCalls: 1,
      expectOutcome: { kind: 'resolves' },
      expectFinalUploaded: ['B.png'],
      expectFinalCommented: ['B.png'],
      expectCommentBodyIncludes: [markdownFor('B.png')],
    },
    {
      name: 'row 8: existing issue, B still pending, B fails again -> no duplicate issue, created notice naming B with the same issue url',
      priorIssueUrl: ISSUE_URL,
      priorUploaded: [],
      priorCommented: [],
      files: [{ name: 'B.png', outcome: 'failure' }],
      createIssueBehavior: 'failure',
      commentBehavior: 'notCalled',
      expectCreateIssueCalls: 0,
      expectAttachmentCalls: 1,
      expectCommentCalls: 0,
      expectOutcome: {
        kind: 'createdWithNotice',
        failedFileNames: ['B.png'],
        commentPostError: null,
      },
      expectFinalUploaded: [],
      expectFinalCommented: [],
    },
    {
      name: 'row 9: existing issue, A and B already uploaded, only the comment is pending -> retried comment succeeds without any re-upload',
      priorIssueUrl: ISSUE_URL,
      priorUploaded: [
        ['A.png', markdownFor('A.png')],
        ['B.png', markdownFor('B.png')],
      ],
      priorCommented: [],
      files: [],
      createIssueBehavior: 'failure',
      commentBehavior: 'success',
      expectCreateIssueCalls: 0,
      expectAttachmentCalls: 0,
      expectCommentCalls: 1,
      expectOutcome: { kind: 'resolves' },
      expectFinalUploaded: ['A.png', 'B.png'],
      expectFinalCommented: ['A.png', 'B.png'],
      expectCommentBodyIncludes: [markdownFor('A.png'), markdownFor('B.png')],
    },
    {
      name: 'row 10: fresh, issue creation itself fails -> no issue created at all, nothing else runs',
      priorIssueUrl: null,
      priorUploaded: [],
      priorCommented: [],
      files: [{ name: 'A.png', outcome: 'success' }],
      createIssueBehavior: 'failure',
      commentBehavior: 'notCalled',
      expectCreateIssueCalls: 3,
      expectAttachmentCalls: 0,
      expectCommentCalls: 0,
      expectOutcome: {
        kind: 'rejectsPropagated',
        message: 'create issue failed',
      },
      expectFinalUploaded: [],
      expectFinalCommented: [],
    },
  ];

  it.each(rows)('$name', async (row) => {
    const createIssueSpy = jest.spyOn(consoleApi, 'postConsoleCreateIssue');
    if (row.createIssueBehavior === 'success') {
      createIssueSpy.mockResolvedValue(ISSUE_URL);
    } else {
      createIssueSpy.mockRejectedValue(new Error('create issue failed'));
    }

    const attachmentSpy = jest.spyOn(consoleApi, 'postConsoleAttachment');
    attachmentSpy.mockImplementation(async (request) => {
      const attempt = row.files.find((f) => f.name === request.fileName);
      if (attempt?.outcome === 'failure') {
        throw new Error(`${request.fileName} upload failed`);
      }
      return markdownFor(request.fileName);
    });

    const commentSpy = jest.spyOn(consoleApi, 'postConsoleComment');
    if (row.commentBehavior === 'success') {
      commentSpy.mockImplementation(async (request) => ({
        posted: true,
        comment: {
          id: 1,
          author: 'bot',
          body: request.body,
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      }));
    } else if (row.commentBehavior === 'apiFailure') {
      commentSpy.mockResolvedValue({
        posted: false,
        error: 'comment post failed',
        rateLimitResetAt: null,
      });
    } else {
      commentSpy.mockImplementation(async () => {
        throw new Error('postConsoleComment must not be called for this row');
      });
    }

    const progress =
      row.priorIssueUrl === null &&
      row.priorUploaded.length === 0 &&
      row.priorCommented.length === 0
        ? createEmptyAttachmentSubmissionProgress()
        : buildProgress(
            row.priorIssueUrl,
            row.priorUploaded,
            row.priorCommented,
          );

    const params = {
      storyName: null,
      agentOptionId: null,
      title: 'Task with attachments',
      body: null,
      files: row.files.map((f) => makeFile(f.name)),
    };

    let thrown: unknown = null;
    let resolved = false;
    const notices: string[] = [];
    try {
      await createIssueWithAttachments(
        pjcode,
        nameWithOwner,
        params,
        progress,
        (notice) => notices.push(notice.message),
      );
      resolved = true;
    } catch (error) {
      thrown = error;
    }

    if (row.expectOutcome.kind === 'resolves') {
      expect(resolved).toBe(true);
      expect(notices).toEqual([]);
    } else if (row.expectOutcome.kind === 'rejectsPropagated') {
      expect(resolved).toBe(false);
      expect(thrown).toBeInstanceOf(Error);
      expect((thrown as Error).message).toBe(row.expectOutcome.message);
      expect(notices).toEqual([]);
    } else {
      expect(resolved).toBe(true);
      expect(thrown).toBeNull();
      expect(progress.issueUrl).not.toBeNull();
      expect(notices).toHaveLength(1);
      expect(notices[0]).toContain(progress.issueUrl as string);
      for (const fileName of row.expectOutcome.failedFileNames) {
        expect(notices[0]).toContain(fileName);
      }
    }

    expect(createIssueSpy).toHaveBeenCalledTimes(row.expectCreateIssueCalls);
    expect(attachmentSpy).toHaveBeenCalledTimes(row.expectAttachmentCalls);
    expect(commentSpy).toHaveBeenCalledTimes(row.expectCommentCalls);

    expect(
      Array.from(progress.uploadedMarkdownByFileName.keys()).sort(),
    ).toEqual([...row.expectFinalUploaded].sort());
    expect(Array.from(progress.commentedFileNames).sort()).toEqual(
      [...row.expectFinalCommented].sort(),
    );

    if (row.expectCommentBodyIncludes !== undefined) {
      const call = commentSpy.mock.calls[0][0];
      for (const snippet of row.expectCommentBodyIncludes) {
        expect(call.body).toContain(snippet);
      }
    }

    if (row.priorIssueUrl !== null) {
      expect(progress.issueUrl).toBe(row.priorIssueUrl);
    } else if (row.createIssueBehavior === 'success') {
      expect(progress.issueUrl).toBe(ISSUE_URL);
    } else {
      expect(progress.issueUrl).toBeNull();
    }
  });

  it('resumes across two calls with the same progress object: a partial file failure, then a retry of only the failed file succeeds (rows 3 -> 7)', async () => {
    const progress = createEmptyAttachmentSubmissionProgress();
    const createIssueSpy = jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);

    let bUploadAttempts = 0;
    const attachmentSpy = jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => {
        if (request.fileName === 'B.png') {
          bUploadAttempts += 1;
          if (bUploadAttempts === 1) {
            throw new Error('B upload failed');
          }
        }
        return markdownFor(request.fileName);
      });

    const commentSpy = jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockImplementation(async (request) => ({
        posted: true,
        comment: {
          id: 1,
          author: 'bot',
          body: request.body,
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      }));

    const firstParams = {
      storyName: null,
      agentOptionId: null,
      title: 'Task with attachments',
      body: null,
      files: [makeFile('A.png'), makeFile('B.png')],
    };

    const firstNotices: string[] = [];
    await createIssueWithAttachments(
      pjcode,
      nameWithOwner,
      firstParams,
      progress,
      (notice) => firstNotices.push(notice.message),
    );
    expect(firstNotices).toHaveLength(1);
    expect(firstNotices[0]).toContain(ISSUE_URL);
    expect(firstNotices[0]).toContain('B.png');
    expect(createIssueSpy).toHaveBeenCalledTimes(1);
    expect(progress.issueUrl).toBe(ISSUE_URL);
    expect(Array.from(progress.uploadedMarkdownByFileName.keys())).toEqual([
      'A.png',
    ]);
    expect(Array.from(progress.commentedFileNames)).toEqual(['A.png']);

    const secondParams = {
      storyName: null,
      agentOptionId: null,
      title: 'Task with attachments',
      body: null,
      files: [makeFile('B.png')],
    };

    let secondResolved = false;
    await createIssueWithAttachments(
      pjcode,
      nameWithOwner,
      secondParams,
      progress,
    ).then(() => {
      secondResolved = true;
    });
    expect(secondResolved).toBe(true);

    expect(createIssueSpy).toHaveBeenCalledTimes(1);
    const aAttachmentCalls = attachmentSpy.mock.calls.filter(
      ([request]) => request.fileName === 'A.png',
    );
    expect(aAttachmentCalls).toHaveLength(1);
    expect(
      Array.from(progress.uploadedMarkdownByFileName.keys()).sort(),
    ).toEqual(['A.png', 'B.png']);
    expect(Array.from(progress.commentedFileNames).sort()).toEqual([
      'A.png',
      'B.png',
    ]);
    expect(commentSpy).toHaveBeenCalledTimes(2);
    const secondCommentCall = commentSpy.mock.calls[1][0];
    expect(secondCommentCall.body).toContain(markdownFor('B.png'));
    expect(secondCommentCall.body).not.toContain(markdownFor('A.png'));
  });

  it('resumes across two calls with the same progress object: successful uploads with a failed comment post, then a retry resends only the comment using the retained links (rows 6 -> 9)', async () => {
    const progress = createEmptyAttachmentSubmissionProgress();
    const createIssueSpy = jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);

    const attachmentSpy = jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => markdownFor(request.fileName));

    let commentAttempts = 0;
    const commentSpy = jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockImplementation(async (request) => {
        commentAttempts += 1;
        if (commentAttempts === 1) {
          return {
            posted: false,
            error: 'comment post failed',
            rateLimitResetAt: null,
          };
        }
        return {
          posted: true,
          comment: {
            id: 2,
            author: 'bot',
            body: request.body,
            createdAt: '2026-06-19T00:00:00.000Z',
          },
        };
      });

    const firstParams = {
      storyName: null,
      agentOptionId: null,
      title: 'Task with attachments',
      body: null,
      files: [makeFile('A.png'), makeFile('B.png')],
    };

    const firstNotices: string[] = [];
    await createIssueWithAttachments(
      pjcode,
      nameWithOwner,
      firstParams,
      progress,
      (notice) => firstNotices.push(notice.message),
    );
    expect(firstNotices).toHaveLength(1);
    expect(firstNotices[0]).toContain(ISSUE_URL);
    expect(createIssueSpy).toHaveBeenCalledTimes(1);
    expect(attachmentSpy).toHaveBeenCalledTimes(2);
    expect(
      Array.from(progress.uploadedMarkdownByFileName.keys()).sort(),
    ).toEqual(['A.png', 'B.png']);
    expect(Array.from(progress.commentedFileNames)).toEqual([]);

    const secondParams = {
      storyName: null,
      agentOptionId: null,
      title: 'Task with attachments',
      body: null,
      files: [],
    };

    let secondResolved = false;
    await createIssueWithAttachments(
      pjcode,
      nameWithOwner,
      secondParams,
      progress,
    ).then(() => {
      secondResolved = true;
    });
    expect(secondResolved).toBe(true);

    expect(createIssueSpy).toHaveBeenCalledTimes(1);
    expect(attachmentSpy).toHaveBeenCalledTimes(2);
    expect(commentSpy).toHaveBeenCalledTimes(2);
    const secondCommentCall = commentSpy.mock.calls[1][0];
    expect(secondCommentCall.body).toContain(markdownFor('A.png'));
    expect(secondCommentCall.body).toContain(markdownFor('B.png'));
    expect(Array.from(progress.commentedFileNames).sort()).toEqual([
      'A.png',
      'B.png',
    ]);
  });

  it('wraps a thrown postConsoleComment rejection into a clean message while keeping already-uploaded file links', async () => {
    const progress = createEmptyAttachmentSubmissionProgress();
    const createIssueSpy = jest
      .spyOn(consoleApi, 'postConsoleCreateIssue')
      .mockResolvedValue(ISSUE_URL);

    const attachmentSpy = jest
      .spyOn(consoleApi, 'postConsoleAttachment')
      .mockImplementation(async (request) => markdownFor(request.fileName));

    const commentSpy = jest
      .spyOn(consoleApi, 'postConsoleComment')
      .mockRejectedValue(new Error('network exploded'));

    const params = {
      storyName: null,
      agentOptionId: null,
      title: 'Task with attachments',
      body: null,
      files: [makeFile('A.png'), makeFile('B.png')],
    };

    const notices: string[] = [];
    await createIssueWithAttachments(
      pjcode,
      nameWithOwner,
      params,
      progress,
      (notice) => notices.push(notice.message),
    );

    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain(ISSUE_URL);
    expect(notices[0]).not.toContain('network exploded');
    expect(createIssueSpy).toHaveBeenCalledTimes(1);
    expect(attachmentSpy).toHaveBeenCalledTimes(2);
    expect(commentSpy).toHaveBeenCalledTimes(1);
    expect(
      Array.from(progress.uploadedMarkdownByFileName.keys()).sort(),
    ).toEqual(['A.png', 'B.png']);
    expect(Array.from(progress.commentedFileNames)).toEqual([]);
  });
});

describe('attachmentSubmissionParamsChanged', () => {
  const baseParams: IssueCreateParams = {
    storyName: 'TDPM Console port',
    agentOptionId: 'ag1',
    title: 'Original title',
    body: 'Original body',
    files: [],
  };

  const makeFile = (name: string): File => new File(['x'], name);

  type Row = {
    name: string;
    previous: IssueCreateParams;
    current: IssueCreateParams;
    expected: boolean;
  };

  const rows: Row[] = [
    {
      name: 'returns false when every compared field is identical and files are also identical',
      previous: baseParams,
      current: { ...baseParams },
      expected: false,
    },
    {
      name: 'returns false when only files differ (files are excluded from the comparison)',
      previous: { ...baseParams, files: [] },
      current: { ...baseParams, files: [makeFile('A.png')] },
      expected: false,
    },
    {
      name: 'returns true when title differs (all else same)',
      previous: baseParams,
      current: { ...baseParams, title: 'Edited title' },
      expected: true,
    },
    {
      name: 'returns true when body differs (all else same)',
      previous: baseParams,
      current: { ...baseParams, body: 'Edited body' },
      expected: true,
    },
    {
      name: 'returns true when storyName differs (all else same)',
      previous: baseParams,
      current: { ...baseParams, storyName: 'Other story' },
      expected: true,
    },
    {
      name: 'returns true when agentOptionId differs (all else same)',
      previous: baseParams,
      current: { ...baseParams, agentOptionId: 'ag2' },
      expected: true,
    },
  ];

  it.each(rows)('$name', ({ previous, current, expected }) => {
    expect(attachmentSubmissionParamsChanged(previous, current)).toBe(expected);
  });
});

describe('ConsolePage comment elapsed-time label live update', () => {
  it('switches a comment elapsed-time label from "just now" to "1 minute ago" once its age crosses the 45-second wording boundary during the live interval tick (SC-006)', async () => {
    jest.useFakeTimers();
    try {
      localStorage.clear();
      window.history.replaceState({}, '', '/projects/acme/prs?k=token');
      const commentCreatedAt = new Date(Date.now() - 10 * 1000).toISOString();
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => listPayload(listMatch[1]),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url.startsWith('/api/comments')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              comments: [
                {
                  id: 1,
                  author: 'reviewer',
                  body: 'Looks good.',
                  createdAt: commentCreatedAt,
                },
              ],
            }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByText, findByText, container } = render(<ConsolePage />);
      await waitFor(() => {
        expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
      });
      fireEvent.click(getByText('Add serveConsole subcommand'));
      expect(await findByText('Approve & Merge')).toBeInTheDocument();

      await waitFor(() => {
        expect(
          container.querySelector('.console-comment-time')?.textContent,
        ).toBe('just now');
      });

      const commentTimeLabel = (): string | null | undefined =>
        container.querySelector('.console-comment-time')?.textContent;

      const liveRefreshIntervalTickDurationMs = 1000;
      const tickCountReachingOneSecondBeforeFortyFiveSecondBoundary = 34;
      for (
        let tick = 0;
        tick < tickCountReachingOneSecondBeforeFortyFiveSecondBoundary;
        tick += 1
      ) {
        act(() => {
          jest.advanceTimersByTime(liveRefreshIntervalTickDurationMs);
        });
      }
      expect(commentTimeLabel()).toBe('just now');

      const tickCountWithinTwoSecondLatencyBoundAfterBoundaryIsCrossed = 2;
      for (
        let tick = 0;
        tick < tickCountWithinTwoSecondLatencyBoundAfterBoundaryIsCrossed;
        tick += 1
      ) {
        act(() => {
          jest.advanceTimersByTime(liveRefreshIntervalTickDurationMs);
        });
      }
      expect(commentTimeLabel()).toBe('1 minute ago');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage operation bar status buttons', () => {
  const taskTitle = 'Task opened to read the operation bar status buttons';
  const inTmuxByHumanName = 'In Tmux by human';
  const todoByHumanName = 'Todo by human';
  const awaitingWorkspaceName = 'Awaiting Workspace';
  const unreadName = 'Unread';
  const allStatusButtonNames = [
    inTmuxByHumanName,
    todoByHumanName,
    awaitingWorkspaceName,
  ];

  const allRowFieldsStoriesUrl =
    '/projects/acme/stories?k=token' +
    '&shownStoryField=story' +
    '&shownStoryField=status' +
    '&shownStoryField=dependedIssueUrl' +
    '&shownStoryField=nextActionDate' +
    '&shownStoryField=nextActionHour' +
    '&shownStoryField=agent';

  const statusOptionsNamed = (names: string[]) =>
    names.map((name, index) => ({
      id: `operation-bar-status-${index}`,
      name,
      color: 'BLUE',
    }));

  const taskItem = (status: string) => ({
    number: 3490,
    title: taskTitle,
    url: 'https://github.com/o/r/issues/3490',
    repo: 'o/r',
    nameWithOwner: 'o/r',
    projectItemId: 'PVTI_OPERATION_BAR',
    itemId: 'PVTI_OPERATION_BAR',
    isPr: false,
    relatedOpenPullRequestUrls: [],
    story: 'TDPM Console port',
    status,
    agent: null,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: '2026-06-17T00:00:00.000Z',
  });

  const installFetchWithActiveTabPayload = (
    activeTab: string,
    activeTabPayload: object,
  ): void => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const requestedTab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            requestedTab === activeTab
              ? activeTabPayload
              : {
                  ...listPayload(requestedTab),
                  statusOptions: statusOptionsNamed(allStatusButtonNames),
                },
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.startsWith('/api/issuetitle')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            state: 'open',
            merged: false,
            isPullRequest: false,
            title: taskTitle,
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  };

  beforeEach(() => {
    localStorage.clear();
  });

  const postedBodyOf = (url: string): Record<string, unknown> | undefined => {
    const calls = (global.fetch as unknown as jest.Mock).mock.calls as [
      string,
      { body?: string },
    ][];
    const call = calls.filter(([requestUrl]) => requestUrl === url).at(-1);
    return call?.[1]?.body === undefined
      ? undefined
      : (JSON.parse(call[1].body) as Record<string, unknown>);
  };

  it('replaces the depended issue URL of a row task from the stories tab in replace mode', async () => {
    window.history.replaceState({}, '', allRowFieldsStoriesUrl);
    installFetchWithActiveTabPayload('stories', {
      ...listPayload('stories'),
      statusOptions: statusOptionsNamed(allStatusButtonNames),
      stories: [
        {
          storyName: 'TDPM Console port',
          storyOptionId: 'st1',
          color: 'BLUE',
          description: '',
          openItemCount: 1,
          storyViewUrl: null,
          items: [taskItem(todoByHumanName)],
        },
      ],
    });

    const { findByRole, findByLabelText } = render(<ConsolePage />);
    fireEvent.click(await findByRole('button', { name: 'Show tasks' }));
    const input = await findByLabelText('Set depended issue URL');
    fireEvent.change(input, {
      target: { value: 'https://github.com/o/r/issues/9' },
    });
    fireEvent.blur(input);

    commitQueuedActionNow(document.body);
    await waitFor(() =>
      expect(postedBodyOf('/api/setdependedissueurl')).toBeDefined(),
    );
    expect(postedBodyOf('/api/setdependedissueurl')).toEqual({
      pjcode: 'acme',
      issueUrl: 'https://github.com/o/r/issues/3490',
      dependedIssueUrl: 'https://github.com/o/r/issues/9',
      projectItemId: 'PVTI_OPERATION_BAR',
      replaceExisting: true,
      actionId: expect.any(String),
      acceptsInProgress: true,
    });
  });

  it('posts the chosen next action date and hour of a row task from the stories tab', async () => {
    window.history.replaceState({}, '', allRowFieldsStoriesUrl);
    installFetchWithActiveTabPayload('stories', {
      ...listPayload('stories'),
      statusOptions: statusOptionsNamed(allStatusButtonNames),
      stories: [
        {
          storyName: 'TDPM Console port',
          storyOptionId: 'st1',
          color: 'BLUE',
          description: '',
          openItemCount: 1,
          storyViewUrl: null,
          items: [taskItem(todoByHumanName)],
        },
      ],
    });

    const { findByRole, findByLabelText } = render(<ConsolePage />);
    fireEvent.click(await findByRole('button', { name: 'Show tasks' }));
    const dateInput = await findByLabelText('Set next action date');
    fireEvent.change(dateInput, {
      target: { value: '2026-08-01' },
    });
    fireEvent.blur(dateInput);
    commitQueuedActionNow(document.body);
    await waitFor(() =>
      expect(postedBodyOf('/api/triage')).toMatchObject({
        action: 'set_next_action_date',
        projectItemId: 'PVTI_OPERATION_BAR',
        nextActionDate: '2026-08-01',
      }),
    );
    fireEvent.change(await findByLabelText('Set next action hour'), {
      target: { value: '10' },
    });
    commitQueuedActionNow(document.body);
    await waitFor(() =>
      expect(postedBodyOf('/api/triage')).toMatchObject({
        action: 'set_next_action_hour',
        projectItemId: 'PVTI_OPERATION_BAR',
        nextActionHour: 10,
      }),
    );
  });

  it.each([
    {
      name: 'story',
      change: async (view: ReturnType<typeof render>) => {
        await waitFor(() =>
          expect(
            within(view.getByLabelText('Set story')).getByRole('option', {
              name: 'Second story',
            }),
          ).toBeInTheDocument(),
        );
        fireEvent.change(view.getByLabelText('Set story'), {
          target: { value: 'st2' },
        });
      },
      apiPath: '/api/triage',
      body: {
        action: 'set_story',
        storyOptionId: 'st2',
        acceptsInProgress: true,
      },
    },
    {
      name: 'agent',
      change: async (view: ReturnType<typeof render>) => {
        await waitFor(() =>
          expect(
            within(view.getByLabelText('Set agent')).getByRole('option', {
              name: 'pr-reviewer',
            }),
          ).toBeInTheDocument(),
        );
        fireEvent.change(view.getByLabelText('Set agent'), {
          target: { value: 'ag2' },
        });
      },
      apiPath: '/api/triage',
      body: {
        action: 'set_agent',
        agentOptionId: 'ag2',
        acceptsInProgress: true,
      },
    },
    {
      name: 'status',
      change: (view: ReturnType<typeof render>) =>
        fireEvent.change(view.getByLabelText('Set status'), {
          target: { value: 'status-awaiting' },
        }),
      apiPath: '/api/triage',
      body: {
        action: 'set_status',
        statusName: awaitingWorkspaceName,
        acceptsInProgress: true,
      },
    },
    {
      name: 'depended issue URL',
      change: (view: ReturnType<typeof render>) => {
        const input = view.getByLabelText('Set depended issue URL');
        fireEvent.change(input, {
          target: { value: 'https://github.com/o/r/issues/9' },
        });
        fireEvent.blur(input);
      },
      apiPath: '/api/setdependedissueurl',
      body: {
        issueUrl: 'https://github.com/o/r/issues/3490',
        dependedIssueUrl: 'https://github.com/o/r/issues/9',
        projectItemId: 'PVTI_OPERATION_BAR',
        replaceExisting: true,
      },
    },
    {
      name: 'next action date',
      change: (view: ReturnType<typeof render>) => {
        const input = view.getByLabelText('Set next action date');
        fireEvent.change(input, { target: { value: '2026-08-01' } });
        fireEvent.blur(input);
      },
      apiPath: '/api/triage',
      body: {
        action: 'set_next_action_date',
        nextActionDate: '2026-08-01',
        acceptsInProgress: true,
      },
    },
    {
      name: 'next action hour',
      change: (view: ReturnType<typeof render>) =>
        fireEvent.change(view.getByLabelText('Set next action hour'), {
          target: { value: '10' },
        }),
      apiPath: '/api/triage',
      body: {
        action: 'set_next_action_hour',
        nextActionHour: 10,
        acceptsInProgress: true,
      },
    },
  ])(
    'holds and replays the $name row change with the live request contract while offline',
    async ({ change, apiPath, body }) => {
      let view: ReturnType<typeof render> | undefined;
      try {
        window.history.replaceState({}, '', allRowFieldsStoriesUrl);
        const activePayload = {
          ...listPayload('stories'),
          statusOptions: [
            ...statusOptionsNamed(allStatusButtonNames),
            {
              id: 'status-awaiting',
              name: awaitingWorkspaceName,
              color: 'BLUE',
            },
          ],
          storyOptions: [
            { id: 'st1', name: 'TDPM Console port', color: 'BLUE' },
            { id: 'st2', name: 'Second story', color: 'GREEN' },
          ],
          agentOptions: [
            { id: 'ag1', name: 'developer', color: 'GRAY' },
            { id: 'ag2', name: 'pr-reviewer', color: 'GRAY' },
          ],
          stories: [
            {
              storyName: 'TDPM Console port',
              storyOptionId: 'st1',
              color: 'BLUE',
              description: '',
              openItemCount: 1,
              storyViewUrl: null,
              items: [taskItem(todoByHumanName)],
            },
            {
              storyName: 'Second story',
              storyOptionId: 'st2',
              color: 'GREEN',
              description: '',
              openItemCount: 0,
              storyViewUrl: null,
              items: [],
            },
          ],
        };
        let online = false;
        const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
          const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
          if (listMatch !== null) {
            return {
              ok: true,
              status: 200,
              json: async () => activePayload,
            } as Response;
          }
          if (init?.method === 'POST' && !online) {
            throw new TypeError('Failed to fetch');
          }
          return { ok: true, status: 200, json: async () => ({}) } as Response;
        });
        global.fetch = fetchMock as unknown as typeof fetch;
        view = render(<ConsolePage />);
        fireEvent.click(
          (await view.findAllByRole('button', { name: 'Show tasks' }))[0],
        );
        jest.useFakeTimers();
        await change(view);
        await act(async () => {
          await whenPersistedWritesSettled();
          jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
          await Promise.resolve();
          await Promise.resolve();
        });
        await waitFor(() =>
          expect(
            fetchMock.mock.calls.filter(
              ([url, init]) => url === apiPath && init?.method === 'POST',
            ),
          ).toHaveLength(1),
        );
        const held = (await readDurableSubmits())[0];
        const liveRequestBody = postedBodyOf(apiPath);
        const liveActionId = liveRequestBody?.actionId;
        expect(typeof liveActionId).toBe('string');
        expect(liveRequestBody).toEqual(
          expect.objectContaining({
            ...body,
            acceptsInProgress: true,
            actionId: liveActionId,
          }),
        );
        expect(held).toEqual(
          expect.objectContaining({
            apiPath,
            requestBody: expect.objectContaining(body),
          }),
        );
        expect(held.requestBody).toEqual(
          expect.objectContaining({
            acceptsInProgress: true,
            actionId: liveActionId,
          }),
        );
        online = true;
        await flushPersistedConsoleActions();
        expect(await readDurableSubmits()).toHaveLength(0);
        const replay = fetchMock.mock.calls.find(
          ([url, init]) => url === apiPath && init?.method === 'POST',
        );
        expect(JSON.parse(String(replay?.[1]?.body))).toEqual(held.requestBody);
      } finally {
        view?.unmount();
        await settlePersistence();
        await replacePersistedConsoleActionsForStory([]);
        jest.useRealTimers();
      }
    },
  );

  it('requires the live request to carry the persisted actionId for set next action hour', async () => {
    window.history.replaceState({}, '', allRowFieldsStoriesUrl);
    installFetchWithActiveTabPayload('stories', {
      ...listPayload('stories'),
      statusOptions: statusOptionsNamed(allStatusButtonNames),
      stories: [
        {
          storyName: 'TDPM Console port',
          storyOptionId: 'st1',
          color: 'BLUE',
          description: '',
          openItemCount: 1,
          storyViewUrl: null,
          items: [taskItem(todoByHumanName)],
        },
      ],
    });

    const { findByRole, findByLabelText } = render(<ConsolePage />);
    fireEvent.click(await findByRole('button', { name: 'Show tasks' }));
    fireEvent.change(await findByLabelText('Set next action hour'), {
      target: { value: '10' },
    });

    commitQueuedActionNow(document.body);
    await waitFor(() =>
      expect(postedBodyOf('/api/triage')).toMatchObject({
        action: 'set_next_action_hour',
        actionId: expect.any(String),
      }),
    );
    const actionId = postedBodyOf('/api/triage')?.actionId;
    expect(typeof actionId).toBe('string');
    expect(actionId).not.toBe('');
  });

  it('renders the In Tmux by human, Todo by human and Awaiting Workspace buttons in the operation bar of a non-closed task opened from a story of the stories tab', async () => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    installFetchWithActiveTabPayload('stories', {
      ...listPayload('stories'),
      statusOptions: statusOptionsNamed(allStatusButtonNames),
      stories: [
        {
          storyName: 'TDPM Console port',
          storyOptionId: 'st1',
          color: 'BLUE',
          description: '',
          openItemCount: 1,
          storyViewUrl: null,
          items: [taskItem(todoByHumanName)],
        },
      ],
    });

    const { findByRole } = render(<ConsolePage />);
    fireEvent.click(await findByRole('button', { name: 'Show tasks' }));
    fireEvent.click(await findByRole('button', { name: taskTitle }));

    expect(
      await findByRole('button', { name: inTmuxByHumanName }),
    ).toBeInTheDocument();
    expect(
      await findByRole('button', { name: todoByHumanName }),
    ).toBeInTheDocument();
    expect(
      await findByRole('button', { name: awaitingWorkspaceName }),
    ).toBeInTheDocument();
  });

  type OperationBarStatusButtonCase = {
    tab: string;
    taskStatus: string;
    statusOptionNames: string[];
    expectedButtonNames: string[];
    absentButtonNames: string[];
  };

  const operationBarStatusButtonCases: OperationBarStatusButtonCase[] = [
    {
      tab: 'workflow-blocker',
      taskStatus: awaitingWorkspaceName,
      statusOptionNames: [unreadName, ...allStatusButtonNames],
      expectedButtonNames: allStatusButtonNames,
      absentButtonNames: [unreadName],
    },
    {
      tab: 'prs',
      taskStatus: 'Awaiting Owner',
      statusOptionNames: [unreadName, ...allStatusButtonNames],
      expectedButtonNames: allStatusButtonNames,
      absentButtonNames: [unreadName],
    },
    {
      tab: 'failed-preparation',
      taskStatus: 'Failed Preparation',
      statusOptionNames: [unreadName, todoByHumanName, awaitingWorkspaceName],
      expectedButtonNames: [todoByHumanName, awaitingWorkspaceName],
      absentButtonNames: [inTmuxByHumanName, unreadName],
    },
    {
      tab: 'todo-by-human',
      taskStatus: todoByHumanName,
      statusOptionNames: [unreadName, ...allStatusButtonNames],
      expectedButtonNames: allStatusButtonNames,
      absentButtonNames: [unreadName],
    },
    {
      tab: 'queued',
      taskStatus: awaitingWorkspaceName,
      statusOptionNames: [unreadName, ...allStatusButtonNames],
      expectedButtonNames: allStatusButtonNames,
      absentButtonNames: [unreadName],
    },
  ];

  it.each(operationBarStatusButtonCases)(
    'renders exactly the status buttons of the $tab tab in the operation bar of a non-closed task opened from that tab',
    async ({
      tab,
      taskStatus,
      statusOptionNames,
      expectedButtonNames,
      absentButtonNames,
    }) => {
      window.history.replaceState({}, '', `/projects/acme/${tab}?k=token`);
      installFetchWithActiveTabPayload(tab, {
        ...listPayload(tab),
        statusOptions: statusOptionsNamed(statusOptionNames),
        items: [taskItem(taskStatus)],
      });

      const { findByRole, queryByRole } = render(<ConsolePage />);
      fireEvent.click(
        await findByRole('button', { name: new RegExp(taskTitle) }),
      );

      for (const expectedButtonName of expectedButtonNames) {
        expect(
          await findByRole('button', { name: expectedButtonName }),
        ).toBeInTheDocument();
      }
      for (const absentButtonName of absentButtonNames) {
        expect(queryByRole('button', { name: absentButtonName })).toBeNull();
      }
    },
  );
});

describe('ConsolePage Set Depended Issue submission and Undo return to the submitted task', () => {
  type ScenarioTabName = 'prs';

  type ScenarioTask = {
    number: number;
    title: string;
    status: string;
  };

  type ScenarioState = {
    tabTasks: Partial<Record<ScenarioTabName, ScenarioTask[]>>;
    generatedAt: string;
    writeOutcome: 'succeeds';
  };

  type ScenarioView = ReturnType<typeof render>;

  const INITIAL_SNAPSHOT_GENERATED_AT = '2026-06-19T00:00:00.000Z';
  const FIRST_AWAITING_OWNER_TASK: ScenarioTask = {
    number: 101,
    title: 'Prepare the rollout checklist',
    status: 'Awaiting Owner',
  };
  const SECOND_AWAITING_OWNER_TASK: ScenarioTask = {
    number: 102,
    title: 'Review the migration plan',
    status: 'Awaiting Owner',
  };

  const projectItemIdOf = (task: ScenarioTask): string => `PVTI_${task.number}`;

  const panelLabelOf = (task: ScenarioTask): string => `#${task.number}`;

  const buildScenarioItem = (task: ScenarioTask) => ({
    number: task.number,
    title: task.title,
    url: `https://github.com/o/r/issues/${task.number}`,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    projectItemId: projectItemIdOf(task),
    itemId: projectItemIdOf(task),
    isPr: false,
    relatedOpenPullRequestUrls: [],
    story: 'TDPM Console port',
    status: task.status,
    agent: null,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: new Date(Date.UTC(2026, 5, 17, 0, 0, task.number)).toISOString(),
  });

  const buildScenarioTabPayload = (
    tasks: ScenarioTask[],
    generatedAt: string,
  ) => ({
    pjcode: 'acme',
    generatedAt,
    statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
    storyOptions: [{ id: 'st1', name: 'TDPM Console port', color: 'BLUE' }],
    storyColors: { 'TDPM Console port': { color: 'BLUE' } },
    items: tasks.map(buildScenarioItem),
  });

  const buildScenario = (
    tabTasks: ScenarioState['tabTasks'],
  ): ScenarioState => ({
    tabTasks,
    generatedAt: INITIAL_SNAPSHOT_GENERATED_AT,
    writeOutcome: 'succeeds',
  });

  const installScenarioFetch = (scenario: ScenarioState): void => {
    global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tasks = scenario.tabTasks[listMatch[1] as ScenarioTabName] ?? [];
        return {
          ok: true,
          status: 200,
          json: async () =>
            buildScenarioTabPayload(tasks, scenario.generatedAt),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  };

  const renderScenario = (scenario: ScenarioState): ScenarioView => {
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    installScenarioFetch(scenario);
    return render(<ConsolePage />);
  };

  const detailPanelTaskLabel = (container: HTMLElement): string | null =>
    container.querySelector('.console-detail-screen') === null
      ? null
      : (container.querySelector('.console-detail-number')?.textContent ??
        null);

  const activeTabLabel = (): string | null =>
    tabBar().querySelector(
      'a.console-tab[aria-current="page"] .console-tab-label',
    )?.textContent ?? null;

  const tabBadgeCount = (label: string): string | null =>
    within(tabBar())
      .queryByText(label)
      ?.closest('a')
      ?.querySelector('.console-tab-badge')?.textContent ?? null;

  const openTaskFromList = async (
    view: ScenarioView,
    task: ScenarioTask,
  ): Promise<void> => {
    await waitFor(() => expect(view.getByText(task.title)).toBeInTheDocument());
    fireEvent.click(view.getByText(task.title));
    await waitFor(() => {
      expect(detailPanelTaskLabel(view.container)).toBe(panelLabelOf(task));
    });
  };

  const submitAwaitingWorkspaceFromStatusChooser = async (
    view: ScenarioView,
  ): Promise<void> => {
    await act(async () => {
      fireEvent.click(view.getByRole('button', { name: 'Awaiting Workspace' }));
    });
  };

  const pressUndo = (view: ScenarioView): void => {
    fireEvent.click(view.getByRole('button', { name: 'Undo' }));
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  it('Undo of a Status chooser action keeps the next task in the panel and restores the Awaiting Owner count', async () => {
    const view = renderScenario(
      buildScenario({
        prs: [FIRST_AWAITING_OWNER_TASK, SECOND_AWAITING_OWNER_TASK],
      }),
    );
    await openTaskFromList(view, FIRST_AWAITING_OWNER_TASK);

    await submitAwaitingWorkspaceFromStatusChooser(view);

    await waitFor(() => {
      expect(detailPanelTaskLabel(view.container)).toBe(
        panelLabelOf(SECOND_AWAITING_OWNER_TASK),
      );
    });
    expect(tabBadgeCount('Awaiting Owner')).toBe('1');

    pressUndo(view);

    await waitFor(() => {
      expect(tabBadgeCount('Awaiting Owner')).toBe('2');
    });
    expect(activeTabLabel()).toBe('Awaiting Owner');
    expect(detailPanelTaskLabel(view.container)).toBe(
      panelLabelOf(SECOND_AWAITING_OWNER_TASK),
    );
  });
});

describe('ConsolePage story status filter', () => {
  const installStoriesFetch = (): void => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              statusOptions: [
                { id: 'd', name: 'Done', color: 'GREEN' },
                { id: 'u', name: 'Unread', color: 'ORANGE' },
              ],
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 1,
                  storyViewUrl: null,
                  items: [
                    {
                      number: 901,
                      title: 'Open story task',
                      url: 'https://github.com/o/r/issues/901',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_OPEN',
                      itemId: 'PVTI_OPEN',
                      isPr: false,
                      relatedOpenPullRequestUrls: [],
                      story: 'TDPM Console port',
                      status: 'Unread',
                      agent: null,
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: [],
                      createdAt: '2026-06-18T00:00:00.000Z',
                    },
                  ],
                },
                {
                  storyName: 'Completed Story',
                  storyOptionId: 'st3',
                  color: 'BLUE',
                  openItemCount: 1,
                  storyViewUrl: null,
                  items: [
                    {
                      number: 902,
                      title: 'Nested done task',
                      url: 'https://github.com/o/r/issues/902',
                      repo: 'o/r',
                      nameWithOwner: 'o/r',
                      projectItemId: 'PVTI_DONE',
                      itemId: 'PVTI_DONE',
                      isPr: false,
                      relatedOpenPullRequestUrls: [],
                      story: 'Completed Story',
                      status: 'Done',
                      agent: null,
                      nextActionDate: null,
                      nextActionHour: null,
                      dependedIssueUrls: [],
                      labels: [],
                      createdAt: '2026-06-18T00:00:00.000Z',
                    },
                  ],
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  };

  beforeEach(() => {
    localStorage.clear();
  });

  it('renders the new zero-item story immediately after Add story while a stored status selection hides the stories whose items do not match', async () => {
    jest.useFakeTimers();
    localStorage.setItem('console-story-selected-statuses', '["Done"]');
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          const makeStoryItem = (
            number: number,
            story: string,
            status: string,
          ) => ({
            number,
            title: `Task of ${story}`,
            url: `https://github.com/o/r/issues/${number}`,
            repo: 'o/r',
            nameWithOwner: 'o/r',
            projectItemId: `PVTI_${number}`,
            itemId: `PVTI_${number}`,
            isPr: false,
            relatedOpenPullRequestUrls: [],
            story,
            status,
            agent: null,
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: [],
            createdAt: '2026-06-18T00:00:00.000Z',
          });
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              statusOptions: [
                { id: 'd', name: 'Done', color: 'GREEN' },
                { id: 'p', name: 'Preparation', color: 'ORANGE' },
              ],
              stories: [
                {
                  storyName: 'Completed Story',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 0,
                  storyViewUrl: null,
                  items: [makeStoryItem(901, 'Completed Story', 'Done')],
                },
                {
                  storyName: 'Running Story',
                  storyOptionId: 'st2',
                  color: 'BLUE',
                  openItemCount: 1,
                  storyViewUrl: null,
                  items: [makeStoryItem(902, 'Running Story', 'Preparation')],
                },
              ],
              defaultNameWithOwner: 'o/r',
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url === '/api/addstory') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            stories: [
              {
                id: 'st1',
                name: 'Completed Story',
                color: 'BLUE',
                description: '',
              },
              {
                id: 'st2',
                name: 'Running Story',
                color: 'BLUE',
                description: '',
              },
              {
                id: 'st_new',
                name: 'My brand new story',
                color: 'RED',
                description: '',
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const {
      getByRole,
      getByPlaceholderText,
      findByRole,
      findByText,
      queryByText,
    } = render(<ConsolePage />);

    expect(await findByText('Completed Story')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
    await waitFor(() => {
      expect(queryByText('Running Story')).toBeNull();
    });

    fireEvent.click(getByRole('button', { name: 'Add story' }));
    fireEvent.change(getByPlaceholderText('Story name'), {
      target: { value: 'My brand new story' },
    });
    fireEvent.click(getByRole('button', { name: 'Create' }));
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 100);
    });

    expect(await findByText('My brand new story')).toBeInTheDocument();
    expect(queryByText('Running Story')).toBeNull();
  });

  it.each([
    {
      label: 'Hide empty is on',
      hideEmpty: 'true',
      hideTriggered: 'false',
      hideArchived: 'true',
      expectedBadge: '2',
      expectedFreshStoryRendered: false,
      expectedTriggeredStoryRendered: true,
    },
    {
      label: 'Hide empty is off',
      hideEmpty: 'false',
      hideTriggered: 'false',
      hideArchived: 'true',
      expectedBadge: '3',
      expectedFreshStoryRendered: true,
      expectedTriggeredStoryRendered: true,
    },
    {
      label: 'Hide empty and Hide triggered are on',
      hideEmpty: 'true',
      hideTriggered: 'true',
      hideArchived: 'true',
      expectedBadge: '1',
      expectedFreshStoryRendered: false,
      expectedTriggeredStoryRendered: false,
    },
    {
      label: 'Hide archived is off',
      hideEmpty: 'false',
      hideTriggered: 'false',
      hideArchived: 'false',
      expectedBadge: '4',
      expectedFreshStoryRendered: true,
      expectedTriggeredStoryRendered: true,
    },
  ])(
    'shows a Stories tab badge equal to the rendered story count under a stored status selection when $label',
    async ({
      hideEmpty,
      hideTriggered,
      hideArchived,
      expectedBadge,
      expectedFreshStoryRendered,
      expectedTriggeredStoryRendered,
    }) => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      localStorage.setItem('console-story-hide-empty', hideEmpty);
      localStorage.setItem('console-story-hide-triggered', hideTriggered);
      localStorage.setItem('console-story-hide-archived', hideArchived);
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const makeStoryItem = (
        number: number,
        story: string,
        status: string,
      ) => ({
        number,
        title: `Task of ${story}`,
        url: `https://github.com/o/r/issues/${number}`,
        repo: 'o/r',
        nameWithOwner: 'o/r',
        projectItemId: `PVTI_${number}`,
        itemId: `PVTI_${number}`,
        isPr: false,
        relatedOpenPullRequestUrls: [],
        story,
        status,
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: '2026-06-18T00:00:00.000Z',
      });
      global.fetch = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          const tab = listMatch[1];
          if (tab === 'stories') {
            return {
              ok: true,
              status: 200,
              json: async () => ({
                generatedAt: '2026-06-19T00:00:00.000Z',
                statusOptions: [
                  { id: 'd', name: 'Done', color: 'GREEN' },
                  { id: 'p', name: 'Preparation', color: 'ORANGE' },
                ],
                stories: [
                  {
                    storyName: 'Completed Story',
                    storyOptionId: 'st1',
                    color: 'BLUE',
                    openItemCount: 0,
                    storyViewUrl: null,
                    items: [makeStoryItem(901, 'Completed Story', 'Done')],
                  },
                  {
                    storyName: 'Running Story',
                    storyOptionId: 'st2',
                    color: 'BLUE',
                    openItemCount: 1,
                    storyViewUrl: null,
                    items: [makeStoryItem(902, 'Running Story', 'Preparation')],
                  },
                  {
                    storyName: 'Triggered Story',
                    storyOptionId: 'st4',
                    color: 'BLUE',
                    openItemCount: 0,
                    storyViewUrl: null,
                    items: [
                      {
                        ...makeStoryItem(903, 'Triggered Story', 'Done'),
                        nextActionDate: '2026-12-31',
                      },
                    ],
                  },
                  {
                    storyName: 'Archived Story',
                    storyOptionId: 'st5',
                    color: 'GRAY',
                    openItemCount: 0,
                    storyViewUrl: null,
                    items: [makeStoryItem(904, 'Archived Story', 'Done')],
                  },
                  {
                    storyName: 'Fresh Story',
                    storyOptionId: 'st3',
                    color: 'RED',
                    openItemCount: 0,
                    storyViewUrl: null,
                    items: [],
                  },
                ],
                defaultNameWithOwner: 'o/r',
                storyOrder: [],
              }),
            };
          }
          return { ok: true, status: 200, json: async () => listPayload(tab) };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      }) as unknown as typeof fetch;

      const { findByText, findByRole, queryByText } = render(<ConsolePage />);

      expect(await findByText('Completed Story')).toBeInTheDocument();
      await waitFor(() => {
        expect(queryByText('Running Story')).toBeNull();
      });
      if (expectedFreshStoryRendered) {
        expect(await findByText('Fresh Story')).toBeInTheDocument();
      } else {
        expect(queryByText('Fresh Story')).toBeNull();
      }
      if (expectedTriggeredStoryRendered) {
        expect(await findByText('Triggered Story')).toBeInTheDocument();
      } else {
        expect(queryByText('Triggered Story')).toBeNull();
      }
      if (hideArchived === 'false') {
        expect(await findByText('Archived Story')).toBeInTheDocument();
      } else {
        expect(queryByText('Archived Story')).toBeNull();
      }
      const storiesTab = await findByRole('link', { name: /^Stories/ });
      await waitFor(() => {
        expect(storiesTab).toHaveTextContent(`Stories${expectedBadge}`);
      });
    },
  );

  it('initializes the status checkboxes from console-story-selected-statuses in localStorage', async () => {
    localStorage.setItem('console-story-selected-statuses', '["Done"]');
    installStoriesFetch();

    const { findByRole, findByText, queryByText } = render(<ConsolePage />);
    expect(await findByText('Completed Story')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
    expect(await findByRole('checkbox', { name: 'Unread' })).not.toBeChecked();
    expect(queryByText('TDPM Console port')).toBeNull();
  });

  it('writes each checkbox change to console-story-selected-statuses in localStorage, starting from the default when nothing is stored', async () => {
    installStoriesFetch();

    const { findByRole } = render(<ConsolePage />);
    expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
    fireEvent.click(await findByRole('checkbox', { name: 'Done' }));
    expect(localStorage.getItem('console-story-selected-statuses')).toBe(
      '["Unread","Done"]',
    );
    fireEvent.click(await findByRole('checkbox', { name: 'Unread' }));
    expect(localStorage.getItem('console-story-selected-statuses')).toBe(
      '["Done"]',
    );
  });

  it('starts from the default checks when nothing is stored, so a user toggle writes the non-Done list minus the toggled name', async () => {
    installStoriesFetch();

    const { findByRole } = render(<ConsolePage />);
    fireEvent.click(await findByRole('checkbox', { name: 'Unread' }));
    expect(localStorage.getItem('console-story-selected-statuses')).toBe('[]');
    expect(await findByRole('checkbox', { name: 'Unread' })).not.toBeChecked();
  });

  it('checks every non-Done status and hides Done tasks on load when nothing is stored', async () => {
    installStoriesFetch();

    const { findByRole, findByText, container } = render(<ConsolePage />);
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).not.toContain('Nested done task');
  });

  it('after Clear, a reload shows nothing checked and shows Done tasks', async () => {
    installStoriesFetch();

    const first = render(<ConsolePage />);
    fireEvent.click(await first.findByRole('button', { name: 'Clear' }));
    expect(localStorage.getItem('console-story-selected-statuses')).toBe('[]');
    first.unmount();

    const { findByRole, findByText, container } = render(<ConsolePage />);
    expect(await findByRole('checkbox', { name: 'Unread' })).not.toBeChecked();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).toContain('Nested done task');
  });

  it('empties the saved selection and shows every story again when Clear is clicked', async () => {
    localStorage.setItem('console-story-selected-statuses', '["Done"]');
    installStoriesFetch();

    const { findByRole, findByText } = render(<ConsolePage />);
    fireEvent.click(await findByRole('button', { name: 'Clear' }));
    expect(localStorage.getItem('console-story-selected-statuses')).toBe('[]');
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
  });

  it('treats a corrupted saved value as never set, so the default checks apply', async () => {
    localStorage.setItem('console-story-selected-statuses', 'not json [');
    installStoriesFetch();

    const { findByRole, findByText } = render(<ConsolePage />);
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
  });

  it('loads a browser whose saved value is a legacy empty selection with the default checks and hidden Done tasks', async () => {
    localStorage.setItem('console-story-selected-statuses', '[]');
    installStoriesFetch();

    const { findByRole, findByText, container } = render(<ConsolePage />);
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).not.toContain('Nested done task');
  });

  it('treats a stored selection whose options no longer exist as never set, and does not write an explicit empty status into the URL', async () => {
    localStorage.setItem(
      'console-story-selected-statuses',
      '["Removed status"]',
    );
    installStoriesFetch();

    const { findByRole, findByText, container } = render(<ConsolePage />);
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).not.toContain('Nested done task');
    expect(window.location.search).not.toContain('status=');
  });

  it('loads a legacy empty status parameter in the URL as never set, with the default checks and hidden Done tasks, and removes it from the URL', async () => {
    localStorage.setItem('console-story-selected-statuses', '[]');
    installStoriesFetch();
    window.history.replaceState(
      {},
      '',
      '/projects/acme/stories?k=token&status=',
    );

    const { findByRole, findByText, container } = render(<ConsolePage />);
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
    expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).not.toContain('Nested done task');
    expect(window.location.search).not.toContain('status=');
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
  });

  it('keeps an empty status parameter in the URL explicit once the selection format is current', async () => {
    localStorage.setItem('console-story-selected-statuses-format', '2');
    installStoriesFetch();
    window.history.replaceState(
      {},
      '',
      '/projects/acme/stories?k=token&status=',
    );

    const { findByRole, findByText, container } = render(<ConsolePage />);
    expect(await findByText('TDPM Console port')).toBeInTheDocument();
    expect(await findByRole('checkbox', { name: 'Unread' })).not.toBeChecked();
    const completedRow = (await findByText('Completed Story')).closest('li');
    if (completedRow === null) {
      throw new Error('Completed Story row not found');
    }
    fireEvent.click(
      within(completedRow).getByRole('button', { name: 'Show tasks' }),
    );
    expect(container.textContent).toContain('Nested done task');
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
  });

  describe('status parameters in the URL', () => {
    const statusParams = (): string[] =>
      new URLSearchParams(window.location.search).getAll('status');

    afterEach(() => {
      jest.restoreAllMocks();
    });

    it('applies the status parameters in the URL over the saved selection', async () => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Unread',
      );

      const { findByRole, findByText, queryByText } = render(<ConsolePage />);
      expect(await findByText('TDPM Console port')).toBeInTheDocument();
      expect(queryByText('Completed Story')).toBeNull();
      expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
      expect(await findByRole('checkbox', { name: 'Done' })).not.toBeChecked();
    });

    it('reads every repeated status parameter as part of the selection', async () => {
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Done&status=Unread',
      );

      const { findByRole, findByText } = render(<ConsolePage />);
      expect(await findByText('TDPM Console port')).toBeInTheDocument();
      expect(await findByText('Completed Story')).toBeInTheDocument();
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
      expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
    });

    it('writes the saved selection into the status parameters when the URL has none', async () => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      installStoriesFetch();

      const { findByRole } = render(<ConsolePage />);
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
      await waitFor(() => {
        expect(statusParams()).toEqual(['Done']);
      });
      expect(new URLSearchParams(window.location.search).get('k')).toBe(
        'token',
      );
      expect(window.location.pathname).toBe('/projects/acme/stories');
    });

    it('mirrors each checkbox change into the status parameters with replaceState and keeps the other parameters and the hash', async () => {
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token#keep-me',
      );
      const pushStateSpy = jest.spyOn(window.history, 'pushState');
      const replaceStateSpy = jest.spyOn(window.history, 'replaceState');

      const { findByRole } = render(<ConsolePage />);
      fireEvent.click(await findByRole('checkbox', { name: 'Done' }));
      await waitFor(() => {
        expect(statusParams()).toEqual(['Unread', 'Done']);
      });
      fireEvent.click(await findByRole('checkbox', { name: 'Unread' }));
      await waitFor(() => {
        expect(statusParams()).toEqual(['Done']);
      });

      expect(new URLSearchParams(window.location.search).get('k')).toBe(
        'token',
      );
      expect(window.location.pathname).toBe('/projects/acme/stories');
      expect(window.location.hash).toBe('#keep-me');
      expect(pushStateSpy).not.toHaveBeenCalled();
      expect(replaceStateSpy).toHaveBeenCalled();
    });

    it('writes an explicit empty status parameter when Clear is clicked and keeps the other parameters', async () => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Done',
      );

      const { findByRole, findByText } = render(<ConsolePage />);
      fireEvent.click(await findByRole('button', { name: 'Clear' }));
      await waitFor(() => {
        expect(statusParams()).toEqual(['']);
      });
      expect(new URLSearchParams(window.location.search).get('k')).toBe(
        'token',
      );
      expect(await findByText('TDPM Console port')).toBeInTheDocument();
    });

    it('restores a cleared selection from its URL on a browser with no saved selection, showing Done tasks', async () => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Done',
      );

      const first = render(<ConsolePage />);
      fireEvent.click(await first.findByRole('button', { name: 'Clear' }));
      await waitFor(() => {
        expect(statusParams()).toEqual(['']);
      });
      const clearedSearch = window.location.search;
      expect(clearedSearch).not.toBe('?k=token');
      first.unmount();

      localStorage.clear();
      window.history.replaceState(
        {},
        '',
        `/projects/acme/stories${clearedSearch}`,
      );
      const second = render(<ConsolePage />);
      expect(await second.findByText('Completed Story')).toBeInTheDocument();
      expect(
        await second.findByRole('checkbox', { name: 'Done' }),
      ).not.toBeChecked();
      expect(window.location.search).toBe(clearedSearch);
    });

    it('ignores a status parameter that is not an existing status and does not write it back', async () => {
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Removed&status=Done',
      );

      const { findByRole, findByText, queryByText } = render(<ConsolePage />);
      expect(await findByText('Completed Story')).toBeInTheDocument();
      expect(queryByText('TDPM Console port')).toBeNull();
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
      await waitFor(() => {
        expect(statusParams()).toEqual(['Done']);
      });
    });

    it('re-reads the status parameters from the URL when popstate fires while the Stories tab is shown', async () => {
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Done',
      );

      const { findByRole, getByRole } = render(<ConsolePage />);
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
      act(() => {
        window.history.replaceState(
          {},
          '',
          '/projects/acme/stories?k=token&status=Unread',
        );
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => {
        expect(getByRole('checkbox', { name: 'Unread' })).toBeChecked();
        expect(getByRole('checkbox', { name: 'Done' })).not.toBeChecked();
      });
    });

    it('falls back to the saved selection when popstate lands on a Stories entry without status parameters, as the first render does', async () => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Unread',
      );

      const { findByRole, getByRole } = render(<ConsolePage />);
      expect(await findByRole('checkbox', { name: 'Unread' })).toBeChecked();
      act(() => {
        window.history.replaceState({}, '', '/projects/acme/stories?k=token');
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
      await waitFor(() => {
        expect(getByRole('checkbox', { name: 'Done' })).toBeChecked();
        expect(getByRole('checkbox', { name: 'Unread' })).not.toBeChecked();
        expect(statusParams()).toEqual(['Done']);
      });
    });

    it('writes the status parameters again when Stories is selected from another tab', async () => {
      localStorage.setItem('console-story-selected-statuses', '["Done"]');
      installStoriesFetch();

      const { container, findByRole, findByText } = render(<ConsolePage />);
      expect(await findByText('Completed Story')).toBeInTheDocument();
      await waitFor(() => {
        expect(statusParams()).toEqual(['Done']);
      });

      const tabs = () => [
        ...container.querySelectorAll<HTMLAnchorElement>('a.console-tab'),
      ];
      const otherTab = tabs().find(
        (el) => !el.textContent?.includes('Stories'),
      );
      expect(otherTab).toBeTruthy();
      fireEvent.click(otherTab as HTMLAnchorElement);
      expect(statusParams()).toEqual([]);

      const storiesTab = tabs().find((el) =>
        el.textContent?.includes('Stories'),
      );
      expect(storiesTab).toBeTruthy();
      fireEvent.click(storiesTab as HTMLAnchorElement);
      await waitFor(() => {
        expect(statusParams()).toEqual(['Done']);
      });
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();
    });

    it('keeps the status parameters and the checkboxes consistent with the URL across Back and Forward through another tab', async () => {
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Done',
      );

      const { container, findByRole, getByRole } = render(<ConsolePage />);
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();

      const tabs = () => [
        ...container.querySelectorAll<HTMLAnchorElement>('a.console-tab'),
      ];
      const otherTab = tabs().find(
        (el) => !el.textContent?.includes('Stories'),
      );
      expect(otherTab).toBeTruthy();
      const otherTabPath = new URL((otherTab as HTMLAnchorElement).href)
        .pathname;
      fireEvent.click(otherTab as HTMLAnchorElement);
      expect(window.location.pathname).toBe(otherTabPath);

      const storiesTab = tabs().find((el) =>
        el.textContent?.includes('Stories'),
      );
      expect(storiesTab).toBeTruthy();
      fireEvent.click(storiesTab as HTMLAnchorElement);
      await waitFor(() => {
        expect(statusParams()).toEqual(['Done']);
      });
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();

      window.history.back();
      await waitFor(() => {
        expect(window.location.pathname).toBe(otherTabPath);
      });

      window.history.forward();
      await waitFor(() => {
        expect(window.location.pathname).toBe('/projects/acme/stories');
        expect(statusParams()).toEqual(['Done']);
      });
      await waitFor(() => {
        expect(getByRole('checkbox', { name: 'Done' })).toBeChecked();
      });
    });

    it('applies the status parameters of a Stories entry reached by Forward when another tab was shown', async () => {
      installStoriesFetch();
      window.history.replaceState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Done',
      );

      const { container, findByRole, getByRole } = render(<ConsolePage />);
      expect(await findByRole('checkbox', { name: 'Done' })).toBeChecked();

      const tabs = () => [
        ...container.querySelectorAll<HTMLAnchorElement>('a.console-tab'),
      ];
      const otherTab = tabs().find(
        (el) => !el.textContent?.includes('Stories'),
      );
      expect(otherTab).toBeTruthy();
      const otherTabPath = new URL((otherTab as HTMLAnchorElement).href)
        .pathname;
      fireEvent.click(otherTab as HTMLAnchorElement);
      expect(window.location.pathname).toBe(otherTabPath);

      window.history.pushState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Unread',
      );
      window.history.back();
      await waitFor(() => {
        expect(window.location.pathname).toBe(otherTabPath);
      });

      window.history.forward();
      await waitFor(() => {
        expect(window.location.pathname).toBe('/projects/acme/stories');
        expect(statusParams()).toEqual(['Unread']);
      });
      await waitFor(() => {
        expect(getByRole('checkbox', { name: 'Unread' })).toBeChecked();
        expect(getByRole('checkbox', { name: 'Done' })).not.toBeChecked();
      });
    });
  });
});

describe('ConsolePage story task row story pulldown', () => {
  const alphaStoryName = 'Story Alpha';
  const betaStoryName = 'Story Beta';
  const alphaStoryOptionId = 'opt-story-alpha';
  const betaStoryOptionId = 'opt-story-beta';
  const openAlphaTaskTitle = 'Alpha open task';
  const doneAlphaTaskTitle = 'Alpha done task';
  const openBetaTaskTitle = 'Beta open task';

  type TriageResponder = (url: string, init: RequestInit) => Promise<unknown>;

  const respondWithSucceeded: TriageResponder = async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
  });

  const respondWithStatus =
    (status: number, text: string): TriageResponder =>
    async () => ({
      ok: false,
      status,
      text: async () => text,
    });

  const storyTaskItem = (
    number: number,
    title: string,
    projectItemId: string,
    story: string,
    status: string,
  ) => ({
    number,
    title,
    url: `https://github.com/demo/repo/issues/${number}`,
    repo: 'demo/repo',
    nameWithOwner: 'demo/repo',
    projectItemId,
    itemId: projectItemId,
    isPr: false,
    relatedOpenPullRequestUrls: [],
    story,
    status,
    agent: null,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: '2026-06-18T00:00:00.000Z',
  });

  const storiesPayload = () => ({
    generatedAt: '2026-06-19T00:00:00.000Z',
    statusOptions: [
      { id: 'status-todo', name: 'Todo by human', color: 'BLUE' },
      { id: 'status-done', name: 'Done', color: 'GREEN' },
    ],
    agentOptions: [],
    storyOptions: [
      { id: alphaStoryOptionId, name: alphaStoryName, color: 'BLUE' },
      { id: betaStoryOptionId, name: betaStoryName, color: 'BLUE' },
    ],
    storyColors: {},
    items: [],
    defaultNameWithOwner: 'demo/repo',
    storyOrder: [],
    stories: [
      {
        storyName: alphaStoryName,
        storyOptionId: alphaStoryOptionId,
        color: 'BLUE',
        description: '',
        openItemCount: 1,
        storyViewUrl: null,
        items: [
          storyTaskItem(
            101,
            openAlphaTaskTitle,
            'PVTI_ALPHA_OPEN',
            alphaStoryName,
            'Todo by human',
          ),
          storyTaskItem(
            102,
            doneAlphaTaskTitle,
            'PVTI_ALPHA_DONE',
            alphaStoryName,
            'Done',
          ),
        ],
      },
      {
        storyName: betaStoryName,
        storyOptionId: betaStoryOptionId,
        color: 'BLUE',
        description: '',
        openItemCount: 1,
        storyViewUrl: null,
        items: [
          storyTaskItem(
            103,
            openBetaTaskTitle,
            'PVTI_BETA_OPEN',
            betaStoryName,
            'Todo by human',
          ),
        ],
      },
    ],
  });

  const installStoriesFetch = (respondToTriage: TriageResponder): jest.Mock => {
    const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories' ? storiesPayload() : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.endsWith('/api/triage')) {
        return respondToTriage(url, init);
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const allPostCount = (fetchMock: jest.Mock): number => {
    const executions = new Set<string>();
    fetchMock.mock.calls.forEach(([, init], index) => {
      const request = init as RequestInit | undefined;
      if (request?.method !== 'POST') return;
      const actionId =
        typeof request.body === 'string'
          ? (JSON.parse(request.body) as { actionId?: unknown }).actionId
          : undefined;
      executions.add(
        typeof actionId === 'string' ? actionId : `request-${index}`,
      );
    });
    return executions.size;
  };

  const postedTriageBodies = (fetchMock: jest.Mock): unknown[] =>
    fetchMock.mock.calls
      .filter(
        ([url, init]) =>
          String(url).endsWith('/api/triage') &&
          (init as RequestInit | undefined)?.method === 'POST',
      )
      .map(([, init]) => JSON.parse(String((init as RequestInit).body)));

  const distinctPostedTriageBodies = (fetchMock: jest.Mock): unknown[] => {
    const actionIds = new Set<string>();
    return postedTriageBodies(fetchMock).filter((body) => {
      const { actionId } = body as { actionId?: unknown };
      if (typeof actionId !== 'string') return true;
      if (actionIds.has(actionId)) return false;
      actionIds.add(actionId);
      return true;
    });
  };

  const storyRowNamed = (
    container: HTMLElement,
    storyName: string,
  ): HTMLElement => {
    const row = Array.from(
      container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
    ).find(
      (element) =>
        element.querySelector('.console-storytag')?.textContent === storyName,
    );
    if (row === undefined) {
      throw new Error(`story row not found: ${storyName}`);
    }
    return row;
  };

  const taskRowsOf = (
    container: HTMLElement,
    storyName: string,
  ): HTMLElement[] =>
    Array.from(
      storyRowNamed(container, storyName).querySelectorAll<HTMLElement>(
        'li.console-story-task-row',
      ),
    );

  const taskTitlesOf = (
    container: HTMLElement,
    storyName: string,
  ): (string | null | undefined)[] =>
    taskRowsOf(container, storyName).map(
      (row) => row.querySelector('.console-story-task-title')?.textContent,
    );

  const taskRowTitled = (
    container: HTMLElement,
    storyName: string,
    title: string,
  ): HTMLElement => {
    const row = taskRowsOf(container, storyName).find(
      (element) =>
        element.querySelector('.console-story-task-title')?.textContent ===
        title,
    );
    if (row === undefined) {
      throw new Error(`task row not found: ${title} in ${storyName}`);
    }
    return row;
  };

  const storyCountOf = (
    container: HTMLElement,
    storyName: string,
  ): string | null | undefined =>
    storyRowNamed(container, storyName).querySelector('.console-story-count')
      ?.textContent;

  const storySelectIn = (taskRow: HTMLElement): HTMLElement =>
    within(taskRow).getByRole('combobox', { name: 'Set story' });

  const expandStoryGroup = async (
    container: HTMLElement,
    storyName: string,
  ): Promise<void> => {
    const showTasksButton = await waitFor(() =>
      within(storyRowNamed(container, storyName)).getByRole('button', {
        name: 'Show tasks',
      }),
    );
    fireEvent.click(showTasksButton);
    await waitFor(() => {
      expect(taskRowsOf(container, storyName).length).toBeGreaterThan(0);
    });
  };

  const renderStoriesWithStoryExpanded = async (
    storyName: string,
  ): Promise<ReturnType<typeof render>> => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const view = render(<ConsolePage />);
    await expandStoryGroup(view.container, storyName);
    return view;
  };

  const settleStoryChange = async (
    container: HTMLElement,
    fetchMock: jest.Mock,
    expectedPostCount: number,
  ): Promise<void> => {
    await waitFor(() => {
      const dismissButton = container.querySelector<HTMLElement>(
        '.console-undo-toast-dismiss',
      );
      if (dismissButton !== null) {
        fireEvent.click(dismissButton);
      }
      expect(allPostCount(fetchMock)).toBe(expectedPostCount);
    });
  };

  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem('console-story-selected-statuses', '[]');
    localStorage.setItem('console-story-selected-statuses-format', '2');
  });

  const moveCases = [
    {
      name: 'an open task from Story Alpha to Story Beta',
      taskTitle: openAlphaTaskTitle,
      sourceStoryName: alphaStoryName,
      targetStoryName: betaStoryName,
      targetStoryOptionId: betaStoryOptionId,
      issueUrl: 'https://github.com/demo/repo/issues/101',
      projectItemId: 'PVTI_ALPHA_OPEN',
      expectedSourceCount: '0',
      expectedTargetCount: '2',
    },
    {
      name: 'an open task from Story Beta to Story Alpha',
      taskTitle: openBetaTaskTitle,
      sourceStoryName: betaStoryName,
      targetStoryName: alphaStoryName,
      targetStoryOptionId: alphaStoryOptionId,
      issueUrl: 'https://github.com/demo/repo/issues/103',
      projectItemId: 'PVTI_BETA_OPEN',
      expectedSourceCount: '0',
      expectedTargetCount: '2',
    },
    {
      name: 'a Done task from Story Alpha to Story Beta',
      taskTitle: doneAlphaTaskTitle,
      sourceStoryName: alphaStoryName,
      targetStoryName: betaStoryName,
      targetStoryOptionId: betaStoryOptionId,
      issueUrl: 'https://github.com/demo/repo/issues/102',
      projectItemId: 'PVTI_ALPHA_DONE',
      expectedSourceCount: '1',
      expectedTargetCount: '1',
    },
  ];

  it('keeps every story row control enabled while GitHub has not answered the story move', async () => {
    const [firstMove] = moveCases;
    const fetchMock = installStoriesFetch(() => new Promise(() => {}));
    const view = await renderStoriesWithStoryExpanded(
      firstMove.sourceStoryName,
    );

    fireEvent.change(
      storySelectIn(
        taskRowTitled(
          view.container,
          firstMove.sourceStoryName,
          firstMove.taskTitle,
        ),
      ),
      { target: { value: firstMove.targetStoryOptionId } },
    );
    await settleStoryChange(view.container, fetchMock, 1);

    for (const select of view.getAllByRole('combobox', { name: 'Set story' })) {
      expect(select).toBeEnabled();
    }
  });

  it.each(moveCases)(
    'moves $name and updates both open-task counts without waiting for a poll cycle when the triage request succeeds',
    async ({
      taskTitle,
      sourceStoryName,
      targetStoryName,
      targetStoryOptionId,
      issueUrl,
      projectItemId,
      expectedSourceCount,
      expectedTargetCount,
    }) => {
      const fetchMock = installStoriesFetch(respondWithSucceeded);
      const view = await renderStoriesWithStoryExpanded(sourceStoryName);

      fireEvent.change(
        storySelectIn(
          taskRowTitled(view.container, sourceStoryName, taskTitle),
        ),
        { target: { value: targetStoryOptionId } },
      );
      await settleStoryChange(view.container, fetchMock, 1);

      expect(distinctPostedTriageBodies(fetchMock)).toEqual([
        expect.objectContaining({
          action: 'set_story',
          issueUrl,
          projectItemId,
          storyOptionId: targetStoryOptionId,
          acceptsInProgress: true,
        }),
      ]);
      await waitFor(() => {
        expect(taskTitlesOf(view.container, sourceStoryName)).not.toContain(
          taskTitle,
        );
        expect(storyCountOf(view.container, sourceStoryName)).toBe(
          expectedSourceCount,
        );
        expect(storyCountOf(view.container, targetStoryName)).toBe(
          expectedTargetCount,
        );
      });

      await expandStoryGroup(view.container, targetStoryName);
      expect(taskTitlesOf(view.container, targetStoryName)).toContain(
        taskTitle,
      );
      expect(allPostCount(fetchMock)).toBe(1);
    },
  );

  const httpFailureCases = [
    {
      name: 'an HTTP 500 response',
      respondToTriage: respondWithStatus(500, 'Internal Server Error'),
    },
    {
      name: 'an HTTP 403 response',
      respondToTriage: respondWithStatus(403, 'Forbidden'),
    },
  ];

  it.each(httpFailureCases)(
    'shows the failure in the action toast, returns the pulldown to Story Alpha, and keeps the task and both counts unchanged when the triage request fails with $name',
    async ({ respondToTriage }) => {
      const fetchMock = installStoriesFetch(respondToTriage);
      const view = await renderStoriesWithStoryExpanded(alphaStoryName);

      fireEvent.change(
        storySelectIn(
          taskRowTitled(view.container, alphaStoryName, openAlphaTaskTitle),
        ),
        { target: { value: betaStoryOptionId } },
      );
      await settleStoryChange(view.container, fetchMock, 1);

      await waitFor(() => {
        expect(view.getByText(/Operation failed:/)).toBeInTheDocument();
      });
      await waitFor(() => {
        expect(taskTitlesOf(view.container, alphaStoryName)).toContain(
          openAlphaTaskTitle,
        );
        expect(
          storySelectIn(
            taskRowTitled(view.container, alphaStoryName, openAlphaTaskTitle),
          ),
        ).toHaveValue(alphaStoryOptionId);
        expect(storyCountOf(view.container, alphaStoryName)).toBe('1');
        expect(storyCountOf(view.container, betaStoryName)).toBe('1');
      });

      await expandStoryGroup(view.container, betaStoryName);
      expect(taskTitlesOf(view.container, betaStoryName)).not.toContain(
        openAlphaTaskTitle,
      );
      expect(distinctPostedTriageBodies(fetchMock)).toEqual([
        expect.objectContaining({
          action: 'set_story',
          issueUrl: 'https://github.com/demo/repo/issues/101',
          projectItemId: 'PVTI_ALPHA_OPEN',
          storyOptionId: betaStoryOptionId,
          acceptsInProgress: true,
        }),
      ]);
    },
  );

  it('holds and replays a story move when the triage request fails because the network is unavailable', async () => {
    let online = false;
    const fetchMock = installStoriesFetch(async (_url, init) => {
      if (!online && init.method === 'POST') {
        throw new TypeError('Failed to fetch');
      }
      return respondWithSucceeded(_url, init);
    });
    const view = await renderStoriesWithStoryExpanded(alphaStoryName);
    jest.useFakeTimers();

    fireEvent.change(
      storySelectIn(
        taskRowTitled(view.container, alphaStoryName, openAlphaTaskTitle),
      ),
      { target: { value: betaStoryOptionId } },
    );

    await act(async () => {
      await whenPersistedWritesSettled();
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      await Promise.resolve();
      await Promise.resolve();
    });
    await waitFor(() => expect(postedTriageBodies(fetchMock)).toHaveLength(1));
    await waitFor(() => {
      expect(taskTitlesOf(view.container, alphaStoryName)).not.toContain(
        openAlphaTaskTitle,
      );
      expect(storyCountOf(view.container, alphaStoryName)).toBe('0');
      expect(storyCountOf(view.container, betaStoryName)).toBe('2');
    });
    await expandStoryGroup(view.container, betaStoryName);
    expect(taskTitlesOf(view.container, betaStoryName)).toContain(
      openAlphaTaskTitle,
    );

    const held = (await readDurableSubmits())[0];
    const liveRequestBody = postedTriageBodies(fetchMock)[0] as Record<
      string,
      unknown
    >;
    const liveActionId = liveRequestBody.actionId;
    expect(typeof liveActionId).toBe('string');
    expect(held).toEqual(
      expect.objectContaining({
        apiPath: '/api/triage',
        requestBody: expect.objectContaining({
          action: 'set_story',
          issueUrl: 'https://github.com/demo/repo/issues/101',
          projectItemId: 'PVTI_ALPHA_OPEN',
          storyOptionId: betaStoryOptionId,
          acceptsInProgress: true,
          actionId: liveActionId,
        }),
      }),
    );

    online = true;
    await flushPersistedConsoleActions();
    expect(await readDurableSubmits()).toHaveLength(0);
    expect(postedTriageBodies(fetchMock)).toHaveLength(2);
    expect(postedTriageBodies(fetchMock)[1]).toEqual(held.requestBody);
  });

  const sameStoryCases = [
    {
      name: 'an open task that already belongs to Story Alpha',
      taskTitle: openAlphaTaskTitle,
      storyName: alphaStoryName,
      storyOptionId: alphaStoryOptionId,
    },
    {
      name: 'an open task that already belongs to Story Beta',
      taskTitle: openBetaTaskTitle,
      storyName: betaStoryName,
      storyOptionId: betaStoryOptionId,
    },
  ];

  it.each(sameStoryCases)(
    'sends no triage request when the pulldown of $name is set to that same story',
    async ({ taskTitle, storyName, storyOptionId }) => {
      const fetchMock = installStoriesFetch(respondWithSucceeded);
      const view = await renderStoriesWithStoryExpanded(storyName);

      fireEvent.change(
        storySelectIn(taskRowTitled(view.container, storyName, taskTitle)),
        { target: { value: storyOptionId } },
      );
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });

      expect(allPostCount(fetchMock)).toBe(0);
      expect(view.container.querySelector('.console-undo-toast')).toBeNull();
      expect(
        storySelectIn(taskRowTitled(view.container, storyName, taskTitle)),
      ).toHaveValue(storyOptionId);
      expect(taskTitlesOf(view.container, storyName)).toContain(taskTitle);
    },
  );

  const installFetchWithPayload = (
    payload: unknown,
    respondToTriage: TriageResponder,
  ): jest.Mock => {
    const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () => (tab === 'stories' ? payload : listPayload(tab)),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.endsWith('/api/triage')) {
        return respondToTriage(url, init);
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const archivedStoryName = 'Story Archived';
  const archivedStoryOptionId = 'opt-story-archived';

  const storiesPayloadWithArchivedStory = () => {
    const base = storiesPayload();
    return {
      ...base,
      storyOptions: [
        ...base.storyOptions,
        { id: archivedStoryOptionId, name: archivedStoryName, color: 'GRAY' },
      ],
      stories: [
        ...base.stories,
        {
          storyName: archivedStoryName,
          storyOptionId: archivedStoryOptionId,
          color: 'GRAY',
          description: '',
          openItemCount: 0,
          storyViewUrl: null,
          items: [],
        },
      ],
    };
  };

  const concurrentFirstTitle = 'Alpha first open task';
  const concurrentSecondTitle = 'Alpha second open task';

  const concurrentMovePayload = () => ({
    ...storiesPayload(),
    stories: [
      {
        storyName: alphaStoryName,
        storyOptionId: alphaStoryOptionId,
        color: 'BLUE',
        description: '',
        openItemCount: 2,
        storyViewUrl: null,
        items: [
          storyTaskItem(
            111,
            concurrentFirstTitle,
            'PVTI_ALPHA_FIRST',
            alphaStoryName,
            'Todo by human',
          ),
          storyTaskItem(
            112,
            concurrentSecondTitle,
            'PVTI_ALPHA_SECOND',
            alphaStoryName,
            'Todo by human',
          ),
        ],
      },
      {
        storyName: betaStoryName,
        storyOptionId: betaStoryOptionId,
        color: 'BLUE',
        description: '',
        openItemCount: 1,
        storyViewUrl: null,
        items: [
          storyTaskItem(
            103,
            openBetaTaskTitle,
            'PVTI_BETA_OPEN',
            betaStoryName,
            'Todo by human',
          ),
        ],
      },
    ],
  });

  const concurrentCompletionOrders = [
    { name: 'the first request resolves first', resolutionOrder: [0, 1] },
    { name: 'the second request resolves first', resolutionOrder: [1, 0] },
  ];

  it.each(concurrentCompletionOrders)(
    'moves both in-flight tasks of one story group to the target group and updates both counts when $name',
    async ({ resolutionOrder }) => {
      const resolvers: Array<() => void> = [];
      const responseByActionId = new Map<string, Promise<unknown>>();
      const respondWhenResolved: TriageResponder = (_url, init) => {
        const actionId = (
          JSON.parse(String(init.body)) as { actionId?: unknown }
        ).actionId;
        const sameExecution =
          typeof actionId === 'string'
            ? responseByActionId.get(actionId)
            : undefined;
        if (sameExecution !== undefined) return sameExecution;
        const response = new Promise((resolve) => {
          resolvers.push(() =>
            resolve({ ok: true, status: 200, json: async () => ({}) }),
          );
        });
        if (typeof actionId === 'string')
          responseByActionId.set(actionId, response);
        return response;
      };
      const fetchMock = installFetchWithPayload(
        concurrentMovePayload(),
        respondWhenResolved,
      );
      const view = await renderStoriesWithStoryExpanded(alphaStoryName);

      fireEvent.change(
        storySelectIn(
          taskRowTitled(view.container, alphaStoryName, concurrentFirstTitle),
        ),
        { target: { value: betaStoryOptionId } },
      );
      fireEvent.change(
        storySelectIn(
          taskRowTitled(view.container, alphaStoryName, concurrentSecondTitle),
        ),
        { target: { value: betaStoryOptionId } },
      );

      commitQueuedActionNow(view.container);
      await waitFor(() => {
        expect(resolvers).toHaveLength(2);
      });

      for (const index of resolutionOrder) {
        await act(async () => {
          resolvers[index]?.();
        });
      }

      await waitFor(() => {
        expect(taskTitlesOf(view.container, alphaStoryName)).toEqual([]);
        expect(storyCountOf(view.container, alphaStoryName)).toBe('0');
        expect(storyCountOf(view.container, betaStoryName)).toBe('3');
      });

      await expandStoryGroup(view.container, betaStoryName);
      expect(taskTitlesOf(view.container, betaStoryName).sort()).toEqual(
        [concurrentFirstTitle, concurrentSecondTitle, openBetaTaskTitle].sort(),
      );
      for (const title of [concurrentFirstTitle, concurrentSecondTitle]) {
        expect(
          storySelectIn(taskRowTitled(view.container, betaStoryName, title)),
        ).toBeEnabled();
      }
      expect(postedTriageBodies(fetchMock)).toEqual([
        expect.objectContaining({
          action: 'set_story',
          issueUrl: 'https://github.com/demo/repo/issues/111',
          projectItemId: 'PVTI_ALPHA_FIRST',
          storyOptionId: betaStoryOptionId,
        }),
        expect.objectContaining({
          action: 'set_story',
          issueUrl: 'https://github.com/demo/repo/issues/112',
          projectItemId: 'PVTI_ALPHA_SECOND',
          storyOptionId: betaStoryOptionId,
        }),
      ]);
      expect(allPostCount(fetchMock)).toBe(2);
    },
  );

  it.each([
    {
      name: 'omits the archived story when the Hide archived switch is on',
      hideArchivedStoredValue: 'true',
      expectedOptionNames: ['— story —', alphaStoryName, betaStoryName],
    },
    {
      name: 'lists the archived story when the Hide archived switch is off',
      hideArchivedStoredValue: 'false',
      expectedOptionNames: [
        '— story —',
        alphaStoryName,
        betaStoryName,
        archivedStoryName,
      ],
    },
  ])('$name', async ({ hideArchivedStoredValue, expectedOptionNames }) => {
    localStorage.setItem(
      'console-story-hide-archived',
      hideArchivedStoredValue,
    );
    installFetchWithPayload(
      storiesPayloadWithArchivedStory(),
      respondWithSucceeded,
    );
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const view = render(<ConsolePage />);

    const archivedSwitch = await view.findByRole('switch', {
      name: 'Hide archived',
    });
    expect(archivedSwitch).toHaveAttribute(
      'aria-checked',
      hideArchivedStoredValue,
    );

    await expandStoryGroup(view.container, alphaStoryName);
    const select = storySelectIn(
      taskRowTitled(view.container, alphaStoryName, openAlphaTaskTitle),
    );
    expect(
      within(select)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(expectedOptionNames);
    expect(select).toHaveValue(alphaStoryOptionId);
  });

  const stateTaskTitle = 'Alpha issue state task';

  const issueStateMovePayload = (
    item: object,
    sourceOpenItemCount: number,
  ) => ({
    ...storiesPayload(),
    stories: [
      {
        storyName: alphaStoryName,
        storyOptionId: alphaStoryOptionId,
        color: 'BLUE',
        description: '',
        openItemCount: sourceOpenItemCount,
        storyViewUrl: null,
        items: [item],
      },
      {
        storyName: betaStoryName,
        storyOptionId: betaStoryOptionId,
        color: 'BLUE',
        description: '',
        openItemCount: 1,
        storyViewUrl: null,
        items: [
          storyTaskItem(
            103,
            openBetaTaskTitle,
            'PVTI_BETA_OPEN',
            betaStoryName,
            'Todo by human',
          ),
        ],
      },
    ],
  });

  const issueStateMoveCases = [
    {
      name: 'moves one open badge from the source to the target when the issue is not closed and its status is Todo by human',
      status: 'Todo by human',
      isClosed: false,
      sourceOpenItemCount: 1,
      expectedSourceCount: '0',
      expectedTargetCount: '2',
    },
    {
      name: 'moves one open badge from the source to the target when the issue is not closed even though its status is Done',
      status: 'Done',
      isClosed: false,
      sourceOpenItemCount: 1,
      expectedSourceCount: '0',
      expectedTargetCount: '2',
    },
    {
      name: 'leaves both badges unchanged when the issue is closed and its status is Todo by human',
      status: 'Todo by human',
      isClosed: true,
      sourceOpenItemCount: 0,
      expectedSourceCount: '0',
      expectedTargetCount: '1',
    },
    {
      name: 'leaves both badges unchanged when the issue is closed and its status is Done',
      status: 'Done',
      isClosed: true,
      sourceOpenItemCount: 0,
      expectedSourceCount: '0',
      expectedTargetCount: '1',
    },
  ];

  it.each(issueStateMoveCases)(
    '$name',
    async ({
      status,
      isClosed,
      sourceOpenItemCount,
      expectedSourceCount,
      expectedTargetCount,
    }) => {
      const item = {
        ...storyTaskItem(
          101,
          stateTaskTitle,
          'PVTI_ALPHA_STATE',
          alphaStoryName,
          status,
        ),
        isClosed,
      };
      const fetchMock = installFetchWithPayload(
        issueStateMovePayload(item, sourceOpenItemCount),
        respondWithSucceeded,
      );
      const view = await renderStoriesWithStoryExpanded(alphaStoryName);
      expect(storyCountOf(view.container, alphaStoryName)).toBe(
        String(sourceOpenItemCount),
      );
      expect(storyCountOf(view.container, betaStoryName)).toBe('1');

      fireEvent.change(
        storySelectIn(
          taskRowTitled(view.container, alphaStoryName, stateTaskTitle),
        ),
        { target: { value: betaStoryOptionId } },
      );
      await settleStoryChange(view.container, fetchMock, 1);

      await waitFor(() => {
        expect(storyCountOf(view.container, alphaStoryName)).toBe(
          expectedSourceCount,
        );
        expect(storyCountOf(view.container, betaStoryName)).toBe(
          expectedTargetCount,
        );
      });
    },
  );
});

describe('ConsolePage story move kept across a stories list reload', () => {
  const alphaStoryName = 'Story Alpha';
  const betaStoryName = 'Story Beta';
  const gammaStoryName = 'Story Gamma';
  const movedTaskTitle = 'Reload task moved to beta';
  const movedTaskNumber = 201;
  const movedTaskProjectItemId = 'PVTI_RELOAD_MOVED';
  const movedTaskUrl = `https://github.com/demo/repo/issues/${movedTaskNumber}`;
  const moveSavedAt = '2026-06-19T00:02:00.000Z';
  const initialGeneratedAt = '2026-06-19T00:00:00.000Z';
  const fiveMinutesMs = 5 * 60_000;

  const storyOptions = [
    { id: 'opt-reload-alpha', name: alphaStoryName, color: 'BLUE' },
    { id: 'opt-reload-beta', name: betaStoryName, color: 'BLUE' },
    { id: 'opt-reload-gamma', name: gammaStoryName, color: 'BLUE' },
  ];
  const storyOptionIdOf = (storyName: string): string =>
    storyOptions.find((option) => option.name === storyName)?.id ?? '';

  const storiesPayloadListing = (
    generatedAt: string,
    listedStoryName: string,
  ) => ({
    generatedAt,
    statusOptions: [
      { id: 'status-todo', name: 'Todo by human', color: 'BLUE' },
    ],
    agentOptions: [],
    storyOptions,
    storyColors: {},
    items: [],
    defaultNameWithOwner: 'demo/repo',
    storyOrder: [],
    stories: storyOptions.map((option) => ({
      storyName: option.name,
      storyOptionId: option.id,
      color: 'BLUE',
      description: '',
      openItemCount: option.name === listedStoryName ? 1 : 0,
      storyViewUrl: null,
      items:
        option.name === listedStoryName
          ? [
              {
                number: movedTaskNumber,
                title: movedTaskTitle,
                url: movedTaskUrl,
                repo: 'demo/repo',
                nameWithOwner: 'demo/repo',
                projectItemId: movedTaskProjectItemId,
                itemId: movedTaskProjectItemId,
                isPr: false,
                relatedOpenPullRequestUrls: [],
                story: option.name,
                status: 'Todo by human',
                agent: null,
                nextActionDate: null,
                nextActionHour: null,
                dependedIssueUrls: [],
                labels: [],
                createdAt: '2026-06-18T00:00:00.000Z',
              },
            ]
          : [],
    })),
  });

  let storiesResponse = storiesPayloadListing(
    initialGeneratedAt,
    alphaStoryName,
  );

  const installReloadFetch = (): jest.Mock => {
    const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () =>
            tab === 'stories' ? storiesResponse : listPayload(tab),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.endsWith('/api/triage') && init.method === 'POST') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            storySetAtMs: Date.parse(moveSavedAt),
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const triagePostCount = (fetchMock: jest.Mock): number => {
    const actionIds = new Set<string>();
    let withoutActionId = 0;
    fetchMock.mock.calls.forEach(([url, init]) => {
      const request = init as RequestInit | undefined;
      if (!String(url).endsWith('/api/triage') || request?.method !== 'POST')
        return;
      const body = JSON.parse(String(request.body)) as { actionId?: unknown };
      if (typeof body.actionId === 'string') actionIds.add(body.actionId);
      else withoutActionId += 1;
    });
    return actionIds.size + withoutActionId;
  };

  it('counts triage executions by action ID', () => {
    const fetchMock = jest.fn();
    const post = (actionId: string) =>
      fetchMock('/api/triage', {
        method: 'POST',
        body: JSON.stringify({ actionId }),
      });
    post('first');
    post('first');
    post('second');
    expect(triagePostCount(fetchMock)).toBe(2);
  });

  const storyRowNamed = (
    container: HTMLElement,
    storyName: string,
  ): HTMLElement => {
    const row = Array.from(
      container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
    ).find(
      (element) =>
        element.querySelector('.console-storytag')?.textContent === storyName,
    );
    if (row === undefined) {
      throw new Error(`story row not found: ${storyName}`);
    }
    return row;
  };

  const expandStoryGroup = async (
    container: HTMLElement,
    storyName: string,
  ): Promise<void> => {
    const chevron = await waitFor(() =>
      within(storyRowNamed(container, storyName)).getByRole('button', {
        name: /^(Show|Hide) tasks$/,
      }),
    );
    if (chevron.getAttribute('aria-label') === 'Show tasks') {
      fireEvent.click(chevron);
    }
    await waitFor(() => {
      expect(
        within(storyRowNamed(container, storyName)).getByRole('button', {
          name: 'Hide tasks',
        }),
      ).toBeInTheDocument();
    });
  };

  const expectMovedTaskOnlyUnder = async (
    container: HTMLElement,
    expectedStoryName: string,
  ): Promise<void> => {
    for (const option of storyOptions) {
      await expandStoryGroup(container, option.name);
      await waitFor(() => {
        const titles = Array.from(
          storyRowNamed(container, option.name).querySelectorAll<HTMLElement>(
            '.console-story-task-title',
          ),
        ).map((element) => element.textContent);
        expect(titles).toEqual(
          option.name === expectedStoryName ? [movedTaskTitle] : [],
        );
      });
    }
  };

  const reloadCases = [
    {
      name: 'an older list still listing the task under its original story',
      listGeneratedAt: '2026-06-19T00:01:30.000Z',
      listedStoryName: alphaStoryName,
      expectedStoryName: betaStoryName,
    },
    {
      name: 'a newer list listing the chosen story',
      listGeneratedAt: '2026-06-19T00:02:30.000Z',
      listedStoryName: betaStoryName,
      expectedStoryName: betaStoryName,
    },
    {
      name: 'a newer list listing a third story',
      listGeneratedAt: '2026-06-19T00:02:30.000Z',
      listedStoryName: gammaStoryName,
      expectedStoryName: gammaStoryName,
    },
  ];
  const browserClockOffsets = [
    { label: 'in sync with the server clock', offsetMs: 0 },
    { label: '5 minutes behind the server clock', offsetMs: -fiveMinutesMs },
    { label: '5 minutes ahead of the server clock', offsetMs: fiveMinutesMs },
  ];
  const cases = reloadCases.flatMap((reloadCase) =>
    browserClockOffsets.map((clock) => ({
      ...reloadCase,
      offsetMs: clock.offsetMs,
      name: `${reloadCase.name} when the browser clock is ${clock.label}`,
    })),
  );

  beforeEach(() => {
    localStorage.clear();
    storiesResponse = storiesPayloadListing(initialGeneratedAt, alphaStoryName);
  });

  it.each(cases)(
    'shows the moved task under its expected story after $name',
    async ({
      listGeneratedAt,
      listedStoryName,
      expectedStoryName,
      offsetMs,
    }) => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
      jest.setSystemTime(Date.parse(moveSavedAt) + offsetMs);
      try {
        window.history.replaceState({}, '', '/projects/acme/stories?k=token');
        const fetchMock = installReloadFetch();
        const view = render(<ConsolePage />);
        await expandStoryGroup(view.container, alphaStoryName);

        fireEvent.change(
          within(storyRowNamed(view.container, alphaStoryName)).getByRole(
            'combobox',
            { name: 'Set story' },
          ),
          { target: { value: storyOptionIdOf(betaStoryName) } },
        );
        commitQueuedActionNow(view.container);
        await waitFor(() => {
          expect(triagePostCount(fetchMock)).toBe(1);
        });
        await expectMovedTaskOnlyUnder(view.container, betaStoryName);

        storiesResponse = storiesPayloadListing(
          listGeneratedAt,
          listedStoryName,
        );
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
        await expectMovedTaskOnlyUnder(view.container, expectedStoryName);
      } finally {
        jest.useRealTimers();
      }
    },
  );

  it.each(browserClockOffsets)(
    'keeps the moved task under its chosen story when a newer list is applied before an older list when the browser clock $label',
    async ({ offsetMs }) => {
      jest.useFakeTimers({
        doNotFake: ['setImmediate', 'nextTick', 'queueMicrotask'],
      });
      jest.setSystemTime(Date.parse(moveSavedAt) + offsetMs);
      try {
        window.history.replaceState({}, '', '/projects/acme/stories?k=token');
        const fetchMock = installReloadFetch();
        const view = render(<ConsolePage />);
        await expandStoryGroup(view.container, alphaStoryName);

        fireEvent.change(
          within(storyRowNamed(view.container, alphaStoryName)).getByRole(
            'combobox',
            { name: 'Set story' },
          ),
          { target: { value: storyOptionIdOf(betaStoryName) } },
        );
        commitQueuedActionNow(view.container);
        await waitFor(() => {
          expect(triagePostCount(fetchMock)).toBe(1);
        });
        await expectMovedTaskOnlyUnder(view.container, betaStoryName);

        storiesResponse = storiesPayloadListing(
          '2026-06-19T00:02:30.000Z',
          betaStoryName,
        );
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
        await expectMovedTaskOnlyUnder(view.container, betaStoryName);

        storiesResponse = storiesPayloadListing(
          '2026-06-19T00:01:30.000Z',
          alphaStoryName,
        );
        await act(async () => {
          jest.advanceTimersByTime(CONSOLE_TAB_REFRESH_INTERVAL_MS);
        });
        await expectMovedTaskOnlyUnder(view.container, betaStoryName);
      } finally {
        jest.useRealTimers();
      }
    },
  );
});

describe('ConsolePage story status filter counts', () => {
  const storyTaskItem = (number: number, story: string, status: string) => ({
    number,
    title: `Task ${number}`,
    url: `https://github.com/o/r/issues/${number}`,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    projectItemId: `PVTI_${number}`,
    itemId: `PVTI_${number}`,
    isPr: false,
    relatedOpenPullRequestUrls: [],
    story,
    status,
    agent: null,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: '2026-06-18T00:00:00.000Z',
  });

  const installCountFixture = (path: string): void => {
    window.history.replaceState({}, '', `/projects/acme/${path}?k=token`);
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              statusOptions: [
                { id: 'ao', name: 'Awaiting Owner', color: 'ORANGE' },
                { id: 'pr', name: 'Preparation', color: 'BLUE' },
                { id: 'dn', name: 'Done', color: 'GREEN' },
                { id: 'ic', name: 'Icebox', color: 'GRAY' },
              ],
              stories: [
                {
                  storyName: 'Story One',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 3,
                  storyViewUrl: null,
                  items: [
                    storyTaskItem(1, 'Story One', 'Awaiting Owner'),
                    storyTaskItem(2, 'Story One', 'Preparation'),
                    storyTaskItem(3, 'Story One', 'Preparation'),
                    storyTaskItem(4, 'Story One', 'Done'),
                  ],
                },
                {
                  storyName: 'Story Two',
                  storyOptionId: 'st2',
                  color: 'PURPLE',
                  openItemCount: 1,
                  storyViewUrl: null,
                  items: [storyTaskItem(5, 'Story Two', 'Preparation')],
                },
                {
                  storyName: 'Archived Story',
                  storyOptionId: 'st3',
                  color: 'GRAY',
                  openItemCount: 1,
                  storyViewUrl: null,
                  items: [storyTaskItem(6, 'Archived Story', 'Awaiting Owner')],
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  };

  const storiesTabBadgeText = (
    container: HTMLElement,
  ): string | null | undefined =>
    Array.from(container.querySelectorAll<HTMLElement>('a.console-tab'))
      .find(
        (tab) =>
          tab.querySelector('.console-tab-label')?.textContent === 'Stories',
      )
      ?.querySelector('.console-tab-badge')?.textContent;

  const storyRowCountText = (
    container: HTMLElement,
    storyName: string,
  ): string | null | undefined =>
    Array.from(
      container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
    )
      .find(
        (row) =>
          row.querySelector('.console-storytag')?.textContent === storyName,
      )
      ?.querySelector('.console-story-count')?.textContent;

  beforeEach(() => {
    localStorage.clear();
  });

  it('shows the unfiltered row and tab counts when no status is selected, and updates both when a status is checked and cleared', async () => {
    installCountFixture('stories');

    const { container, findByRole, findByText } = render(<ConsolePage />);
    expect(await findByText('Story One')).toBeInTheDocument();
    expect(storyRowCountText(container, 'Story One')).toBe('3');
    expect(storyRowCountText(container, 'Story Two')).toBe('1');
    expect(storiesTabBadgeText(container)).toBe('2');

    fireEvent.click(await findByRole('button', { name: 'Clear' }));
    expect(storyRowCountText(container, 'Story One')).toBe('3');
    expect(storiesTabBadgeText(container)).toBe('2');

    fireEvent.click(await findByRole('checkbox', { name: 'Awaiting Owner' }));
    expect(storyRowCountText(container, 'Story One')).toBe('1');
    expect(storyRowCountText(container, 'Story Two')).toBeUndefined();
    expect(storiesTabBadgeText(container)).toBe('1');

    fireEvent.click(await findByRole('button', { name: 'Clear' }));
    expect(storyRowCountText(container, 'Story One')).toBe('3');
    expect(storyRowCountText(container, 'Story Two')).toBe('1');
    expect(storiesTabBadgeText(container)).toBe('2');
  });

  it('restores the filtered counts from the saved selection on load', async () => {
    localStorage.setItem(
      'console-story-selected-statuses',
      '["Awaiting Owner","Done"]',
    );
    installCountFixture('stories');

    const { container, findByText } = render(<ConsolePage />);
    expect(await findByText('Story One')).toBeInTheDocument();
    expect(storyRowCountText(container, 'Story One')).toBe('2');
    expect(storiesTabBadgeText(container)).toBe('1');
  });

  it('keeps the Stories tab with badge 0 when the selection matches no story, even on another tab', async () => {
    localStorage.setItem('console-story-selected-statuses', '["Icebox"]');
    installCountFixture('prs');

    const { container, findByText } = render(<ConsolePage />);
    expect(await findByText('Stories')).toBeInTheDocument();
    await waitFor(() => {
      expect(storiesTabBadgeText(container)).not.toBe('…');
    });
    expect(storiesTabBadgeText(container)).toBe('0');
  });

  it('restores the filtered counts from the status parameters in the URL', async () => {
    installCountFixture('stories');
    window.history.replaceState(
      {},
      '',
      '/projects/acme/stories?k=token&status=Awaiting%20Owner',
    );

    const { container, findByText } = render(<ConsolePage />);
    expect(await findByText('Story One')).toBeInTheDocument();
    expect(storyRowCountText(container, 'Story One')).toBe('1');
    expect(storiesTabBadgeText(container)).toBe('1');
  });

  it('updates the filtered counts when popstate moves between a filtered and an unfiltered Stories entry', async () => {
    installCountFixture('stories');

    const { container, findByText } = render(<ConsolePage />);
    expect(await findByText('Story One')).toBeInTheDocument();
    expect(storyRowCountText(container, 'Story One')).toBe('3');
    expect(storiesTabBadgeText(container)).toBe('2');

    await act(async () => {
      window.history.pushState(
        {},
        '',
        '/projects/acme/stories?k=token&status=Awaiting%20Owner',
      );
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(storyRowCountText(container, 'Story One')).toBe('1');
    expect(storiesTabBadgeText(container)).toBe('1');

    await act(async () => {
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(storyRowCountText(container, 'Story One')).toBe('3');
    expect(storiesTabBadgeText(container)).toBe('2');
  });

  it('updates the Stories tab badge at once when a task status is changed from an expanded row under the status filter', async () => {
    localStorage.setItem('console-story-selected-statuses', '["Preparation"]');
    installCountFixture('stories');

    const { container, findByText } = render(<ConsolePage />);
    expect(await findByText('Story One')).toBeInTheDocument();
    expect(storiesTabBadgeText(container)).toBe('2');

    const storyTwoRow = Array.from(
      container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
    ).find(
      (row) =>
        row.querySelector('.console-storytag')?.textContent === 'Story Two',
    );
    if (storyTwoRow === undefined) {
      throw new Error('story row not found: Story Two');
    }
    fireEvent.click(
      within(storyTwoRow).getByRole('button', { name: 'Show tasks' }),
    );
    const taskFiveRow = await waitFor(() => {
      const row = Array.from(
        storyTwoRow.querySelectorAll<HTMLElement>('li.console-story-task-row'),
      ).find(
        (element) =>
          element.querySelector('.console-story-task-title')?.textContent ===
          'Task 5',
      );
      if (row === undefined) {
        throw new Error('task row not found: Task 5');
      }
      return row;
    });

    fireEvent.change(
      within(taskFiveRow).getByRole('combobox', { name: 'Set status' }),
      { target: { value: 'dn' } },
    );

    await waitFor(() => {
      expect(storyRowCountText(container, 'Story Two')).toBeUndefined();
      expect(storiesTabBadgeText(container)).toBe('1');
    });
  });
});

describe('ConsolePage hide triggered and hide empty switches', () => {
  const stubStoriesTabFetch = (): void => {
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        if (tab === 'stories') {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              generatedAt: '2026-06-19T00:00:00.000Z',
              stories: [
                {
                  storyName: 'TDPM Console port',
                  storyOptionId: 'st1',
                  color: 'BLUE',
                  openItemCount: 3,
                  storyViewUrl: null,
                },
              ],
              defaultNameWithOwner: null,
              storyOrder: [],
            }),
          };
        }
        return { ok: true, status: 200, json: async () => listPayload(tab) };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
  });

  it('shows Hide triggered and Hide empty switches off by default when nothing is stored', async () => {
    stubStoriesTabFetch();
    const { findByRole } = render(<ConsolePage />);
    expect(
      await findByRole('switch', { name: 'Hide triggered' }),
    ).toHaveAttribute('aria-checked', 'false');
    expect(await findByRole('switch', { name: 'Hide empty' })).toHaveAttribute(
      'aria-checked',
      'false',
    );
  });

  it('reads console-story-hide-triggered and console-story-hide-empty from localStorage and shows the switches on when true', async () => {
    localStorage.setItem('console-story-hide-triggered', 'true');
    localStorage.setItem('console-story-hide-empty', 'true');
    stubStoriesTabFetch();
    const { findByRole } = render(<ConsolePage />);
    expect(
      await findByRole('switch', { name: 'Hide triggered' }),
    ).toHaveAttribute('aria-checked', 'true');
    expect(await findByRole('switch', { name: 'Hide empty' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
  });

  it('writes true to console-story-hide-triggered when the Hide triggered switch is clicked, then false when clicked again', async () => {
    stubStoriesTabFetch();
    const { findByRole } = render(<ConsolePage />);
    const toggle = await findByRole('switch', { name: 'Hide triggered' });
    fireEvent.click(toggle);
    expect(localStorage.getItem('console-story-hide-triggered')).toBe('true');
    fireEvent.click(toggle);
    expect(localStorage.getItem('console-story-hide-triggered')).toBe('false');
  });

  it('writes true to console-story-hide-empty when the Hide empty switch is clicked', async () => {
    stubStoriesTabFetch();
    const { findByRole } = render(<ConsolePage />);
    fireEvent.click(await findByRole('switch', { name: 'Hide empty' }));
    expect(localStorage.getItem('console-story-hide-empty')).toBe('true');
  });
});

describe('ConsolePage create-task idempotent retry', () => {
  it('retries a not-created response with the same actionId and reports no creation failure', async () => {
    jest.useFakeTimers();
    try {
      localStorage.clear();
      window.history.replaceState({}, '', '/projects/acme/prs?k=token');
      let createAttempts = 0;
      const fetchMock = jest.fn(async (url: string) => {
        const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
        if (listMatch !== null) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              ...listPayload(listMatch[1]),
              defaultNameWithOwner: 'o/r',
            }),
          };
        }
        if (url === '/api/projects') {
          return {
            ok: true,
            status: 200,
            json: async () => ({ pjcodes: ['acme'] }),
          };
        }
        if (url === '/api/createissue') {
          createAttempts += 1;
          return createAttempts === 1
            ? {
                ok: false,
                status: 500,
                json: async () => ({
                  ok: false,
                  issueCreated: false,
                  error: 'temporary create failure',
                }),
              }
            : {
                ok: true,
                status: 200,
                json: async () => ({
                  ok: true,
                  issueUrl: 'https://github.com/o/r/issues/42',
                }),
              };
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({ body: '# body' }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;

      const { getByRole, getByLabelText, queryByText } = render(
        <ConsolePage />,
      );
      await waitFor(() => {
        expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
      });
      fireEvent.click(getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(getByLabelText('Title'), {
        target: { value: 'Retryable task' },
      });
      fireEvent.click(getByRole('button', { name: 'Create' }));

      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(5100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await act(async () => {
        await settlePersistence();
      });
      await act(async () => {
        jest.advanceTimersByTime(500);
        await Promise.resolve();
        await Promise.resolve();
      });

      const createIssueCalls = fetchMock.mock.calls.filter(
        ([url]: [string]) => url === '/api/createissue',
      );
      expect(createIssueCalls).toHaveLength(2);
      const requestBodies = (
        createIssueCalls as unknown as Array<[string, RequestInit]>
      ).map(
        ([, options]: [string, RequestInit]) =>
          JSON.parse(options.body as string) as { actionId?: string },
      );
      expect(requestBodies[0].actionId).toBeTruthy();
      expect(requestBodies[1].actionId).toBe(requestBodies[0].actionId);
      expect(
        queryByText('Failed to create the task. Please try again.'),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('ConsolePage create dialog draft per dialog instance', () => {
  const FLEET_TASK_CREATE_URL =
    'https://github.com/HiromiShikata/test-secretary-repo/issues/new';

  const installFetch = (): jest.Mock => {
    const fetchMock = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const tab = listMatch[1];
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(tab),
            defaultNameWithOwner: 'o/r',
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme'],
            fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
          }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            issueUrl: 'https://github.com/example/repo/issues/77',
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const renderStoriesPage = async (): Promise<ReturnType<typeof render>> => {
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Create new task' }),
      ).toBeEnabled();
    });
    return view;
  };

  const openHeaderDialog = async (view: ReturnType<typeof render>) => {
    fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(
        view.getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    return view.getByRole('dialog', { name: 'Create new task' });
  };

  const openFleetDialog = async (view: ReturnType<typeof render>) => {
    fireEvent.click(view.getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(
        view.getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    return view.getByRole('dialog', { name: 'Create new task' });
  };

  const titleOf = (dialog: HTMLElement): string =>
    (within(dialog).getByLabelText('Title') as HTMLInputElement).value;

  const submitAndWaitClosed = async (
    view: ReturnType<typeof render>,
    dialog: HTMLElement,
    destination: 'Project' | 'Workflow',
  ): Promise<void> => {
    fireEvent.click(within(dialog).getByRole('button', { name: destination }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });
  };

  beforeEach(() => {
    localStorage.clear();
    installFetch();
  });

  it('clears the header dialog draft after a Workflow submission, so the next open shows an empty title', async () => {
    const view = await renderStoriesPage();
    const dialog = await openHeaderDialog(view);
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'console story-less creation check (Workflow)' },
    });
    await submitAndWaitClosed(view, dialog, 'Workflow');

    const reopened = await openHeaderDialog(view);
    expect(titleOf(reopened)).toBe('');
  });

  it('clears the fleet dialog draft after a Project submission from the fleet dialog, so the next open shows an empty title', async () => {
    const view = await renderStoriesPage();
    const dialog = await openFleetDialog(view);
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'fleet dialog Project submission check' },
    });
    await submitAndWaitClosed(view, dialog, 'Project');

    const reopened = await openFleetDialog(view);
    expect(titleOf(reopened)).toBe('');
  });

  it('clears the header dialog draft after a Project submission, so the next open shows an empty title', async () => {
    const view = await renderStoriesPage();
    const dialog = await openHeaderDialog(view);
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'header Project submission check' },
    });
    await submitAndWaitClosed(view, dialog, 'Project');

    const reopened = await openHeaderDialog(view);
    expect(titleOf(reopened)).toBe('');
  });

  it('keeps the header dialog title when it is closed without creating, and shows it again on reopen', async () => {
    const view = await renderStoriesPage();
    const dialog = await openHeaderDialog(view);
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'draft kept on close' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });

    const reopened = await openHeaderDialog(view);
    expect(titleOf(reopened)).toBe('draft kept on close');
  });

  it('keeps the header dialog title when the destination is switched to Workflow', async () => {
    const view = await renderStoriesPage();
    const dialog = await openHeaderDialog(view);
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'title kept across destination switch' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Workflow' }));
    expect(titleOf(dialog)).toBe('title kept across destination switch');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Project' }));
    expect(titleOf(dialog)).toBe('title kept across destination switch');
  });

  it('keeps the fleet dialog title when it is closed without creating, and shows it again on reopen', async () => {
    const view = await renderStoriesPage();
    const dialog = await openFleetDialog(view);
    fireEvent.change(within(dialog).getByLabelText('Title'), {
      target: { value: 'fleet draft kept on close' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });

    const reopened = await openFleetDialog(view);
    expect(titleOf(reopened)).toBe('fleet draft kept on close');
  });
});

describe('ConsolePage create dialog draft isolation between instances', () => {
  const FLEET_TASK_CREATE_URL =
    'https://github.com/HiromiShikata/test-secretary-repo/issues/new';

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(listMatch[1]),
            defaultNameWithOwner: 'o/r',
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme'],
            fleetTaskCreateUrl: FLEET_TASK_CREATE_URL,
          }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            issueUrl: 'https://github.com/example/repo/issues/78',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;
  });

  const openDialog = async (
    view: ReturnType<typeof render>,
    buttonName: 'Create new task' | 'Create fleet task',
  ): Promise<HTMLElement> => {
    await waitFor(() => {
      expect(view.getByRole('button', { name: buttonName })).toBeEnabled();
    });
    fireEvent.click(view.getByRole('button', { name: buttonName }));
    await waitFor(() => {
      expect(
        view.getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    return view.getByRole('dialog', { name: 'Create new task' });
  };

  const closeDialog = async (
    view: ReturnType<typeof render>,
    dialog: HTMLElement,
  ): Promise<void> => {
    fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });
  };

  const titleOf = (dialog: HTMLElement): string =>
    (within(dialog).getByLabelText('Title') as HTMLInputElement).value;

  it('keeps the fleet dialog draft when a Workflow submission from the header dialog clears only the header draft', async () => {
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });
    const fleetDialog = await openDialog(view, 'Create fleet task');
    fireEvent.change(within(fleetDialog).getByLabelText('Title'), {
      target: { value: 'fleet draft kept' },
    });
    await closeDialog(view, fleetDialog);

    const headerDialog = await openDialog(view, 'Create new task');
    fireEvent.change(within(headerDialog).getByLabelText('Title'), {
      target: { value: 'header submitted' },
    });
    fireEvent.click(
      within(headerDialog).getByRole('button', { name: 'Workflow' }),
    );
    fireEvent.click(
      within(headerDialog).getByRole('button', { name: 'Create' }),
    );
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });

    expect(titleOf(await openDialog(view, 'Create fleet task'))).toBe(
      'fleet draft kept',
    );
  });

  it('clears only the fleet draft after a Workflow submission from the fleet dialog, and keeps the header draft', async () => {
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });
    const headerDialog = await openDialog(view, 'Create new task');
    fireEvent.change(within(headerDialog).getByLabelText('Title'), {
      target: { value: 'header draft kept' },
    });
    await closeDialog(view, headerDialog);

    const fleetDialog = await openDialog(view, 'Create fleet task');
    fireEvent.change(within(fleetDialog).getByLabelText('Title'), {
      target: { value: 'fleet submitted' },
    });
    fireEvent.click(
      within(fleetDialog).getByRole('button', { name: 'Workflow' }),
    );
    fireEvent.click(
      within(fleetDialog).getByRole('button', { name: 'Create' }),
    );
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });

    expect(titleOf(await openDialog(view, 'Create new task'))).toBe(
      'header draft kept',
    );
    await closeDialog(view, await openDialog(view, 'Create new task'));
    expect(titleOf(await openDialog(view, 'Create fleet task'))).toBe('');
  });
});

describe('ConsolePage comment-triggered create keeps the header and fleet drafts', () => {
  it('keeps the header and fleet dialog drafts after a task is created from a comment', async () => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    global.fetch = jest.fn(async (url: string) => {
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(listMatch[1]),
            defaultNameWithOwner: 'o/r',
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme'],
            fleetTaskCreateUrl:
              'https://github.com/HiromiShikata/test-secretary-repo/issues/new',
          }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (url.startsWith('/api/comments')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            comments: [
              {
                author: 'bot',
                body: 'Comment-origin body.',
                createdAt: '2026-06-19T00:00:00.000Z',
              },
            ],
          }),
        };
      }
      if (url === '/api/createissue') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            issueUrl: 'https://github.com/example/repo/issues/79',
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    }) as unknown as typeof fetch;

    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });

    const openNamedDialog = async (
      buttonName: 'Create new task' | 'Create fleet task',
    ): Promise<HTMLElement> => {
      await waitFor(() => {
        expect(view.getByRole('button', { name: buttonName })).toBeEnabled();
      });
      fireEvent.click(view.getByRole('button', { name: buttonName }));
      await waitFor(() => {
        expect(
          view.getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      return view.getByRole('dialog', { name: 'Create new task' });
    };
    const closeNamedDialog = async (dialog: HTMLElement): Promise<void> => {
      fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
      await waitFor(() => {
        expect(
          view.queryByRole('dialog', { name: 'Create new task' }),
        ).toBeNull();
      });
    };
    const titleOfDialog = (dialog: HTMLElement): string =>
      (within(dialog).getByLabelText('Title') as HTMLInputElement).value;

    const headerDialog = await openNamedDialog('Create new task');
    fireEvent.change(within(headerDialog).getByLabelText('Title'), {
      target: { value: 'header draft kept' },
    });
    await closeNamedDialog(headerDialog);

    const fleetDialog = await openNamedDialog('Create fleet task');
    fireEvent.change(within(fleetDialog).getByLabelText('Title'), {
      target: { value: 'fleet draft kept' },
    });
    await closeNamedDialog(fleetDialog);

    await waitFor(() => {
      expect(view.getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    fireEvent.click(view.getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(
        view.getAllByTitle(
          'Create workflow improvement issue from this comment',
        ).length,
      ).toBeGreaterThan(0);
    });
    fireEvent.click(
      view.getAllByTitle(
        'Create workflow improvement issue from this comment',
      )[0],
    );
    const commentDialog = await waitFor(() =>
      view.getByRole('dialog', { name: 'Create new task' }),
    );
    fireEvent.change(within(commentDialog).getByLabelText('Title'), {
      target: { value: 'created from comment' },
    });
    fireEvent.click(
      within(commentDialog).getByRole('button', { name: 'Create' }),
    );
    await waitFor(() => {
      expect(
        view.queryByRole('dialog', { name: 'Create new task' }),
      ).toBeNull();
    });

    const reopenedHeaderDialog = await openNamedDialog('Create new task');
    expect(titleOfDialog(reopenedHeaderDialog)).toBe('header draft kept');
    await closeNamedDialog(reopenedHeaderDialog);
    expect(titleOfDialog(await openNamedDialog('Create fleet task'))).toBe(
      'fleet draft kept',
    );
  });
});

describe('ConsolePage offline bar data time', () => {
  const pullRequestTitle = 'Add serveConsole subcommand';

  type ServerState = {
    isDown: boolean;
    generatedAt: string;
  };

  const installServer = (server: ServerState): jest.Mock => {
    const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
      if (server.isDown) {
        throw new TypeError('Failed to fetch');
      }
      const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ...listPayload(listMatch[1]),
            generatedAt: server.generatedAt,
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({ pjcodes: ['acme'] }),
        };
      }
      if (url.startsWith('/api/projectreadmeconfig')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ maximumPreparingIssuesCount: 3 }),
        };
      }
      if (init?.method === 'POST') {
        return { ok: true, status: 200, json: async () => ({}) };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    });
    global.fetch = fetchMock as unknown as typeof fetch;
    return fetchMock;
  };

  const installListCache = async (generatedAt: string): Promise<void> => {
    const tabs: Record<string, ConsoleStoredTab> = {};
    for (const tab of CONSOLE_TABS) {
      const { items, ...document } = {
        ...listPayload(tab.name),
        generatedAt,
      };
      const rows: unknown[] = Array.isArray(items) ? items : [];
      const order = rows.map((_row, index) => String(index));
      tabs[tab.name] = {
        document,
        hasItems: Array.isArray(items),
        order,
        rows: Object.fromEntries(
          rows.map((row, index) => [String(index), row]),
        ),
      };
    }
    await writeStoredConsoleLists({ pjcode: 'acme', revision: 1, tabs });
  };

  const offlineBarText = async (
    view: ReturnType<typeof render>,
  ): Promise<string | null> => {
    await waitFor(() => {
      expect(
        view.container.querySelector('.console-offline-bar'),
      ).not.toBeNull();
    });
    return (
      view.container.querySelector('.console-offline-bar')?.textContent ?? null
    );
  };

  const goOfflineByFailedComment = async (
    view: ReturnType<typeof render>,
    server: ServerState,
  ): Promise<void> => {
    await waitFor(() => {
      expect(view.getByText(pullRequestTitle)).toBeInTheDocument();
    });
    fireEvent.click(view.getByText(pullRequestTitle));
    const commentBox = await view.findByPlaceholderText('Leave a comment…');
    server.isDown = true;
    fireEvent.change(commentBox, { target: { value: 'held while offline' } });
    fireEvent.click(view.getByText('Comment'));
  };

  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    Object.defineProperty(global, 'caches', {
      writable: true,
      configurable: true,
      value: undefined,
    });
  });

  it('shows the generatedAt of the latest refreshed list, not the mount time, when the page goes offline after hours online', async () => {
    jest.useFakeTimers();
    const server: ServerState = {
      isDown: false,
      generatedAt: new Date(2026, 10, 29, 10, 46).toISOString(),
    };
    const fetchMock = installServer(server);
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(view.getByText(pullRequestTitle)).toBeInTheDocument();
    });

    const listReadsBefore = fetchMock.mock.calls.filter(([url]) =>
      /list\.json/.test(url),
    ).length;
    server.generatedAt = new Date(2026, 10, 29, 12, 47).toISOString();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(CONSOLE_TAB_REFRESH_INTERVAL_MS);
    });
    await waitFor(() => {
      expect(
        fetchMock.mock.calls.filter(([url]) => /list\.json/.test(url)).length,
      ).toBeGreaterThan(listReadsBefore);
    });

    await goOfflineByFailedComment(view, server);
    await waitFor(() => {
      expect(
        view.container.querySelector('.console-offline-bar')?.textContent,
      ).toContain('data 12:47');
    });
  });

  it('shows the generatedAt of the cached list served while the server is unreachable, not the mount time', async () => {
    await installListCache(new Date(2026, 10, 27, 8, 15).toISOString());
    const server: ServerState = { isDown: true, generatedAt: '' };
    installServer(server);
    const view = render(<ConsolePage />);

    await goOfflineByFailedComment(view, server);
    expect(await offlineBarText(view)).toContain('data 08:15');
  });

  it('shows a placeholder as the data time when the displayed snapshot carries no generatedAt', async () => {
    const server: ServerState = { isDown: false, generatedAt: '' };
    installServer(server);
    const view = render(<ConsolePage />);

    await goOfflineByFailedComment(view, server);
    expect(await offlineBarText(view)).toContain('data --:--');
  });

  it('shows the queued issue title in the expanded offline bar row', async () => {
    const server: ServerState = {
      isDown: false,
      generatedAt: new Date(2026, 10, 29, 8, 15).toISOString(),
    };
    installServer(server);
    const view = render(<ConsolePage />);

    await goOfflineByFailedComment(view, server);
    await waitFor(() => {
      expect(view.getByRole('button', { name: /queued/ })).toBeInTheDocument();
    });
    fireEvent.click(view.getByRole('button', { name: /queued/ }));

    expect(await offlineBarText(view)).toContain(pullRequestTitle);
  });
});
