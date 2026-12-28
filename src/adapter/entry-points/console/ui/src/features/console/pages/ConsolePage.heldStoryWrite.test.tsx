import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import type { ConsoleQueuedAction } from '../hooks/useConsoleActionQueue';
import type { ConsolePage as ConsolePageComponent } from './ConsolePage';

const deliveredListeners = new Set<(action: { id: string }) => void>();
const queuedActions: ConsoleQueuedAction[] = [];

jest.mock('../hooks/consoleActionDelivery', () => {
  const actual = jest.requireActual('../hooks/consoleActionDelivery');
  return {
    ...actual,
    subscribeConsoleActionDelivered: (
      listener: (action: { id: string }) => void,
    ) => {
      deliveredListeners.add(listener);
      return () => deliveredListeners.delete(listener);
    },
  };
});

jest.mock('../hooks/useConsoleActionQueue', () => {
  const actual = jest.requireActual('../hooks/useConsoleActionQueue');
  return {
    ...actual,
    useConsoleActionQueue: () => ({
      consoleOnline: true,
      consoleQueuedSubmits: [],
      consoleFailedSubmits: [],
      consoleFlushProgress: null,
      consoleNextCheckAt: null,
      pending: [],
      error: [],
      enqueue: (action: ConsoleQueuedAction) => queuedActions.push(action),
      enqueueSequence: jest.fn(),
      undo: jest.fn(),
      showError: jest.fn(),
      persistFailedSubmit: jest.fn(),
      reportNetworkUnavailable: jest.fn(),
      retryFailedSubmit: jest.fn(),
      retryAllFailedSubmits: jest.fn(),
      discardSubmit: jest.fn(),
      dismiss: jest.fn(),
      dismissError: jest.fn(),
    }),
  };
});

const { ConsolePage } = require('./ConsolePage') as {
  ConsolePage: typeof ConsolePageComponent;
};

const listSnapshot = (story: {
  storyName: string;
  storyOptionId: string;
  description?: string;
}) => ({
  pjcode: 'acme',
  generatedAt: '2026-12-28T00:00:00.000Z',
  statusOptions: [],
  agentOptions: [],
  storyOptions: [
    { id: story.storyOptionId, name: story.storyName, color: 'BLUE' },
  ],
  storyColors: { [story.storyName]: { color: 'BLUE' } },
  stories: [{ ...story, color: 'BLUE', openItemCount: 1, storyViewUrl: null }],
  items: [],
  defaultNameWithOwner: 'o/r',
  storyOrder: [story.storyOptionId],
  timerEndsAt: null,
  timerTotalSeconds: null,
});

const serverStory = {
  storyName: 'Server-confirmed story',
  storyOptionId: 'st1',
  color: 'BLUE',
  description: 'server-confirmed description',
  openItemCount: 1,
  storyViewUrl: null,
};

const response = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as Response;

const installFetch = (server = serverStory): void => {
  global.fetch = jest.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url === '/api/projects') return response({ pjcodes: ['acme'] });
      if (url.endsWith('/list.json')) return response(listSnapshot(server));
      if (url.startsWith('/projects/acme/lists')) {
        const snapshot = listSnapshot(server);
        const { stories: _stories, items: _items, ...document } = snapshot;
        return response({
          revision: 1,
          mode: 'full',
          removedTabs: [],
          tabs: {
            stories: {
              document,
              order: snapshot.stories.map((story) => story.storyOptionId),
              upserts: snapshot.stories.map((story) => ({
                id: story.storyOptionId,
                row: story,
              })),
            },
          },
        });
      }
      if (url === '/api/renamestory') {
        const body = JSON.parse(String(init?.body)) as { newName: string };
        return response({ stories: [{ ...server, name: body.newName }] });
      }
      if (url === '/api/storydescription') {
        return response([{ id: 'st1', name: server.storyName, color: 'BLUE' }]);
      }
      if (url === '/api/addstory') return response({ stories: [server] });
      return response({});
    },
  ) as unknown as typeof fetch;
};

const flush = async (): Promise<void> => {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
};

const renderStories = async (
  story = {
    storyName: 'Original story',
    storyOptionId: 'st1',
    description: 'Original description',
  },
): Promise<ReturnType<typeof render>> => {
  installFetch({
    ...serverStory,
    storyName: story.storyName,
    storyOptionId: story.storyOptionId,
    description: story.description,
  });
  window.history.replaceState({}, '', '/projects/acme/stories');
  const view = render(<ConsolePage />);
  await waitFor(() =>
    expect(view.getByText(story.storyName)).toBeInTheDocument(),
  );
  return view;
};

const submitRename = (view: ReturnType<typeof render>, name: string): void => {
  fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
  fireEvent.click(view.getByRole('menuitem', { name: 'Rename' }));
  fireEvent.change(view.getByPlaceholderText('Story name'), {
    target: { value: name },
  });
  fireEvent.click(view.getByRole('button', { name: 'Rename' }));
};

