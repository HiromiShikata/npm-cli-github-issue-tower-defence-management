import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { ConsolePage } from './ConsolePage';

const syncedAt = '2026-12-19T06:04:00.000Z';

const items = [
  { number: 101, title: 'First owner item', body: 'BODY-OF-FIRST' },
  { number: 102, title: 'Second owner item', body: 'BODY-OF-SECOND' },
];

const itemUrlOf = (number: number): string =>
  `https://github.com/acme/app/issues/${number}`;

const listOf = (tab: string) => ({
  pjcode: 'acme',
  generatedAt: syncedAt,
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions: [],
  storyOptions: [{ id: 'st1', name: 'Console', color: 'BLUE' }],
  storyColors: { Console: { color: 'BLUE' } },
  stories: [],
  items:
    tab === 'todo-by-human'
      ? items.map((item) => ({
          number: item.number,
          title: item.title,
          url: itemUrlOf(item.number),
          repo: 'acme/app',
          nameWithOwner: 'acme/app',
          projectItemId: `PVTI_${item.number}`,
          itemId: `PVTI_${item.number}`,
          isPr: false,
          relatedOpenPullRequestUrls: [],
          story: 'Console',
          status: 'Todo by human',
          nextActionDate: null,
          nextActionHour: null,
          dependedIssueUrls: [],
          labels: [],
          createdAt: '2026-12-18T00:00:00.000Z',
        }))
      : [],
});

const serverFetch = jest.fn(async (url: string) => {
  const syncMatch = url.match(/\/projects\/([^/]+)\/sync\.json/);
  if (syncMatch !== null) {
    const tabs = [
      'todo-by-human',
      'prs',
      'failed-preparation',
      'workflow-blocker',
      'queued',
      'stories',
    ];
    return {
      ok: true,
      status: 200,
      json: async () => ({
        schemaVersion: 1,
        pjcode: syncMatch[1],
        syncedAt,
        revision: 1,
        sinceRevision: null,
        detailProjectItemIds: items.map((item) => `PVTI_${item.number}`),
        lists: Object.fromEntries(tabs.map((tab) => [tab, listOf(tab)])),
        details: items.map((item) => ({
          revision: 1,
          projectItemId: `PVTI_${item.number}`,
          url: itemUrlOf(item.number),
          isPr: false,
          body: item.body,
          commentCount: 1,
          lastCommentId: 1,
          lastCommentUpdatedAt: syncedAt,
          comments: [
            {
              id: 1,
              authorLogin: 'alice',
              body: `COMMENT-OF-${item.number}`,
              createdAt: syncedAt,
              updatedAt: syncedAt,
            },
          ],
          commentsComplete: true,
          relatedOpenPullRequestUrls: [],
        })),
        completeness: { itemCount: items.length, commentsCompleteCount: 2 },
      }),
    };
  }
  const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
  if (listMatch !== null) {
    return { ok: true, status: 200, json: async () => listOf(listMatch[1]) };
  }
  if (url === '/api/projects') {
    return { ok: true, status: 200, json: async () => ({ pjcodes: ['acme'] }) };
  }
  if (url.startsWith('/api/itembody') || url.startsWith('/api/comments')) {
    return {
      ok: false,
      status: 429,
      json: async () => ({ error: 'rate limited' }),
    };
  }
  return { ok: true, status: 200, json: async () => ({}) };
});

describe('an item the device never opened, with the network gone', () => {
  afterEach(() => {
    jest.restoreAllMocks();
    localStorage.clear();
    window.history.replaceState({}, '', '/');
  });

  it('shows its body and its comment from what the device already holds', async () => {
    window.history.replaceState({}, '', '/projects/acme/todo-by-human?k=token');
    global.fetch = serverFetch as unknown as typeof fetch;
    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(view.getByText('Second owner item')).toBeInTheDocument();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    global.fetch = jest.fn(() =>
      Promise.reject(new TypeError('Failed to fetch')),
    ) as unknown as typeof fetch;
    jest.spyOn(window.navigator, 'onLine', 'get').mockReturnValue(false);

    fireEvent.click(view.getByText('Second owner item'));

    await waitFor(() => {
      expect(view.getByText('COMMENT-OF-102')).toBeInTheDocument();
    });
    fireEvent.click(view.getByText('Description'));
    await waitFor(() => {
      expect(view.getByText('BODY-OF-SECOND')).toBeInTheDocument();
    });
    expect(view.queryByText('Not loaded.')).toBeNull();
  });
});
