import 'fake-indexeddb/auto';

import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { useCallback, useRef, useState } from 'react';
import {
  loadPersistedConsoleActions,
  releasePersistedConsoleActions,
  replacePersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import { ConsolePage } from './ConsolePage';

const mockConnectivityControls: {
  online: boolean;
  setOnline: ((online: boolean) => void) | null;
} = { online: false, setOnline: null };

jest.mock('../hooks/useConsoleConnectivity', () => ({
  useConsoleConnectivity: ({ onOnline }: { onOnline: () => void }) => {
    const [online, setOnline] = useState(mockConnectivityControls.online);
    const onlineRef = useRef(online);
    mockConnectivityControls.setOnline = (nextOnline: boolean) => {
      if (onlineRef.current === nextOnline) return;
      onlineRef.current = nextOnline;
      mockConnectivityControls.online = nextOnline;
      setOnline(nextOnline);
      if (nextOnline) onOnline();
    };
    const reportOffline = useCallback(() => setOnline(false), []);
    const reportNetworkFailure = useCallback(async () => false, []);
    const reportOnline = useCallback(() => setOnline(true), []);
    const checkNow = useCallback(() => undefined, []);
    return {
      isOnline: online,
      nextCheckAt: null,
      lastProbeError: null,
      reportOffline,
      reportNetworkFailure,
      reportOnline,
      checkNow,
    };
  },
}));

jest.mock('../logic/unsentCommentSendStorage', () => ({
  recoverUnsentCommentSends: jest.fn(),
}));

jest.mock('../lib/clientDiagnostics', () => ({
  recordClientDiagnostic: jest.fn(),
  flushClientDiagnostics: jest.fn(async () => undefined),
  createSubmitRemovalAuditRecord: jest.fn(() => ({})),
  flushSubmitRemovalAudits: jest.fn(async () => undefined),
}));

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

type Story = {
  storyName: string;
  storyOptionId: string;
  color: 'BLUE' | 'RED';
  description: string;
};

const initialStories: Story[] = [
  {
    storyName: 'Existing story',
    storyOptionId: 'existing-story',
    color: 'BLUE',
    description: 'Existing description',
  },
];

const storyPayload = (stories: Story[]) => ({
  generatedAt: '2026-12-28T00:00:00.000Z',
  statusOptions: [],
  agentOptions: [],
  storyOptions: stories.map(({ storyOptionId, storyName, color }) => ({
    id: storyOptionId,
    name: storyName,
    color,
  })),
  storyColors: {},
  items: [],
  defaultNameWithOwner: 'example/repository',
  storyOrder: stories.map(({ storyOptionId }) => storyOptionId),
  stories: stories.map((story) => ({
    ...story,
    openItemCount: 0,
    storyViewUrl: null,
  })),
});

const response = (body: unknown, ok = true, status = 200): Response =>
  ({ ok, status, json: async () => body }) as Response;

type FetchState = {
  serverStories: Story[];
  requests: { url: string; body: Record<string, unknown> }[];
  attemptedRequests: { url: string; body: Record<string, unknown> }[];
  addResponse: 'empty' | 'stories';
  rejectWrites: boolean;
  renameNetworkFailure: boolean;
  renameNetworkFailureStoryOptionIds?: string[];
  failNextStoryListFetch?: boolean;
  serverListNameAfterAccepted?: {
    storyOptionId: string;
    storyName: string;
  };
  failedStoryListFetchRequests?: number;
  storyListFetchRequests?: number;
  serverRevision?: number;
  failStoryListFetchAfterAddAccepted?: boolean;
  failStoryListFetchAfterAddAcceptedOnAccept?: boolean;
  failStoryListFetchAfterRenameAcceptedOnline?: boolean;
  failStoryListFetchAfterRenameAcceptedOnlineOnAccept?: boolean;
  failStoryListFetchAfterRenameAccepted?: boolean;
  failStoryListFetchAfterRenameAcceptedOnAccept?: boolean;
};

const installFetch = (state: FetchState): jest.Mock => {
  const fetchMock = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/connectivity' && !mockConnectivityControls.online) {
        throw new TypeError('offline');
      }
      if (init?.method === 'POST') {
        if (!mockConnectivityControls.online) {
          if (url === '/api/renamestory') {
            const body = JSON.parse(String(init.body)) as Record<
              string,
              unknown
            >;
            state.attemptedRequests.push({ url, body });
          }
          throw new TypeError('offline');
        }
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        state.attemptedRequests.push({ url, body });
        if (url === '/api/actionstatus')
          return response({ ok: true, state: 'unknown' });
        if (state.rejectWrites)
          return response({ error: 'rejected' }, false, 404);
        if (url === '/api/addstory') {
          const story = {
            storyName: String(body.storyName),
            storyOptionId: 'server-added-story',
            color: String(body.color) as Story['color'],
            description: '',
          };
          state.serverStories = [...state.serverStories, story];
          state.serverRevision = (state.serverRevision ?? 1) + 1;
          if (state.failStoryListFetchAfterAddAcceptedOnAccept) {
            state.failStoryListFetchAfterAddAccepted = true;
          }
          state.requests.push({ url, body });
          if (state.renameNetworkFailure)
            mockConnectivityControls.online = false;
          return state.addResponse === 'stories'
            ? response({
                stories: state.serverStories.map(
                  ({ storyOptionId, storyName, color }) => ({
                    id: storyOptionId,
                    name: storyName,
                    color,
                  }),
                ),
              })
            : response({});
        }
        if (url === '/api/renamestory') {
          if (
            state.renameNetworkFailure ||
            state.renameNetworkFailureStoryOptionIds?.includes(
              String(body.storyOptionId),
            )
          )
            throw new TypeError('offline rename');
          state.serverStories = state.serverStories.map((story) =>
            story.storyOptionId === body.storyOptionId
              ? { ...story, storyName: String(body.newName) }
              : story,
          );
          state.serverRevision = (state.serverRevision ?? 1) + 1;
          if (state.failStoryListFetchAfterRenameAcceptedOnlineOnAccept) {
            state.failStoryListFetchAfterRenameAcceptedOnline = true;
          }
          if (state.failStoryListFetchAfterRenameAcceptedOnAccept) {
            state.failStoryListFetchAfterRenameAccepted = true;
          }
          if (
            state.serverListNameAfterAccepted?.storyOptionId ===
            body.storyOptionId
          ) {
            state.serverStories = state.serverStories.map((story) =>
              story.storyOptionId === body.storyOptionId
                ? {
                    ...story,
                    storyName:
                      state.serverListNameAfterAccepted?.storyName ??
                      story.storyName,
                  }
                : story,
            );
          }
          state.requests.push({ url, body });
          if (
            state.renameNetworkFailure ||
            state.renameNetworkFailureStoryOptionIds !== undefined
          )
            mockConnectivityControls.online = false;
          return response({});
        }
        state.requests.push({ url, body });
        if (url === '/api/storydescription') return response({});
        return response({});
      }
      if (url === '/api/projects') return response({ pjcodes: ['demo'] });
      if (url.endsWith('/list.json')) {
        if (
          state.failStoryListFetchAfterAddAccepted ||
          state.failStoryListFetchAfterRenameAcceptedOnline ||
          state.failStoryListFetchAfterRenameAccepted ||
          (state.failNextStoryListFetch && url.includes('/stories/'))
        ) {
          state.failNextStoryListFetch = false;
          state.storyListFetchRequests =
            (state.storyListFetchRequests ?? 0) + 1;
          state.failedStoryListFetchRequests =
            (state.failedStoryListFetchRequests ?? 0) + 1;
          throw new TypeError('story list unavailable');
        }
        return response(storyPayload(state.serverStories));
      }
      if (url.includes('/lists')) {
        state.storyListFetchRequests = (state.storyListFetchRequests ?? 0) + 1;
        if (
          state.failStoryListFetchAfterAddAccepted ||
          state.failStoryListFetchAfterRenameAcceptedOnline ||
          state.failStoryListFetchAfterRenameAccepted ||
          state.failNextStoryListFetch
        ) {
          state.failNextStoryListFetch = false;
          state.failedStoryListFetchRequests =
            (state.failedStoryListFetchRequests ?? 0) + 1;
          throw new TypeError('story list unavailable');
        }
        const snapshot = storyPayload(state.serverStories);
        const { stories, items: _items, ...document } = snapshot;
        return response({
          revision: state.serverRevision ?? 1,
          mode: 'full',
          removedTabs: [],
          tabs: {
            stories: {
              document,
              order: stories.map(({ storyOptionId }) => storyOptionId),
              upserts: stories.map((story) => ({
                id: story.storyOptionId,
                row: story,
              })),
            },
          },
        });
      }
      return response({});
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const renderStories = async (
  state: FetchState,
): Promise<ReturnType<typeof render>> => {
  installFetch(state);
  window.history.replaceState({}, '', '/projects/demo/stories');
  const view = render(<ConsolePage />);
  await waitFor(() =>
    expect(
      view.getByRole('button', { name: 'Sort by color' }),
    ).toBeInTheDocument(),
  );
  return view;
};

const storyRow = (view: ReturnType<typeof render>, name: string): HTMLElement =>
  Array.from(
    view.container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).find(
    (row) => row.querySelector('.console-storytag')?.textContent === name,
  ) as HTMLElement;

const submitAdd = async (
  view: ReturnType<typeof render>,
  name: string,
): Promise<void> => {
  fireEvent.click(view.getByRole('button', { name: 'Add story' }));
  fireEvent.change(view.getByPlaceholderText('Story name'), {
    target: { value: name },
  });
  fireEvent.click(view.getByRole('button', { name: 'Create' }));
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull());
};