const submitDescription = (
  view: ReturnType<typeof render>,
  description: string,
): void => {
  fireEvent.click(view.getAllByRole('button', { name: 'More options' })[0]);
  fireEvent.click(view.getByRole('menuitem', { name: 'Edit description' }));
  fireEvent.change(view.getByPlaceholderText('Story description'), {
    target: { value: description },
  });
  fireEvent.click(view.getByRole('button', { name: 'Save' }));
};

const submitAdd = (view: ReturnType<typeof render>, name: string): void => {
  fireEvent.click(view.getByRole('button', { name: 'Add story' }));
  fireEvent.change(view.getByPlaceholderText('Story name'), {
    target: { value: name },
  });
  fireEvent.click(view.getByRole('button', { name: 'Create' }));
};

describe('ConsolePage held story writes', () => {
  beforeEach(() => {
    queuedActions.length = 0;
    deliveredListeners.clear();
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    cleanup();
    jest.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('AC1 held visible: add, rename, and description writes keep their optimistic story content visible after a network failure', async () => {
    const cases = [
      {
        name: 'rename',
        submit: (view: ReturnType<typeof render>) =>
          submitRename(view, 'Offline renamed story'),
        expected: 'Offline renamed story',
      },
      {
        name: 'description',
        submit: (view: ReturnType<typeof render>) =>
          submitDescription(view, 'Offline story description'),
        expected: 'Offline story description',
      },
      {
        name: 'add',
        submit: (view: ReturnType<typeof render>) =>
          submitAdd(view, 'Offline added story'),
        expected: 'Offline added story',
      },
    ];
    for (const testCase of cases) {
      queuedActions.length = 0;
      const view = await renderStories();
      try {
        testCase.submit(view);
        const action = queuedActions.at(-1);
        if (action?.commitWithActionId === undefined)
          throw new Error('story action was not queued');
        const commitWithActionId = action.commitWithActionId;
        global.fetch = jest.fn(async () => {
          throw new TypeError('offline');
        }) as unknown as typeof fetch;
        await act(async () => {
          await expect(
            commitWithActionId(0, String(action.offline?.[0]?.id)),
          ).rejects.toThrow('offline');
        });
        expect(view.getByText(testCase.expected)).toBeInTheDocument();
      } finally {
        view.unmount();
      }
    }
  });

  it('AC2 delivered -> server truth: delivery removes the optimistic entry and refreshes the story list', async () => {
    const view = await renderStories();
    submitRename(view, 'Optimistic story name');
    const action = queuedActions.at(-1);
    if (action?.offline?.[0]?.id === undefined)
      throw new Error('story action was not queued');
    expect(view.getByText('Optimistic story name')).toBeInTheDocument();
    installFetch(serverStory);
    await act(async () => {
      for (const listener of deliveredListeners)
        listener({ id: String(action.offline?.[0]?.id) });
      await flush();
    });
    await waitFor(() => {
      expect(view.getByText('Server-confirmed story')).toBeInTheDocument();
      expect(view.queryByText('Optimistic story name')).toBeNull();
    });
  });

  it('AC3 definitive failure reverts: persisted failure calls revertOptimistic and removes the optimistic story change', async () => {
    const view = await renderStories();
    submitRename(view, 'Definitively failed story');
    const action = queuedActions.at(-1);
    if (action === undefined) throw new Error('story action was not queued');
    expect(view.getByText('Definitively failed story')).toBeInTheDocument();
    expect(action.revertOptimistic).toBeDefined();
    await act(async () => {
      action.revertOptimistic?.();
      await flush();
    });
    expect(view.queryByText('Definitively failed story')).toBeNull();
    expect(view.getByText('Original story')).toBeInTheDocument();
  });

  it('AC4 unchanged live path: a successful online rename stays optimistic until commit resolves, then shows server content', async () => {
    const view = await renderStories();
    submitRename(view, 'Optimistic online story');
    const action = queuedActions.at(-1);
    if (action?.commitWithActionId === undefined)
      throw new Error('story action was not queued');
    expect(view.getByText('Optimistic online story')).toBeInTheDocument();
    let resolveCommit: ((value: Response) => void) | undefined;
    const commit = new Promise<Response>((resolve) => {
      resolveCommit = resolve;
    });
    global.fetch = jest.fn(async (input: RequestInfo | URL) => {
      const url = typeof input === 'string' ? input : input.toString();
      if (url.endsWith('/list.json'))
        return response(listSnapshot(serverStory));
      if (url === '/api/projects') return response({ pjcodes: ['acme'] });
      return commit;
    }) as unknown as typeof fetch;
    const commitPromise = action.commitWithActionId(
      0,
      String(action.offline?.[0]?.id),
    );
    expect(view.getByText('Optimistic online story')).toBeInTheDocument();
    resolveCommit?.(
      response({
        stories: [
          {
            id: 'st1',
            name: 'Server-confirmed story',
            color: 'BLUE',
            description: 'server-confirmed description',
          },
        ],
      }),
    );
    await act(async () => {
      await commit;
      await commitPromise;
      await flush();
    });
    expect(view.getByText('Server-confirmed story')).toBeInTheDocument();
  });
});
