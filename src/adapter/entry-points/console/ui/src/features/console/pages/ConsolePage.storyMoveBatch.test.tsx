import { setImmediate as realSetImmediate } from 'node:timers';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import {
  loadPersistedConsoleActions,
  releasePersistedConsoleActions,
  replacePersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import { ConsolePage } from './ConsolePage';

jest.mock(
  '../logic/unsentCommentSendStorage',
  () => ({ recoverUnsentCommentSends: jest.fn() }),
  { virtual: true },
);

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

const storyNames = ['Story Alpha', 'Story Beta', 'Story Gamma'];
const storyIds = ['story-alpha', 'story-beta', 'story-gamma'];
const storyIdForName = (name: string): string =>
  storyIds[storyNames.indexOf(name)] ?? storyIds[0];

const storyEntries = (names: string[]) =>
  names.map((name) => ({
    storyName: name,
    storyOptionId: storyIdForName(name),
    color: 'BLUE',
    description: '',
    openItemCount: 0,
    storyViewUrl: null,
  }));

const storiesPayload = (names: string[] = storyNames) => ({
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 'status-todo', name: 'Todo by human', color: 'BLUE' }],
  agentOptions: [],
  storyOptions: storyNames.map((name, index) => ({
    id: storyIds[index],
    name,
    color: 'BLUE',
  })),
  storyColors: {},
  items: [],
  defaultNameWithOwner: 'demo/repository',
  storyOrder: [],
  stories: storyEntries(names),
});

type DeferredResponse = {
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  applySuccess: () => void;
};

const setup = (): {
  fetchMock: jest.Mock;
  postResponses: DeferredResponse[];
  renderStories: () => Promise<ReturnType<typeof render>>;
} => {
  const postResponses: DeferredResponse[] = [];
  let serverStoryNames = [...storyNames];
  const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () =>
          listMatch[1] === 'stories'
            ? storiesPayload(serverStoryNames)
            : { pjcode: 'demo', stories: [] },
      } as Response;
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['demo'] }),
      } as Response;
    }
    if (init.method === 'POST') {
      const requestBody = JSON.parse(String(init.body)) as Record<
        string,
        unknown
      >;
      return new Promise<Response>((resolve, reject) => {
        postResponses.push({
          resolve,
          reject,
          applySuccess: () => {
            if (url === '/api/reorderstory') {
              const storyOptionId = String(requestBody.storyOptionId);
              const targetStoryOptionId = String(
                requestBody.targetStoryOptionId,
              );
              const storyIndex = serverStoryNames.findIndex(
                (name) => storyIdForName(name) === storyOptionId,
              );
              const targetIndex = serverStoryNames.findIndex(
                (name) => storyIdForName(name) === targetStoryOptionId,
              );
              if (storyIndex >= 0 && targetIndex >= 0) {
                [serverStoryNames[storyIndex], serverStoryNames[targetIndex]] =
                  [serverStoryNames[targetIndex], serverStoryNames[storyIndex]];
              }
            }
            if (url === '/api/renamestory') {
              const storyIndex = serverStoryNames.findIndex(
                (name) =>
                  storyIdForName(name) === String(requestBody.storyOptionId),
              );
              if (storyIndex >= 0) {
                serverStoryNames[storyIndex] = String(requestBody.newName);
              }
            }
          },
        });
      });
    }
    return { ok: true, status: 200, json: async () => ({}) } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  const renderStories = async (): Promise<ReturnType<typeof render>> => {
    window.history.replaceState({}, '', '/projects/demo/stories?k=token');
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        view.getByRole('button', { name: 'Sort by color' }),
      ).toBeInTheDocument();
    });
    return view;
  };

  return { fetchMock, postResponses, renderStories };
};

const storyRow = (container: HTMLElement, name: string): HTMLElement => {
  const row = Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).find(
    (element) =>
      element.querySelector('.console-storytag')?.textContent === name,
  );
  if (row === undefined) throw new Error(`story row not found: ${name}`);
  return row;
};

const visibleStoryNames = (container: HTMLElement): string[] =>
  Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).map((row) => row.querySelector('.console-storytag')?.textContent ?? '');

const moveDown = (container: HTMLElement, name: string): void => {
  fireEvent.click(
    within(storyRow(container, name)).getByRole('button', {
      name: 'Move down',
    }),
  );
};

const moveUp = (container: HTMLElement, name: string): void => {
  fireEvent.click(
    within(storyRow(container, name)).getByRole('button', { name: 'Move up' }),
  );
};

const waitForMoveDownEnabled = async (
  container: HTMLElement,
  name: string,
): Promise<void> => {
  await waitFor(() =>
    expect(
      within(storyRow(container, name)).getByRole('button', {
        name: 'Move down',
      }),
    ).toBeEnabled(),
  );
};