const submitRename = async (
  view: ReturnType<typeof render>,
  from: string,
  to: string,
): Promise<void> => {
  fireEvent.click(
    within(storyRow(view, from)).getByRole('button', { name: 'More options' }),
  );
  fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
  fireEvent.change(view.getByPlaceholderText('Story name'), {
    target: { value: to },
  });
  fireEvent.click(view.getByRole('button', { name: 'Rename' }));
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull());
};

const submitDescription = async (
  view: ReturnType<typeof render>,
  from: string,
  description: string,
): Promise<void> => {
  fireEvent.click(
    within(storyRow(view, from)).getByRole('button', { name: 'More options' }),
  );
  fireEvent.click(view.getByRole('menuitem', { name: 'Edit description' }));
  fireEvent.change(view.getByPlaceholderText('Story description'), {
    target: { value: description },
  });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(view.queryByRole('dialog')).toBeNull());
};

const deliverQueuedWrites = async (): Promise<void> => {
  for (let round = 0; round < 3; round += 1) {
    await act(async () => {
      jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
      await whenPersistedWritesSettled();
      await Promise.resolve();
      await Promise.resolve();
    });
  }
  jest.useRealTimers();
};

const expectHeldWrite = async (
  state: FetchState,
  count: number,
): Promise<void> => {
  await waitFor(() =>
    expect(loadPersistedConsoleActions()).toHaveLength(count),
  );
  expect(state.requests).toHaveLength(0);
};

