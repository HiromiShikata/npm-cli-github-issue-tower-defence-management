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
  actionId: string;
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
  applySuccess: () => void;
};

const setup = (): {
  fetchMock: jest.Mock;
  postResponses: DeferredResponse[];
  actionStatusResponses: Map<string, Response>;
  setListSnapshot: (names: string[], generatedAt: string) => void;
  renderStories: () => Promise<ReturnType<typeof render>>;
} => {
  const postResponses: DeferredResponse[] = [];
  const actionStatusResponses = new Map<string, Response>();
  const serverStoryNames = [...storyNames];
  let listSnapshot: { names: string[]; generatedAt: string } | null = null;
  const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () =>
          listMatch[1] === 'stories'
            ? {
                ...storiesPayload(listSnapshot?.names ?? serverStoryNames),
                generatedAt:
                  listSnapshot?.generatedAt ?? '2026-06-19T00:00:00.000Z',
              }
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
      if (url === '/api/actionstatus') {
        return (
          actionStatusResponses.get(String(requestBody.actionId)) ??
          ({
            ok: true,
            status: 200,
            json: async () => ({ ok: true, state: 'in_progress' }),
          } as Response)
        );
      }
      return new Promise<Response>((resolve, reject) => {
        postResponses.push({
          actionId: String(requestBody.actionId),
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

  return {
    fetchMock,
    postResponses,
    actionStatusResponses,
    setListSnapshot: (names, generatedAt) => {
      listSnapshot = { names: [...names], generatedAt };
    },
    renderStories,
  };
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
  operationRequestBodies(fetchMock).length;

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

const operationRequestBodies = (
  fetchMock: jest.Mock,
): Record<string, unknown>[] => {
  const actionIds = new Set<string>();
  return postRequestBodies(fetchMock).filter((body) => {
    if (typeof body.storyOptionId !== 'string') return false;
    const actionId = body.actionId;
    if (typeof actionId !== 'string' || actionIds.has(actionId)) return false;
    actionIds.add(actionId);
    return true;
  });
};

const postResponseForActionId = (
  postResponses: DeferredResponse[],
  actionId: unknown,
): DeferredResponse => {
  const response = postResponses.find((entry) => entry.actionId === actionId);
  if (response === undefined) {
    throw new Error(
      `POST response not found for actionId: ${String(actionId)}`,
    );
  }
  return response;
};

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
    if (operationRequestBodies(fetchMock).length >= expectedCount) return;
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

  it('renders one optimistic step and sends the single-move contract', async () => {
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
    expect(postRequestBodies(fetchMock)[0]).toEqual(
      expect.objectContaining({
        pjcode: 'demo',
        storyOptionId: 'story-alpha',
        direction: 'down',
        actionId: expect.any(String),
      }),
    );
    expect(postRequestBodies(fetchMock)[0]).not.toHaveProperty('moves');
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
  });

  it('does not write a move undone before delivery', async () => {
    const { fetchMock, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma',
      ]),
    );
    fireEvent.click(view.getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual(storyNames),
    );
    await settlePersistence();
    expect(
      postRequestBodies(fetchMock).filter(
        (body) => body.storyOptionId === 'story-alpha',
      ),
    ).toHaveLength(0);
  });

  it('accepts another press while the first write is unanswered', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    moveUp(view.container, 'Story Gamma');
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Gamma',
      'Story Alpha',
    ]);
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    expect(operationRequestBodies(fetchMock)[1]).toEqual(
      expect.objectContaining({
        storyOptionId: 'story-gamma',
        direction: 'up',
        actionId: expect.any(String),
      }),
    );
    expect(postRequestBodies(fetchMock)[1]).not.toHaveProperty('moves');
  });

  it('keeps a rename between pending moves without overwriting it', async () => {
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
    await resolveSuccess(
      postResponseForActionId(
        postResponses,
        operationRequestBodies(fetchMock)[1].actionId,
      ),
      ['Story Beta', 'Story Renamed', 'Story Gamma'],
    );
    await waitForPostCount(fetchMock, 3);
    const bodies = postRequestBodies(fetchMock);
    expect(
      bodies.filter((body) => body.storyOptionId === 'story-gamma'),
    ).toHaveLength(1);
    expect(bodies.every((body) => !('moves' in body))).toBe(true);
  });

  it('restores the failed move while retaining a successful move', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    moveUp(view.container, 'Story Gamma');
    await resolveFailure(postResponses[0]);
    await waitForPostCount(fetchMock, 2);
    await resolveSuccess(
      postResponseForActionId(
        postResponses,
        operationRequestBodies(fetchMock)[1].actionId,
      ),
      ['Story Alpha', 'Story Gamma', 'Story Beta'],
    );
    await waitFor(() =>
      expect(view.getByText(/^Operation failed:/)).toBeInTheDocument(),
    );
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Alpha',
      'Story Gamma',
      'Story Beta',
    ]);
  });

  it('resends a lost single move with the same action id', async () => {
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
    await waitFor(() =>
      expect(
        postRequestBodies(fetchMock).filter(
          (body) => body.actionId === firstActionId,
        ),
      ).toHaveLength(2),
    );
    expect(
      postRequestBodies(fetchMock).find(
        (body, index) => index > 0 && body.actionId === firstActionId,
      ),
    ).toEqual(
      expect.objectContaining({
        storyOptionId: 'story-alpha',
        direction: 'down',
        actionId: firstActionId,
      }),
    );
  });

  it('keeps one rendered order step per unanswered press', async () => {
    const { fetchMock, renderStories } = setup();
    const view = await renderStories();
    const orders: string[][] = [visibleStoryNames(view.container)];
    const observer = new MutationObserver(() => {
      const order = visibleStoryNames(view.container);
      if (JSON.stringify(orders.at(-1)) !== JSON.stringify(order))
        orders.push(order);
    });
    observer.observe(view.container, { childList: true, subtree: true });
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    await waitFor(() => expect(orders).toHaveLength(2));
    moveDown(view.container, 'Story Alpha');
    await waitFor(() => expect(orders).toHaveLength(3));
    moveUp(view.container, 'Story Gamma');
    await waitFor(() => expect(orders).toHaveLength(4));
    observer.disconnect();
    expect(orders).toEqual([
      ['Story Alpha', 'Story Beta', 'Story Gamma'],
      ['Story Beta', 'Story Alpha', 'Story Gamma'],
      ['Story Beta', 'Story Gamma', 'Story Alpha'],
      ['Story Gamma', 'Story Beta', 'Story Alpha'],
    ]);
  });

  it('sends three quick moves as separate requests in press order', async () => {
    const { fetchMock, postResponses, renderStories } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    moveDown(view.container, 'Story Alpha');
    moveUp(view.container, 'Story Gamma');

    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    await waitForPostCount(fetchMock, 2);
    await resolveSuccess(
      postResponseForActionId(
        postResponses,
        operationRequestBodies(fetchMock)[1].actionId,
      ),
      ['Story Beta', 'Story Gamma', 'Story Alpha'],
    );
    await waitForPostCount(fetchMock, 3);
    await resolveSuccess(
      postResponseForActionId(
        postResponses,
        operationRequestBodies(fetchMock)[2].actionId,
      ),
      ['Story Gamma', 'Story Beta', 'Story Alpha'],
    );

    expect(
      operationRequestBodies(fetchMock).map(({ storyOptionId, direction }) => ({
        storyOptionId,
        direction,
      })),
    ).toEqual([
      { storyOptionId: 'story-alpha', direction: 'down' },
      { storyOptionId: 'story-alpha', direction: 'down' },
      { storyOptionId: 'story-gamma', direction: 'up' },
    ]);
    expect(
      postRequestBodies(fetchMock).every((body) => !('moves' in body)),
    ).toBe(true);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Gamma',
      'Story Beta',
      'Story Alpha',
    ]);
  });

  it('keeps the optimistic final order when queued reorder responses complete out of order', async () => {
    const { fetchMock, postResponses, actionStatusResponses, renderStories } =
      setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    const firstActionId = postResponses[0].actionId;
    await resolveSuccess(postResponses[0], [
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
    moveDown(view.container, 'Story Alpha');
    await waitForPostCount(fetchMock, 2);
    await waitFor(() =>
      expect(
        operationRequestBodies(fetchMock).filter(
          (body) => body.storyOptionId === 'story-alpha',
        ),
      ).toHaveLength(2),
    );
    const secondActionId = operationRequestBodies(fetchMock)[1]
      .actionId as string;
    expect(secondActionId).not.toBe(firstActionId);
    expect(operationRequestBodies(fetchMock).slice(0, 2)).toEqual([
      expect.objectContaining({
        storyOptionId: 'story-alpha',
        direction: 'down',
        actionId: firstActionId,
      }),
      expect.objectContaining({
        storyOptionId: 'story-alpha',
        direction: 'down',
        actionId: secondActionId,
      }),
    ]);
    postResponses[1].resolve({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: 'in_progress',
        actionId: secondActionId,
      }),
    } as Response);
    postResponses[1].applySuccess();
    actionStatusResponses.set(secondActionId, {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: 'completed',
        result: {
          stories: ['Story Beta', 'Story Gamma', 'Story Alpha'].map((name) => ({
            id: storyIdForName(name),
            name,
            color: 'BLUE',
          })),
        },
      }),
    } as Response);
    await act(async () => {
      jest.advanceTimersByTime(2_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(visibleStoryNames(view.container)).toEqual([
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

  it('keeps the delivered move when a later old-order refresh arrives', async () => {
    const {
      fetchMock,
      postResponses,
      actionStatusResponses,
      renderStories,
      setListSnapshot,
    } = setup();
    const view = await renderStories();
    moveDown(view.container, 'Story Alpha');
    await startQueuedWrites(fetchMock);
    const actionId = postResponses[0].actionId;
    postResponses[0].resolve({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, state: 'in_progress', actionId }),
    } as Response);
    postResponses[0].applySuccess();
    setListSnapshot(storyNames, '2026-06-20T00:00:00.000Z');
    actionStatusResponses.set(actionId, {
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        state: 'completed',
        result: {
          stories: ['Story Beta', 'Story Alpha', 'Story Gamma'].map((name) => ({
            id: storyIdForName(name),
            name,
            color: 'BLUE',
          })),
        },
      }),
    } as Response);
    await act(async () => {
      jest.advanceTimersByTime(2_000);
      await Promise.resolve();
      await Promise.resolve();
    });
    view.unmount();
    const refreshedView = await renderStories();
    expect(visibleStoryNames(refreshedView.container)).toEqual([
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);
  });
});
