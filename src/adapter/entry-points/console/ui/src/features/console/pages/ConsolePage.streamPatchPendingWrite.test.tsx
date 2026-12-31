import 'fake-indexeddb/auto';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { IDBFactory } from 'fake-indexeddb';
import { forgetInFlightConsoleListRequests } from '../hooks/useConsoleTabData';
import { forgetStoredConsoleListsMemory } from '../lib/consoleStoredListsMemory';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import { ConsolePage } from './ConsolePage';

jest.mock(
  '../logic/unsentCommentSendStorage',
  () => ({ recoverUnsentCommentSends: jest.fn() }),
  { virtual: true },
);

jest.mock('../lib/consoleTimings', () => ({
  ...jest.requireActual<typeof import('../lib/consoleTimings')>(
    '../lib/consoleTimings',
  ),
  CONSOLE_LIST_STREAM_OPEN_DELAY_MS: 0,
}));

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

let revisionBase = 0;
const storyNames = ['Story Alpha', 'Story Beta', 'Story Gamma'];
const storyIds = ['story-alpha', 'story-beta', 'story-gamma'];
const storyIdForName = (name: string): string =>
  storyIds[storyNames.indexOf(name)] ?? storyIds[0];

const storyEntry = (name: string) => ({
  storyName: name,
  storyOptionId: storyIdForName(name),
  color: 'BLUE',
  description: '',
  openItemCount: 0,
  storyViewUrl: null,
});

const listDocument = (names: string[]) => ({
  pjcode: 'demo',
  generatedAt: '2026-12-29T00:00:00.000Z',
  statusOptions: [
    { id: 'status-todo', name: 'Todo by human', color: 'BLUE' },
    { id: 'status-tmux', name: 'In Tmux by human', color: 'BLUE' },
  ],
  agentOptions: [],
  storyOptions: storyNames.map((name) => ({
    id: storyIdForName(name),
    name,
    color: 'BLUE',
  })),
  storyColors: {},
  defaultNameWithOwner: 'demo/repository',
  storyOrder: names.map(storyIdForName),
  timerEndsAt: null,
  timerTotalSeconds: null,
});

const todoItem = (number: number, title: string) => ({
  number,
  title,
  url: `https://github.com/example/repo/issues/${number}`,
  repo: 'example/repo',
  nameWithOwner: 'example/repo',
  projectItemId: `item-${number}`,
  itemId: `item-${number}`,
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story: 'Story Alpha',
  status: 'Todo by human',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-12-29T00:00:00.000Z',
});

const todoListDocument = (items: ReturnType<typeof todoItem>[]) => ({
  ...listDocument([]),
  items,
  stories: [],
});

const todoPatchFrame = (
  items: ReturnType<typeof todoItem>[],
  revision: number,
): string =>
  `id: ${revisionBase + revision}\nevent: patch\ndata: ${JSON.stringify({
    revision: revisionBase + revision,
    mode: 'delta',
    removedTabs: [],
    tabs: {
      'todo-by-human': {
        document: {
          ...todoListDocument([]),
          generatedAt: '2026-12-29T00:00:05.000Z',
        },
        order: items.map((item) => item.projectItemId),
        upserts: items.map((item) => ({
          id: item.projectItemId,
          row: item,
        })),
      },
    },
  })}\n\n`;

const storiesTabFull = (names: string[], revision: number) => ({
  revision: revisionBase + revision,
  mode: 'full',
  removedTabs: [],
  tabs: {
    stories: {
      document: {
        ...listDocument(names),
        stories: names.map((name) => storyEntry(name)),
      },
      upserts: [],
    },
  },
});

const storiesPatchFrame = (
  names: string[],
  revision: number,
  stories: Array<ReturnType<typeof storyEntry>>,
): string =>
  `id: ${revisionBase + revision}\nevent: patch\ndata: ${JSON.stringify({
    revision: revisionBase + revision,
    mode: 'delta',
    removedTabs: [],
    tabs: {
      stories: {
        document: { ...listDocument(names), stories },
        upserts: [],
      },
    },
  })}\n\n`;

const listsFull = () => ({
  revision: revisionBase + 1,
  mode: 'full',
  removedTabs: [],
  tabs: {
    stories: storiesTabFull(storyNames, 1).tabs.stories,
    'todo-by-human': {
      document: todoListDocument([
        todoItem(101, 'Queued reply item'),
        todoItem(102, 'Existing second item'),
      ]),
      order: ['item-101', 'item-102'],
      upserts: [
        todoItem(101, 'Queued reply item'),
        todoItem(102, 'Existing second item'),
      ].map((item) => ({ id: item.projectItemId, row: item })),
    },
  },
});