afterEach(async () => {
  cleanup();
  jest.clearAllTimers();
  jest.useRealTimers();
  await whenPersistedWritesSettled();
  releasePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) => action.id),
  );
  await replacePersistedConsoleActionsForStory([]);
  await whenPersistedWritesSettled();
  localStorage.clear();
  sessionStorage.clear();
  mockConnectivityControls.online = false;
  mockConnectivityControls.setOnline = null;
  jest.restoreAllMocks();
});

describe('ConsolePage story write recovery', () => {
  beforeEach(() => {
    jest.useRealTimers();
    localStorage.clear();
    sessionStorage.clear();
    mockConnectivityControls.online = false;
  });

  it('keeps an offline-added story write from exposing actions that use its client-generated id', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitAdd(view, 'Offline added story');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 1);
    const row = storyRow(view, 'Offline added story');
    fireEvent.click(within(row).getByRole('button', { name: 'More options' }));
    expect(view.getByRole('menuitem', { name: 'Rename' })).toBeDisabled();
    expect(
      view.getByRole('menuitem', { name: 'Edit description' }),
    ).toBeDisabled();
    expect(view.getByRole('menuitem', { name: 'Change color' })).toBeDisabled();
    expect(view.getByRole('menuitem', { name: 'Delete story' })).toBeDisabled();
    expect(within(row).getByRole('button', { name: 'Move up' })).toBeDisabled();
    expect(
      within(row).getByRole('button', { name: 'Move down' }),
    ).toBeDisabled();
  });

  it('keeps an added story and a later rename visible after only the add is delivered', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: true,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitAdd(view, 'Offline added story');
    await submitRename(view, 'Existing story', 'Offline renamed story');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 2);
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(state.requests.some(({ url }) => url === '/api/addstory')).toBe(
        true,
      ),
    );
    await waitFor(() =>
      expect(
        state.attemptedRequests.some(({ url }) => url === '/api/renamestory'),
      ).toBe(true),
    );
    expect(state.requests.some(({ url }) => url === '/api/renamestory')).toBe(
      false,
    );
    expect(
      state.serverStories.find(
        ({ storyOptionId }) => storyOptionId === 'existing-story',
      )?.storyName,
    ).toBe('Existing story');
    expect(view.getByText('Offline added story')).toBeInTheDocument();
    expect(view.getByText('Offline renamed story')).toBeInTheDocument();
  });

  it('rebuilds held rename, description, and add overlays after an offline reload', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
    };
    const firstView = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(firstView, 'Existing story', 'Offline renamed story');
    await submitDescription(
      firstView,
      'Offline renamed story',
      'Offline story description',
    );
    await submitAdd(firstView, 'Offline added story');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 3);
    firstView.unmount();
    mockConnectivityControls.online = false;
    const secondView = await renderStories(state);
    expect(secondView.getByText('Offline renamed story')).toBeInTheDocument();
    expect(
      secondView.getByText('Offline story description'),
    ).toBeInTheDocument();
    expect(secondView.getByText('Offline added story')).toBeInTheDocument();
    expect(secondView.queryByText('Existing story')).toBeNull();
  });

  it('removes a held story write after a definitive delivery rejection and restores the server list', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(view, 'Existing story', 'Rejected offline rename');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 1);
    state.rejectWrites = true;
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(
        state.attemptedRequests.some(({ url }) => url === '/api/renamestory'),
      ).toBe(true),
    );
    await waitFor(() =>
      expect(view.queryByText('Rejected offline rename')).toBeNull(),
    );
    expect(view.getByText('Existing story')).toBeInTheDocument();
  });

  it('removes a story write after a definitive online commit rejection and restores the server list', async () => {
    mockConnectivityControls.online = true;
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: true,
      renameNetworkFailure: false,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(view, 'Existing story', 'Rejected online rename');
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(view.queryByText('Rejected online rename')).toBeNull(),
    );
    expect(view.getByText('Existing story')).toBeInTheDocument();
  });

  it('delivers an online rename successfully and sends the expected request', async () => {
    mockConnectivityControls.online = true;
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(view, 'Existing story', 'Delivered rename');
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(state.requests).toContainEqual({
        url: '/api/renamestory',
        body: expect.objectContaining({
          storyOptionId: 'existing-story',
          newName: 'Delivered rename',
        }),
      }),
    );
  });

  it('drops an online add overlay when the following story list fetch fails', async () => {
    mockConnectivityControls.online = true;
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
      failStoryListFetchAfterAddAcceptedOnAccept: true,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitAdd(view, 'Accepted online story');
    await deliverQueuedWrites();
    await waitFor(
      () =>
        expect(
          state.requests.filter(({ url }) => url === '/api/addstory'),
        ).toHaveLength(1),
      { timeout: 10000 },
    );
    await waitFor(
      () => expect(state.failedStoryListFetchRequests ?? 0).toBeGreaterThan(0),
      { timeout: 10000 },
    );
    expect(view.queryByText('Accepted online story')).toBeNull();

    state.failStoryListFetchAfterAddAccepted = false;
    view.unmount();
    const refreshedView = await renderStories(state);
    await waitFor(
      () =>
        expect(
          refreshedView.getAllByText('Accepted online story'),
        ).toHaveLength(1),
      { timeout: 10000 },
    );
    const addedRow = storyRow(refreshedView, 'Accepted online story');
    fireEvent.click(
      within(addedRow).getByRole('button', { name: 'More options' }),
    );
    expect(
      refreshedView.getByRole('menuitem', { name: 'Rename' }),
    ).toBeEnabled();
  });

  it('drops an online rename overlay when the following story list fetch fails', async () => {
    mockConnectivityControls.online = true;
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
      failStoryListFetchAfterRenameAcceptedOnlineOnAccept: true,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(view, 'Existing story', 'Accepted online rename');
    await deliverQueuedWrites();
    await waitFor(
      () =>
        expect(
          state.requests.filter(({ url }) => url === '/api/renamestory'),
        ).toHaveLength(1),
      { timeout: 10000 },
    );
    await waitFor(
      () => expect(state.failedStoryListFetchRequests ?? 0).toBeGreaterThan(0),
      { timeout: 10000 },
    );
    expect(view.queryByText('Accepted online rename')).toBeNull();
    expect(view.getByText('Existing story')).toBeInTheDocument();

    state.failStoryListFetchAfterRenameAcceptedOnline = false;
    view.unmount();
    const refreshedView = await renderStories(state);
    await waitFor(
      () =>
        expect(
          refreshedView.getAllByText('Accepted online rename'),
        ).toHaveLength(1),
      { timeout: 10000 },
    );
  });

  it('drops a delivered offline add overlay when the following story list fetch fails', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
      failStoryListFetchAfterAddAcceptedOnAccept: true,
    };
    const firstView = await renderStories(state);
    jest.useFakeTimers();
    await submitAdd(firstView, 'Delivered offline story');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 1);
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(
      () =>
        expect(
          state.requests.filter(({ url }) => url === '/api/addstory'),
        ).toHaveLength(1),
      { timeout: 10000 },
    );
    await waitFor(
      () => expect(state.failedStoryListFetchRequests ?? 0).toBeGreaterThan(0),
      { timeout: 10000 },
    );
    expect(firstView.queryByText('Delivered offline story')).toBeNull();

    state.failStoryListFetchAfterAddAccepted = false;
    firstView.unmount();
    const refreshedView = await renderStories(state);
    await waitFor(
      () =>
        expect(
          refreshedView.getAllByText('Delivered offline story'),
        ).toHaveLength(1),
      { timeout: 10000 },
    );
    const addedRow = storyRow(refreshedView, 'Delivered offline story');
    fireEvent.click(
      within(addedRow).getByRole('button', { name: 'More options' }),
    );
    expect(
      refreshedView.getByRole('menuitem', { name: 'Rename' }),
    ).toBeEnabled();
  });

  it('delivers a renamed story and an added story after an offline reload and refreshes later server changes', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
    };
    const firstView = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(firstView, 'Existing story', 'Offline renamed story');
    await submitAdd(firstView, 'Offline added story');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 2);
    firstView.unmount();
    mockConnectivityControls.online = false;
    const secondView = await renderStories(state);
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(
        state.requests.filter(({ url }) => url === '/api/addstory'),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(
        state.requests.filter(({ url }) => url === '/api/renamestory'),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(secondView.getByText('Offline renamed story')).toBeInTheDocument(),
    );
    expect(secondView.getAllByText('Offline added story')).toHaveLength(1);
    secondView.unmount();
    state.serverStories = state.serverStories.map((story) =>
      story.storyOptionId === 'existing-story'
        ? { ...story, storyName: 'Server changed name' }
        : story,
    );
    state.serverRevision = (state.serverRevision ?? 1) + 1;
    const refreshedView = await renderStories(state);
    await waitFor(() =>
      expect(
        refreshedView.getByText('Server changed name'),
      ).toBeInTheDocument(),
    );
    expect(refreshedView.queryByText('Offline renamed story')).toBeNull();
    expect(refreshedView.getAllByText('Offline added story')).toHaveLength(1);
    const addedRow = storyRow(refreshedView, 'Offline added story');
    fireEvent.click(
      within(addedRow).getByRole('button', { name: 'More options' }),
    );
    expect(
      refreshedView.getByRole('menuitem', { name: 'Rename' }),
    ).toBeEnabled();
  });

  it('restores the old server name after an offline reload and definitive rejection', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
    };
    const firstView = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(firstView, 'Existing story', 'Rejected after reload');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 1);
    firstView.unmount();
    mockConnectivityControls.online = false;
    const secondView = await renderStories(state);
    state.rejectWrites = true;
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(secondView.getByText('Existing story')).toBeInTheDocument(),
    );
    expect(secondView.queryByText('Rejected after reload')).toBeNull();
  });

  it('keeps two renamed stories visible when only the first reconnect delivery succeeds', async () => {
    const state: FetchState = {
      serverStories: [
        ...initialStories,
        {
          storyName: 'Second story',
          storyOptionId: 'second-story',
          color: 'RED',
          description: 'Second description',
        },
      ],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
      renameNetworkFailureStoryOptionIds: ['second-story'],
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(view, 'Existing story', 'First new name');
    await submitRename(view, 'Second story', 'Second new name');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 2);
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(
        state.requests.filter(({ url }) => url === '/api/renamestory'),
      ).toHaveLength(1),
    );
    await waitFor(() =>
      expect(
        state.attemptedRequests.filter(
          ({ url, body }) =>
            url === '/api/renamestory' && body.storyOptionId === 'second-story',
        ),
      ).toHaveLength(1),
    );
    expect(view.getByText('First new name')).toBeInTheDocument();
    expect(view.getByText('Second new name')).toBeInTheDocument();
  });

  it('drops the accepted rename when the following story list fetch fails', async () => {
    const state: FetchState = {
      serverStories: [...initialStories],
      requests: [],
      attemptedRequests: [],
      addResponse: 'empty',
      rejectWrites: false,
      renameNetworkFailure: false,
      failStoryListFetchAfterRenameAcceptedOnAccept: true,
    };
    const view = await renderStories(state);
    jest.useFakeTimers();
    await submitRename(view, 'Existing story', 'Accepted rename');
    await deliverQueuedWrites();
    await expectHeldWrite(state, 1);
    jest.useFakeTimers();
    await act(async () => mockConnectivityControls.setOnline?.(true));
    await deliverQueuedWrites();
    await waitFor(() =>
      expect(
        state.requests.filter(({ url }) => url === '/api/renamestory'),
      ).toHaveLength(1),
    );
    await waitFor(
      () => expect(state.failedStoryListFetchRequests ?? 0).toBeGreaterThan(0),
      { timeout: 10000 },
    );
    await waitFor(
      () => {
        expect(view.queryByText('Accepted rename')).toBeNull();
        expect(view.getByText('Existing story')).toBeInTheDocument();
      },
      { timeout: 10000 },
    );
  });
});
