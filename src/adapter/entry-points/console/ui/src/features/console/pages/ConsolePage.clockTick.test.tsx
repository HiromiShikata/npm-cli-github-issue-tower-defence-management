import { act, render } from '@testing-library/react';
import * as createdTaskUrlsHook from '../hooks/useConsoleCreatedTaskUrls';
import { formatRelativeTime } from '../logic/relativeTime';
import { ConsolePage } from './ConsolePage';

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

jest.mock('../lib/attachmentBlobStore', () => ({
  attachmentBlobStore: {
    putAttachments: jest.fn(),
    loadAttachments: jest.fn(),
    deleteAttachments: jest.fn(),
  },
}));

const START_TIME = new Date('2026-06-19T12:00:00.000Z').getTime();
const CREATED_AT = '2026-06-19T11:59:16.000Z';
const LIST_PATH = '/projects/acme/lists';

const listPayload = {
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions: [],
  storyOptions: [],
  storyColors: {},
  stories: [],
  items: [
    {
      number: 851,
      title: 'Clock tick task',
      url: 'https://github.com/o/r/issues/851',
      repo: 'o/r',
      nameWithOwner: 'o/r',
      projectItemId: 'PVTI_1',
      itemId: 'PVTI_1',
      isPr: false,
      relatedOpenPullRequestUrls: [],
      story: '',
      status: 'Awaiting Workspace',
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      dependedIssueUrls: [],
      labels: [],
      createdAt: CREATED_AT,
    },
  ],
  defaultNameWithOwner: 'o/r',
  tab: 'todo-by-human',
};

const projectsPayload = {
  pjcodes: ['acme'],
  fleetTaskCreateUrl: 'https://github.com/example/fleet/issues/new',
  workflowStoryEntries: [],
  workflowAgentOptions: [],
};

const installFetch = (): void => {
  const fetchMock = jest.fn(async (input: RequestInfo | URL) => {
    const url =
      typeof input === 'string'
        ? input
        : typeof input === 'object' && 'url' in input
          ? String(input.url)
          : input.toString();
    if (url.endsWith(LIST_PATH)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          revision: 1,
          tabs: { 'todo-by-human': listPayload.items },
        }),
      } as Response;
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => projectsPayload,
      } as Response;
    }
    if (url.startsWith('/api/comments')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({ comments: [] }),
      } as Response;
    }
    return {
      ok: true,
      status: 200,
      json: async () => ({ body: '# body' }),
    } as Response;
  });
  global.fetch = fetchMock as unknown as typeof fetch;
};

describe('ConsolePage clock tick', () => {
  const realUseConsoleCreatedTaskUrls =
    createdTaskUrlsHook.useConsoleCreatedTaskUrls;

  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'visible',
    });
    jest.useFakeTimers({ now: START_TIME });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('keeps the page render count stable while updating its list time label', async () => {
    installFetch();
    const pageRenderProxy = jest
      .spyOn(createdTaskUrlsHook, 'useConsoleCreatedTaskUrls')
      .mockImplementation(realUseConsoleCreatedTaskUrls);

    const { container } = render(<ConsolePage />);
    await act(async () => {
      for (let round = 0; round < 10; round += 1) {
        await Promise.resolve();
      }
    });
    const timeLabel = container.querySelector('.console-item-createdat');
    expect(timeLabel).not.toBeNull();
    expect(timeLabel).toHaveTextContent(
      formatRelativeTime(CREATED_AT, Date.now()),
    );

    const renderCountAfterMount = pageRenderProxy.mock.calls.length;
    expect(renderCountAfterMount).toBeGreaterThan(0);

    await act(async () => {
      jest.advanceTimersByTime(1000);
    });

    expect(pageRenderProxy).toHaveBeenCalledTimes(renderCountAfterMount);
    expect(timeLabel).toHaveTextContent(
      formatRelativeTime(CREATED_AT, Date.now()),
    );
    expect(timeLabel).toHaveTextContent('1 minute ago');
  });
});
