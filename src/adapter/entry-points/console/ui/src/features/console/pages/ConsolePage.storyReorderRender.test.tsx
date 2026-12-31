import { setImmediate as realSetImmediate } from 'node:timers';
import {
  act,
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
import { sharedConsoleImagePrefetcher } from '../lib/consoleImagePrefetch';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
import * as colors from '../logic/colors';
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

const storyNames = Array.from(
  { length: 20 },
  (_, index) => `Story ${String(index + 1).padStart(2, '0')}`,
);
const storyIds = storyNames.map((_, index) => `story-${index + 1}`);
const middleStoryName = storyNames[10];
const storyIdForName = (name: string): string => {
  const index = storyNames.indexOf(name);
  if (index < 0) throw new Error(`Unknown story: ${name}`);
  return storyIds[index];
};

const middleStoryTask = {
  number: 1,
  title: 'Middle story task',
  url: 'https://github.com/demo/repository/issues/1',
  repo: 'demo/repository',
  nameWithOwner: 'demo/repository',
  projectItemId: 'item-1',
  itemId: 'item-1',
  isPr: false,
  story: middleStoryName,
  status: 'Todo by human',
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt: '2026-06-19T00:00:00.000Z',
  relatedOpenPullRequestUrls: [],
  isClosed: false,
};

const storyEntry = (name: string) => ({
  storyName: name,
  storyOptionId: storyIdForName(name),
  color: 'BLUE',
  description: '',
  openItemCount: name === middleStoryName ? 1 : 0,
  storyViewUrl: null,
  items: name === middleStoryName ? [middleStoryTask] : [],
});

const storiesPayload = (names: string[] = storyNames) => ({
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 'status-todo', name: 'Todo by human', color: 'BLUE' }],
  agentOptions: [],
  storyOptions: storyNames.map((name) => ({
    id: storyIdForName(name),
    name,
    color: 'BLUE',
  })),
  storyColors: {},
  defaultNameWithOwner: 'demo/repository',
  storyOrder: [],
  stories: names.map(storyEntry),
});

type DeferredResponse = {
  resolve: (response: Response) => void;
  reject: (error: Error) => void;
};

type ConsolePageSetup = {
  fetchMock: jest.Mock;
  postResponses: DeferredResponse[];
  renderPage: () => Promise<ReturnType<typeof render>>;
};

const setup = (): ConsolePageSetup => {
  const postResponses: DeferredResponse[] = [];
  const fetchMock = jest.fn((url: string, init: RequestInit = {}) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () =>
          listMatch[1] === 'stories'
            ? storiesPayload()
            : { pjcode: 'demo', stories: [] },
      } as Response);
    }
    if (url === '/api/projects') {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: async () => ({ pjcodes: ['demo'] }),
      } as Response);
    }
    if (init.method === 'POST') {
      return new Promise<Response>((resolve, reject) => {
        postResponses.push({ resolve, reject });
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({}),
    } as Response);
  });
  global.fetch = fetchMock as unknown as typeof fetch;

  return {
    fetchMock,
    postResponses,
    renderPage: async () => {
      window.history.replaceState({}, '', '/projects/demo/stories?k=token');
      const view = render(<ConsolePage />);
      await waitFor(() =>
        expect(
          view.getByRole('button', { name: 'Sort by color' }),
        ).toBeInTheDocument(),
      );
      await act(async () => {
        jest.advanceTimersByTime(100);
      });
      await waitFor(() =>
        expect(visibleStoryNames(view.container)).toEqual(storyNames),
      );
      return view;
    },
  };
};

const storyRow = (container: HTMLElement, name: string): HTMLElement => {
  const row = Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).find(
    (element) =>
      element.querySelector('.console-storytag')?.textContent === name,
  );
  if (row === undefined) throw new Error(`Story row not found: ${name}`);
  return row;
};

const visibleStoryNames = (container: HTMLElement): string[] =>
  Array.from(
    container.querySelectorAll<HTMLElement>('li.console-story-list-row'),
  ).map((row) => row.querySelector('.console-storytag')?.textContent ?? '');

const moveStory = (
  container: HTMLElement,
  name: string,
  direction: 'up' | 'down',
): void => {
  fireEvent.click(
    within(storyRow(container, name)).getByRole('button', {
      name: direction === 'up' ? 'Move up' : 'Move down',
    }),
  );
};

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => realSetImmediate(resolve));
  }
};

const startQueuedWrite = async (fetchMock: jest.Mock): Promise<void> => {
  await settlePersistence();
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    await Promise.resolve();
    await Promise.resolve();
  });
  await waitFor(() =>
    expect(
      fetchMock.mock.calls.filter(
        ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
      ),
    ).toHaveLength(1),
  );
};

const resolveWrite = async (
  response: DeferredResponse,
  writtenNames: string[],
): Promise<void> => {
  response.resolve({
    ok: true,
    status: 200,
    json: async () => ({
      ok: true,
      stories: writtenNames.map((name) => ({
        id: storyIdForName(name),
        name,
        color: 'BLUE',
      })),
    }),
  } as Response);
  await act(async () => {
    jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  });
};

const expectedOrderAfter = (direction: 'up' | 'down'): string[] => {
  const names = [...storyNames];
  const index = names.indexOf(middleStoryName);
  const targetIndex = direction === 'up' ? index - 1 : index + 1;
  [names[index], names[targetIndex]] = [names[targetIndex], names[index]];
  return names;
};