const createStream = () => {
  const frames: Array<string | null> = [];
  let wake: (() => void) | null = null;
  const notify = (): void => {
    const resume = wake;
    wake = null;
    resume?.();
  };
  const reader = {
    read: async (): Promise<
      { done: true; value: undefined } | { done: false; value: Uint8Array }
    > => {
      while (frames.length === 0) {
        await new Promise<void>((resolve) => {
          wake = resolve;
        });
      }
      const next = frames.shift();
      if (next === null || next === undefined) {
        return { done: true, value: undefined };
      }
      return { done: false, value: new TextEncoder().encode(next) };
    },
    releaseLock: (): void => undefined,
  };
  return {
    response: {
      ok: true,
      status: 200,
      body: { getReader: () => reader },
    } as unknown as Response,
    push: (frame: string): void => {
      frames.push(frame);
      notify();
    },
  };
};

type DeferredResponse = {
  resolve: (response: Response) => void;
  applySuccess: () => void;
};

const openPostResolvers: Array<(response: Response) => void> = [];

const setup = () => {
  const postResponses: DeferredResponse[] = [];
  const responseByActionId = new Map<string, Promise<Response>>();
  const streams: Array<ReturnType<typeof createStream>> = [];
  const fetchMock = jest.fn(async (url: string, init: RequestInit = {}) => {
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['demo'] }),
      } as Response;
    }
    if (url.includes('/lists/stream')) {
      const stream = createStream();
      streams.push(stream);
      return stream.response;
    }
    if (url.endsWith('/list.json')) {
      const isStories = url.includes('/stories/');
      const isTodoByHuman = url.includes('/todo-by-human/');
      return {
        ok: true,
        status: 200,
        json: async () =>
          isStories
            ? {
                ...listDocument(storyNames),
                generatedAt: '2026-12-29T00:00:00.000Z',
                items: [],
                stories: storyNames.map((name) => storyEntry(name)),
              }
            : isTodoByHuman
              ? todoListDocument([
                  todoItem(101, 'Queued reply item'),
                  todoItem(102, 'Existing second item'),
                ])
              : { pjcode: 'demo', stories: [] },
      } as Response;
    }
    if (url.startsWith('/projects/demo/lists')) {
      return {
        ok: true,
        status: 200,
        json: async () => listsFull(),
      } as Response;
    }
    if (init.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { actionId?: unknown };
      const actionId = typeof body.actionId === 'string' ? body.actionId : null;
      const existing =
        actionId === null ? undefined : responseByActionId.get(actionId);
      if (existing !== undefined) return existing;
      const response = new Promise<Response>((resolve) => {
        openPostResolvers.push(resolve);
        postResponses.push({
          resolve,
          applySuccess: () => undefined,
        });
      });
      if (actionId !== null) responseByActionId.set(actionId, response);
      return response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return { fetchMock, postResponses, streams };
};

const storyRow = (container: HTMLElement, name: string): HTMLElement => {
  const row = Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).find(
    (element) =>
      element.querySelector('.console-storytag')?.textContent === name,
  );
  if (row === undefined) throw new Error(`Row not found: ${name}`);
  return row;
};

const visibleStoryNames = (container: HTMLElement): string[] =>
  Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).map((row) => row.querySelector('.console-storytag')?.textContent ?? '');

const postCount = (fetchMock: jest.Mock): number => {
  const actionIds = new Set<string>();
  let withoutActionId = 0;
  fetchMock.mock.calls.forEach(([, init]) => {
    const request = init as RequestInit | undefined;
    if (request?.method !== 'POST') return;
    const body = JSON.parse(String(request.body)) as { actionId?: unknown };
    if (typeof body.actionId === 'string') actionIds.add(body.actionId);
    else withoutActionId += 1;
  });
  return actionIds.size + withoutActionId;
};

const flushTimers = async (): Promise<void> => {
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
};

const renderStories = async (): Promise<ReturnType<typeof render>> => {
  window.history.replaceState({}, '', '/projects/demo/stories?k=token');
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(
      view.getByRole('button', { name: 'Sort by color' }),
    ).toBeInTheDocument();
  });
  await flushTimers();
  return view;
};

const renderTodoByHuman = async (): Promise<ReturnType<typeof render>> => {
  window.history.replaceState({}, '', '/projects/demo/todo-by-human?k=token');
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(view.getByText('Queued reply item')).toBeInTheDocument();
  });
  await flushTimers();
  return view;
};

const todoTabCount = (container: HTMLElement): string | undefined =>
  Array.from(container.querySelectorAll('.console-tab'))
    .find((tab) => tab.textContent?.includes('Todo'))
    ?.textContent?.match(/\d+/)?.[0];

