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
  statusOptions: [{ id: 'status-todo', name: 'Todo by human', color: 'BLUE' }],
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

const storiesTabFull = (names: string[], revision: number) => ({
  revision,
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
  `id: ${revision}\nevent: patch\ndata: ${JSON.stringify({
    revision,
    mode: 'delta',
    removedTabs: [],
    tabs: {
      stories: {
        document: { ...listDocument(names), stories },
        upserts: [],
      },
    },
  })}\n\n`;

/** A stream the test controls: frames pushed by the test are read by the page as they arrive. */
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

const setup = () => {
  const postResponses: DeferredResponse[] = [];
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
            : { pjcode: 'demo', stories: [] },
      } as Response;
    }
    if (url.startsWith('/projects/demo/lists')) {
      return {
        ok: true,
        status: 200,
        json: async () => storiesTabFull(storyNames, 1),
      } as Response;
    }
    if (init.method === 'POST') {
      return new Promise<Response>((resolve) => {
        postResponses.push({
          resolve,
          applySuccess: () => undefined,
        });
      });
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

const postCount = (fetchMock: jest.Mock): number =>
  fetchMock.mock.calls.filter(
    ([, init]) => (init as RequestInit | undefined)?.method === 'POST',
  ).length;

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

describe('ConsolePage stream patch frames and a pending story move', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    localStorage.clear();
    globalThis.indexedDB = new IDBFactory();
    forgetInFlightConsoleListRequests();
  });

  afterEach(() => {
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
      streams[0].push(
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
});