afterEach(async () => {
  jest.restoreAllMocks();
  jest.clearAllTimers();
  jest.useRealTimers();
  await whenPersistedWritesSettled();
  releasePersistedConsoleActions(
    loadPersistedConsoleActions().map((action) => action.id),
  );
  await replacePersistedConsoleActionsForStory([]);
  await whenPersistedWritesSettled();
  sessionStorage.clear();
});

describe('ConsolePage story reorder rendering', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
  });

  it.each([
    { direction: 'down' as const, button: 'Move down' },
    { direction: 'up' as const, button: 'Move up' },
  ])(
    're-renders only moved rows when the middle story moves $direction',
    async ({ direction, button }) => {
      const colorFromEnumSpy = jest.spyOn(colors, 'colorFromEnum');
      const { fetchMock, postResponses, renderPage } = setup();
      const view = await renderPage();

      expect(
        within(storyRow(view.container, middleStoryName)).getByRole('button', {
          name: button,
        }),
      ).toBeEnabled();
      colorFromEnumSpy.mockClear();
      moveStory(view.container, middleStoryName, direction);

      await waitFor(() =>
        expect(visibleStoryNames(view.container)).toEqual(
          expectedOrderAfter(direction),
        ),
      );
      expect(colorFromEnumSpy.mock.calls.length).toBeLessThanOrEqual(4);

      colorFromEnumSpy.mockClear();
      await startQueuedWrite(fetchMock);
      expect(postResponses).toHaveLength(1);
      await resolveWrite(postResponses[0], expectedOrderAfter(direction));
      expect(colorFromEnumSpy.mock.calls.length).toBeLessThanOrEqual(4);
      expect(visibleStoryNames(view.container)).toEqual(
        expectedOrderAfter(direction),
      );
    },
  );

  it('keeps first and last move buttons disabled after consecutive moves', async () => {
    const { renderPage } = setup();
    const view = await renderPage();
    moveStory(view.container, middleStoryName, 'down');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)[11]).toBe(middleStoryName),
    );
    await waitFor(() =>
      expect(
        within(storyRow(view.container, middleStoryName)).getByRole('button', {
          name: 'Move down',
        }),
      ).toBeEnabled(),
    );
    moveStory(view.container, middleStoryName, 'down');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)[12]).toBe(middleStoryName),
    );
    await waitFor(() =>
      expect(
        within(storyRow(view.container, middleStoryName)).getByRole('button', {
          name: 'Move down',
        }),
      ).toBeEnabled(),
    );
    expect(
      within(storyRow(view.container, storyNames[0])).getByRole('button', {
        name: 'Move up',
      }),
    ).toBeDisabled();
    expect(
      within(storyRow(view.container, storyNames[19])).getByRole('button', {
        name: 'Move down',
      }),
    ).toBeDisabled();
    expect(
      within(storyRow(view.container, middleStoryName)).getByRole('button', {
        name: 'Move up',
      }),
    ).toBeEnabled();
    expect(
      within(storyRow(view.container, middleStoryName)).getByRole('button', {
        name: 'Move down',
      }),
    ).toBeEnabled();
  });

  it('keeps expanded task data and actions attached after a move', async () => {
    const { renderPage } = setup();
    const view = await renderPage();
    const row = storyRow(view.container, middleStoryName);
    fireEvent.click(within(row).getByRole('button', { name: 'Show tasks' }));
    expect(within(row).getByText('Middle story task')).toBeInTheDocument();
    moveStory(view.container, middleStoryName, 'down');
    await waitFor(() =>
      expect(visibleStoryNames(view.container)[11]).toBe(middleStoryName),
    );
    const movedRow = storyRow(view.container, middleStoryName);
    expect(
      within(movedRow).getByRole('button', { name: 'Hide tasks' }),
    ).toBeInTheDocument();
    expect(
      within(movedRow).getByRole('button', { name: 'Middle story task' }),
    ).toBeEnabled();
  });

  it('does not protect board images again after a story move with unchanged board data', async () => {
    const protectItemsSpy = jest
      .spyOn(sharedConsoleImagePrefetcher, 'protectItems')
      .mockImplementation(() => undefined);
    const { renderPage } = setup();
    const view = await renderPage();
    protectItemsSpy.mockClear();

    moveStory(view.container, middleStoryName, 'down');

    await waitFor(() =>
      expect(visibleStoryNames(view.container)[11]).toBe(middleStoryName),
    );
    expect(protectItemsSpy).not.toHaveBeenCalled();
  });

  it('does not protect board images again after Hide archived changes with unchanged board data', async () => {
    const protectItemsSpy = jest
      .spyOn(sharedConsoleImagePrefetcher, 'protectItems')
      .mockImplementation(() => undefined);
    const { renderPage } = setup();
    const view = await renderPage();
    protectItemsSpy.mockClear();

    const hideArchivedSwitch = view.getByRole('switch', {
      name: 'Hide archived',
    });
    expect(hideArchivedSwitch).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(hideArchivedSwitch);

    await waitFor(() =>
      expect(hideArchivedSwitch).toHaveAttribute('aria-checked', 'false'),
    );
    expect(protectItemsSpy).not.toHaveBeenCalled();
  });
});