describe('ConsolePage stream patch frames and a pending story move', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    revisionBase += 100;
    localStorage.clear();
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
    forgetStoredConsoleListsMemory();
  });

  afterEach(async () => {
    await act(async () => {
      for (const resolve of openPostResolvers.splice(0)) {
        resolve({
          ok: true,
          status: 200,
          json: async () => ({}),
        } as Response);
      }
    });
    cleanup();
    jest.useRealTimers();
  });

  it('does not undo a queued move when a stream patch carries the older server order', async () => {
    const { fetchMock, streams } = setup();
    const view = await renderStories();
    await waitFor(() => expect(streams.length).toBeGreaterThan(0));

    fireEvent.click(
      within(storyRow(view.container, 'Story Alpha')).getByRole('button', {
        name: 'Move down',
      }),
    );
    await flushTimers();
    await waitFor(() => expect(postCount(fetchMock)).toBe(1));
    expect(visibleStoryNames(view.container)).toEqual([
      'Story Beta',
      'Story Alpha',
      'Story Gamma',
    ]);

    await act(async () => {
      streams.at(-1)?.push(
        storiesPatchFrame(storyNames, 2, [
          storyEntry('Story Alpha'),
          storyEntry('Story Beta'),
          {
            ...storyEntry('Story Gamma'),
            storyName: 'Story Gamma Renamed',
          },
        ]),
      );
      await Promise.resolve();
    });
    await flushTimers();

    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toEqual([
        'Story Beta',
        'Story Alpha',
        'Story Gamma Renamed',
      ]),
    );
  });

  it('shows a story once when the stream delivers it while its creation is still pending', async () => {
    const { fetchMock, streams } = setup();
    const view = await renderStories();
    await waitFor(() => expect(streams.length).toBeGreaterThan(0));

    fireEvent.click(view.getByRole('button', { name: 'Add story' }));
    const dialog = view.getByRole('dialog', { name: 'Add story' });
    const input = dialog.querySelector('.console-modal-input');
    if (input === null) throw new Error('Story name input not found');
    fireEvent.change(input, { target: { value: 'Story Delta' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }));
    await flushTimers();
    await waitFor(() => expect(postCount(fetchMock)).toBe(1));

    await act(async () => {
      streams.at(-1)?.push(
        storiesPatchFrame([...storyNames], 2, [
          storyEntry('Story Alpha'),
          storyEntry('Story Beta'),
          { ...storyEntry('Story Gamma'), storyName: 'Story Gamma Renamed' },
          {
            ...storyEntry('Story Alpha'),
            storyName: 'Story Delta',
            storyOptionId: 'story-delta',
          },
        ]),
      );
      await Promise.resolve();
    });
    await flushTimers();

    await waitFor(() =>
      expect(visibleStoryNames(view.container)).toContain(
        'Story Gamma Renamed',
      ),
    );
    expect(
      visibleStoryNames(view.container).filter(
        (name) => name === 'Story Delta',
      ),
    ).toHaveLength(1);
  });

  it('keeps a typed reply when a stream patch adds another item', async () => {
    const { streams } = setup();
    const view = await renderTodoByHuman();
    await waitFor(() => expect(streams.length).toBeGreaterThan(0));
    expect(streams).toHaveLength(1);

    await waitFor(() =>
      expect(view.getByText('Queued reply item')).toBeInTheDocument(),
    );
    fireEvent.click(view.getByText('Queued reply item'));
    const commentBox = await view.findByPlaceholderText('Leave a comment…');
    fireEvent.change(commentBox, {
      target: { value: 'Reply still in progress' },
    });

    await act(async () => {
      streams
        .at(-1)
        ?.push(
          todoPatchFrame(
            [
              todoItem(101, 'Queued reply item'),
              todoItem(102, 'Existing second item'),
              todoItem(103, 'Patch-added item'),
            ],
            2,
          ),
        );
      await Promise.resolve();
    });
    await flushTimers();

    await waitFor(() => expect(todoTabCount(view.container)).toBe('3'));
    expect(view.getByPlaceholderText('Leave a comment…')).toHaveValue(
      'Reply still in progress',
    );
  });

  it('keeps a queued status change when a stream patch carries the old item state', async () => {
    const { fetchMock, streams } = setup();
    const view = await renderTodoByHuman();
    await waitFor(() => expect(streams.length).toBeGreaterThan(0));
    expect(streams).toHaveLength(1);

    await waitFor(() =>
      expect(view.getByText('Queued reply item')).toBeInTheDocument(),
    );
    fireEvent.click(view.getByText('Queued reply item'));
    await view.findByPlaceholderText('Leave a comment…');
    fireEvent.click(
      await view.findByRole('button', { name: 'In Tmux by human' }),
    );
    await flushTimers();
    await waitFor(() => expect(postCount(fetchMock)).toBe(1));
    expect(view.queryByText('Queued reply item')).toBeNull();

    await act(async () => {
      streams[0].push(
        todoPatchFrame(
          [
            todoItem(101, 'Queued reply item'),
            todoItem(102, 'Existing second item'),
            todoItem(103, 'Visible patch item'),
          ],
          2,
        ),
      );
      await Promise.resolve();
    });
    await flushTimers();

    await waitFor(() => expect(todoTabCount(view.container)).toBe('2'));
    expect(view.queryByText('Queued reply item')).toBeNull();
  });
});