const waitForMoveUpEnabled = async (
  container: HTMLElement,
  name: string,
): Promise<void> => {
  await waitFor(() =>
    expect(
      within(storyRow(container, name)).getByRole('button', {
        name: 'Move up',
      }),
    ).toBeEnabled(),
  );
};

const rename = (container: HTMLElement, from: string, to: string): void => {
  fireEvent.click(
    within(storyRow(container, from)).getByRole('button', {
      name: 'More options',
    }),
  );
  fireEvent.click(
    within(container.ownerDocument.body).getByRole('menuitem', {
      name: 'Rename',
    }),
  );
  const dialog = within(container.ownerDocument.body).getByRole('dialog', {
    name: 'Rename story',
  });
  fireEvent.change(
    dialog.querySelector('.console-modal-input') as HTMLInputElement,
    {
      target: { value: to },
    },
  );
  fireEvent.click(within(dialog).getByRole('button', { name: 'Rename' }));
};

const postCount = (fetchMock: jest.Mock): number =>
  fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
  ).length;

const postRequestBodies = (fetchMock: jest.Mock): Record<string, unknown>[] =>
  fetchMock.mock.calls
    .filter(([, init]) => (init as RequestInit | undefined)?.method === 'POST')
    .map(
      ([, init]) =>
        JSON.parse(String((init as RequestInit).body)) as Record<
          string,
          unknown
        >,
    );

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

const startQueuedWrites = async (fetchMock: jest.Mock): Promise<void> => {
  await settlePersistence();
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    await Promise.resolve();
    await Promise.resolve();
  });
  await waitFor(() => expect(postCount(fetchMock)).toBe(1));
};

const advanceNextQueuedWriteWindow = async (): Promise<void> => {
  await settlePersistence();
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    await Promise.resolve();
    await Promise.resolve();
  });
  await settlePersistence();
};

const resolveSuccess = async (
  response: DeferredResponse,
  names: string[] | null,
): Promise<void> => {
  response.applySuccess();
  response.resolve({
    ok: true,
    status: 200,
    json: async () =>
      names === null
        ? {}
        : {
            stories: names.map((name) => ({
              id: storyIdForName(name),
              name,
              color: 'BLUE',
            })),
          },
  } as Response);
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    await Promise.resolve();
  });
};

const waitForPostCount = async (
  fetchMock: jest.Mock,
  expectedCount: number,
): Promise<void> => {
  for (let second = 0; second < 120; second += 1) {
    if (postCount(fetchMock) >= expectedCount) return;
    await act(async () => {
      jest.advanceTimersByTime(1000);
      await Promise.resolve();
    });
    await settlePersistence();
  }
  throw new Error(`Expected ${expectedCount} POST requests`);
};

const resolveFailure = async (response: DeferredResponse): Promise<void> => {
  response.resolve({
    ok: false,
    status: 404,
    json: async () => ({ error: 'story write failed' }),
  } as Response);
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    await Promise.resolve();
  });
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
  jest.restoreAllMocks();
  sessionStorage.clear();
});

describe('ConsolePage pending story write responses', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
  });

  it('keeps two quick moves when the first response contains only the first move', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    await waitForMoveUpEnabled(view.container, 'Story Gamma');
    moveUp(view.container, 'Story Gamma');
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);

    await startQueuedWrites(fetchMock);
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
    await resolveSuccess(postResponses[1], [
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
  });

  it('batches a move pressed while the earlier reorder is unanswered', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    await startQueuedWrites(fetchMock);
    await waitForMoveUpEnabled(view.container, 'Story Gamma');
    moveUp(view.container, 'Story Gamma');
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
    await waitForMoveDownEnabled(view.container, 'Story Gamma');
    moveDown(view.container, 'Story Gamma');
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);

    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    expect(postRequestBodies(fetchMock)[1]).toMatchObject({
      pjcode: 'demo',
      moves: [
        {
          storyOptionId: 'story-gamma',
          direction: 'up',
          targetStoryOptionId: 'story-alpha',
        },
        {
          storyOptionId: 'story-gamma',
          direction: 'down',
          targetStoryOptionId: 'story-alpha',
        },
      ],
    });
  });

  it('sends an action id with the first single move', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);

    expect(postRequestBodies(fetchMock)[0]).toMatchObject({
      storyOptionId: 'story-alpha',
      direction: 'down',
      actionId: expect.any(String),
    });
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
  });

  it('sends one waiting move in single form', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    moveUp(view.container, 'Story Gamma');
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);

    expect(postRequestBodies(fetchMock)[1]).toMatchObject({
      storyOptionId: 'story-gamma',
      direction: 'up',
      actionId: expect.any(String),
    });
  });

  it('keeps a rename between move batches in request order', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    rename(view.container, 'Story Alpha', 'Story Renamed');
    moveUp(view.container, 'Story Gamma');
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);

    expect(postRequestBodies(fetchMock)[1]).toMatchObject({
      storyOptionId: 'story-gamma',
      direction: 'up',
    });
    expect(postRequestBodies(fetchMock)[0]).toMatchObject({
      storyOptionId: 'story-alpha',
      direction: 'down',
    });
  });

  it('shows a refused move while keeping the other batch move', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    moveUp(view.container, 'Story Gamma');
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    postResponses[1].resolve({
      ok: true,
      status: 200,
      json: async () => ({
        stories: [
          { id: 'story-beta', name: 'Story Beta', color: 'BLUE' },
          { id: 'story-alpha', name: 'Story Alpha', color: 'BLUE' },
          { id: 'story-gamma', name: 'Story Gamma', color: 'BLUE' },
        ],
        moveResults: [
          { actionId: 'unknown', ok: true },
          { actionId: 'unknown', ok: false, error: 'cannot move' },
        ],
      }),
    } as Response);
    await waitFor(() =>
      expect(view.getByText(/^Operation failed:/)).toBeInTheDocument(),
    );
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
  });

  it('returns to the server order after a combined request fails', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    moveUp(view.container, 'Story Gamma');
    await resolveFailure(postResponses[0]);
    await waitForPostCount(fetchMock, 2);
    await resolveFailure(postResponses[1]);

    await waitFor(() =>
      expect(view.getByText(/^Operation failed:/)).toBeInTheDocument(),
    );
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Alpha',
      'Story Beta',
      'Story Gamma',
    ]);
  });

  it('resends a lost move with its original action id', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    const firstActionId = postRequestBodies(fetchMock)[0].actionId;
    await resolveFailure(postResponses[0]);
    await waitFor(() =>
      expect(view.getByRole('button', { name: 'Retry' })).toBeInTheDocument(),
    );
    fireEvent.click(view.getByRole('button', { name: 'Retry' }));
    await waitForPostCount(fetchMock, 2);

    expect(postRequestBodies(fetchMock)[1]).toMatchObject({
      storyOptionId: 'story-alpha',
      direction: 'down',
      actionId: firstActionId,
    });
  });

  it('keeps a move when a following rename is pending and after it succeeds', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    await waitForMoveDownEnabled(view.container, 'Story Alpha');
    rename(view.container, 'Story Alpha', 'Story Renamed');
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Renamed',
      'Story Gamma',
    ]);

    await startQueuedWrites(fetchMock);
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Renamed',
      'Story Gamma',
    ]);
    await resolveSuccess(postResponses[1], [
      'Story Beta',
      'Story Renamed',
      'Story Gamma',
    ]);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Renamed',
      'Story Gamma',
    ]);
  });

  it('keeps the first move and rolls back a failed second move', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    await waitForMoveUpEnabled(view.container, 'Story Gamma');
    moveUp(view.container, 'Story Gamma');

    await startQueuedWrites(fetchMock);
    await advanceNextQueuedWriteWindow();
    await advanceNextQueuedWriteWindow();
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    await resolveFailure(postResponses[1]);
    await waitFor(() =>
      expect(view.getByText(/^Operation failed:/)).toBeInTheDocument(),
    );
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
  });

  it('shows the second successful move and the error when the first move fails', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    await waitForMoveUpEnabled(view.container, 'Story Gamma');
    moveUp(view.container, 'Story Gamma');

    await startQueuedWrites(fetchMock);
    expect(postRequestBodies(fetchMock)[0]).toMatchObject({
      storyOptionId: 'story-alpha',
      direction: 'down',
      targetStoryOptionId: 'story-beta',
    });
    await advanceNextQueuedWriteWindow();
    await advanceNextQueuedWriteWindow();
    await resolveFailure(postResponses[0]);
    await waitForPostCount(fetchMock, 2);
    expect(postRequestBodies(fetchMock)[1]).toMatchObject({
      storyOptionId: 'story-gamma',
      direction: 'up',
      targetStoryOptionId: 'story-alpha',
    });
    await waitFor(() =>
      expect(view.getByText(/^Operation failed:/)).toBeInTheDocument(),
    );
    await resolveSuccess(postResponses[1], [
      'Story Alpha',
      'Story Gamma',
      'Story Beta',
    ]);
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Alpha',
        'Story Gamma',
        'Story Beta',
      ]),
    );
    expect(view.getByText(/^Operation failed:/)).toBeInTheDocument();
  });

  it('keeps the answered change when the response has no story list and another write is pending', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    await waitForMoveUpEnabled(view.container, 'Story Gamma');
    moveUp(view.container, 'Story Gamma');

    await startQueuedWrites(fetchMock);
    await resolveSuccess(postResponses[0], null);
    await waitForPostCount(fetchMock, 2);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
    await resolveSuccess(postResponses[1], [
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
  });
});
