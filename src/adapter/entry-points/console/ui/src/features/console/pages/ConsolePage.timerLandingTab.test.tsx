import { setImmediate as realSetImmediate } from 'node:timers';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { whenPersistedWritesSettled } from '../hooks/consoleActionDelivery';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { overlayStorageKey } from '../logic/overlay';
import { ConsolePage } from './ConsolePage';

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
  }
};

type FixtureItem = {
  number: number;
  title: string;
  projectItemId: string;
  status: string;
};

type ProjectTabItems = Record<string, Record<string, FixtureItem[]>>;

type ActionableCounts = {
  todoByHumanCounts: Record<string, number>;
  awaitingOwnerCounts: Record<string, number>;
};

const acmeAwaitingOwnerItem: FixtureItem = {
  number: 851,
  title: 'Add serveConsole subcommand',
  projectItemId: 'PVTI_acme_prs',
  status: 'Awaiting Owner',
};

const betaAwaitingOwnerItem: FixtureItem = {
  number: 912,
  title: 'Review release notes generator',
  projectItemId: 'PVTI_beta_prs',
  status: 'Awaiting Owner',
};

const betaTodoByHumanItem: FixtureItem = {
  number: 913,
  title: 'Decide retention period for logs',
  projectItemId: 'PVTI_beta_todo',
  status: 'Todo by human',
};

const snapshotGeneratedAt = '2026-06-19T00:00:00.000Z';

const listPayload = (pjcode: string, tab: string, items: FixtureItem[]) => ({
  pjcode,
  generatedAt: snapshotGeneratedAt,
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions:
    tab === 'prs' ? [{ id: 'ag1', name: 'developer', color: 'GRAY' }] : [],
  storyOptions: [{ id: 'st1', name: 'TDPM Console port', color: 'BLUE' }],
  storyColors: { 'TDPM Console port': { color: 'BLUE' } },
  stories: [
    {
      storyName: 'TDPM Console port',
      storyOptionId: 'st1',
      color: 'BLUE',
      openItemCount: items.length,
      storyViewUrl: null,
    },
  ],
  items: items.map((item) => ({
    number: item.number,
    title: item.title,
    url: `https://github.com/o/r/${tab === 'prs' ? 'pull' : 'issues'}/${item.number}`,
    repo: 'o/r',
    nameWithOwner: 'o/r',
    projectItemId: item.projectItemId,
    itemId: item.projectItemId,
    isPr: tab === 'prs',
    relatedOpenPullRequestUrls: [],
    story: 'TDPM Console port',
    status: item.status,
    agent: tab === 'prs' ? 'developer' : undefined,
    nextActionDate: null,
    nextActionHour: null,
    dependedIssueUrls: [],
    labels: [],
    createdAt: '2026-06-17T00:00:00.000Z',
  })),
});

type HeldListResponse = {
  pjcode: string;
  tab: string;
  release: Promise<void>;
};

const createHarness = (
  projectTabItems: ProjectTabItems,
  actionableCounts: ActionableCounts,
  heldListResponse: HeldListResponse | null = null,
): jest.Mock =>
  jest.fn(async (url: string, init?: { method?: string }) => {
    const syncMatch = url.match(/\/projects\/([^/]+)\/sync\.json/);
    if (syncMatch !== null) {
      const [, pjcode] = syncMatch;
      const projectTabs = projectTabItems[pjcode] ?? {};
      const lists = Object.fromEntries(
        Object.entries(projectTabs).map(([tab, items]) => [
          tab,
          listPayload(pjcode, tab, items),
        ]),
      );
      const details = Object.entries(projectTabs).flatMap(([tab, items]) =>
        items.map((item) => ({
          projectItemId: item.projectItemId,
          url: `https://github.com/o/r/${tab === 'prs' ? 'pull' : 'issues'}/${item.number}`,
          isPr: tab === 'prs',
          body: '# body',
          commentCount: 0,
          lastCommentId: null,
          lastCommentUpdatedAt: null,
          comments: [],
          commentsComplete: true,
          relatedOpenPullRequestUrls: [],
        })),
      );
      return {
        ok: true,
        status: 200,
        json: async () => ({
          schemaVersion: 1,
          pjcode,
          syncedAt: snapshotGeneratedAt,
          lists,
          details,
          completeness: {
            itemCount: details.length,
            commentsCompleteCount: details.length,
          },
        }),
      };
    }
    const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      const [, pjcode, tab] = listMatch;
      if (
        heldListResponse !== null &&
        heldListResponse.pjcode === pjcode &&
        heldListResponse.tab === tab
      ) {
        await heldListResponse.release;
      }
      return {
        ok: true,
        status: 200,
        json: async () =>
          listPayload(pjcode, tab, projectTabItems[pjcode]?.[tab] ?? []),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pjcodes: ['acme', 'beta'],
          actionableCounts,
        }),
      };
    }
    if (init?.method === 'POST') {
      return {
        ok: true,
        status: 200,
        json: async () => ({ body: '# body' }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  }) as unknown as jest.Mock;

const renderTimerModeConsoleAndSwitchProject = async (
  projectTabItems: ProjectTabItems,
  actionableCounts: ActionableCounts,
  heldListResponse: HeldListResponse | null = null,
): Promise<jest.SpyInstance> => {
  window.history.replaceState({}, '', '/projects/acme/prs');
  localStorage.setItem(
    'tdpm-timer-settings',
    JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
  );
  global.fetch = createHarness(
    projectTabItems,
    actionableCounts,
    heldListResponse,
  ) as unknown as typeof fetch;
  await seedConsoleOfflineStore(projectTabItems);
  const pushStateSpy = jest.spyOn(window.history, 'pushState');
  jest.useFakeTimers({ now: 0 });
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(view.getByText(acmeAwaitingOwnerItem.title)).toBeInTheDocument();
  });
  jest.setSystemTime(61 * 1000);
  fireEvent.click(view.getByText(acmeAwaitingOwnerItem.title));
  fireEvent.click(await view.findByText('Approve & Merge'));
  await act(async () => {
    await settlePersistence();
  });
  await waitFor(() => {
    expect(window.location.pathname).toContain('/projects/beta/');
  });
  return pushStateSpy;
};

const resetConsoleOfflineStore = async (): Promise<void> => {
  const store = createConsoleOfflineStore(indexedDB);
  for (const pjcode of ['acme', 'beta', 'globex']) {
    await store.replaceSync({
      schemaVersion: 1,
      pjcode,
      syncedAt: '2026-06-19T00:00:00.000Z',
      lists: {},
      details: [],
      completeness: { itemCount: 0, commentsCompleteCount: 0 },
    });
  }
};

const seedConsoleOfflineStore = async (
  projectTabItems: ProjectTabItems,
): Promise<void> => {
  const store = createConsoleOfflineStore(indexedDB);
  for (const [pjcode, projectTabs] of Object.entries(projectTabItems)) {
    const details = Object.entries(projectTabs).flatMap(([tab, items]) =>
      items.map((item) => ({
        projectItemId: item.projectItemId,
        url: `https://github.com/o/r/${tab === 'prs' ? 'pull' : 'issues'}/${item.number}`,
        isPr: tab === 'prs',
        body: '# body',
        commentCount: 0,
        lastCommentId: null,
        lastCommentUpdatedAt: null,
        comments: [],
        commentsComplete: true,
        relatedOpenPullRequestUrls: [],
      })),
    );
    await store.replaceSync({
      schemaVersion: 1,
      pjcode,
      syncedAt: snapshotGeneratedAt,
      lists: Object.fromEntries(
        Object.entries(projectTabs).map(([tab, items]) => [
          tab,
          listPayload(pjcode, tab, items),
        ]),
      ),
      details,
      completeness: {
        itemCount: details.length,
        commentsCompleteCount: details.length,
      },
    });
  }
};

beforeEach(async () => {
  await resetConsoleOfflineStore();
});

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

test('timer-mode switch to a project with no Todo by human items and Awaiting Owner items opens its Awaiting Owner tab and the first item detail', async () => {
  const pushStateSpy = await renderTimerModeConsoleAndSwitchProject(
    {
      acme: { prs: [acmeAwaitingOwnerItem] },
      beta: { prs: [betaAwaitingOwnerItem] },
    },
    {
      todoByHumanCounts: { acme: 0, beta: 0 },
      awaitingOwnerCounts: { acme: 1, beta: 1 },
    },
  );

  expect(
    pushStateSpy.mock.calls.map(([, , pushedUrl]) => pushedUrl),
  ).not.toContain('/projects/beta/todo-by-human');
  await waitFor(() => {
    expect(window.location.pathname).toBe('/projects/beta/prs');
  });
  await waitFor(() => {
    expect(window.location.hash).toBe(
      `#item/${betaAwaitingOwnerItem.projectItemId}`,
    );
  });
});

test('timer-mode switch to a project with Todo by human items opens its Todo by human tab and the first item detail', async () => {
  await renderTimerModeConsoleAndSwitchProject(
    {
      acme: { prs: [acmeAwaitingOwnerItem] },
      beta: {
        'todo-by-human': [betaTodoByHumanItem],
        prs: [betaAwaitingOwnerItem],
      },
    },
    {
      todoByHumanCounts: { acme: 0, beta: 1 },
      awaitingOwnerCounts: { acme: 1, beta: 1 },
    },
  );

  await waitFor(() => {
    expect(window.location.pathname).toBe('/projects/beta/todo-by-human');
  });
  await waitFor(() => {
    expect(window.location.hash).toBe(
      `#item/${betaTodoByHumanItem.projectItemId}`,
    );
  });
});

test('timer-mode switch that lands on a tab whose fresh snapshot has no pending items moves to the first non-empty tab and opens its first item', async () => {
  localStorage.setItem(
    overlayStorageKey('beta'),
    JSON.stringify({
      [betaTodoByHumanItem.projectItemId]: {
        done: true,
        mode: 'todo-by-human',
        ts: Date.parse(snapshotGeneratedAt) + 1000,
      },
    }),
  );
  await renderTimerModeConsoleAndSwitchProject(
    {
      acme: { prs: [acmeAwaitingOwnerItem] },
      beta: {
        'todo-by-human': [betaTodoByHumanItem],
        prs: [betaAwaitingOwnerItem],
      },
    },
    {
      todoByHumanCounts: { acme: 0, beta: 1 },
      awaitingOwnerCounts: { acme: 1, beta: 1 },
    },
  );

  await waitFor(() => {
    expect(window.location.pathname).toBe('/projects/beta/prs');
  });
  await waitFor(() => {
    expect(window.location.hash).toBe(
      `#item/${betaAwaitingOwnerItem.projectItemId}`,
    );
  });
});

test("timer-mode switch that lands on a tab with no pending items moves to the first non-empty tab when that tab's snapshot arrives after the landed tab's", async () => {
  localStorage.setItem(
    overlayStorageKey('beta'),
    JSON.stringify({
      [betaTodoByHumanItem.projectItemId]: {
        done: true,
        mode: 'todo-by-human',
        ts: Date.parse(snapshotGeneratedAt) + 1000,
      },
    }),
  );
  let releaseBetaAwaitingOwnerList = (): void => undefined;
  const betaAwaitingOwnerListRelease = new Promise<void>((resolve) => {
    releaseBetaAwaitingOwnerList = resolve;
  });
  await renderTimerModeConsoleAndSwitchProject(
    {
      acme: { prs: [acmeAwaitingOwnerItem] },
      beta: {
        'todo-by-human': [betaTodoByHumanItem],
        prs: [betaAwaitingOwnerItem],
      },
    },
    {
      todoByHumanCounts: { acme: 0, beta: 1 },
      awaitingOwnerCounts: { acme: 1, beta: 1 },
    },
    { pjcode: 'beta', tab: 'prs', release: betaAwaitingOwnerListRelease },
  );
  await act(async () => {
    await settlePersistence();
  });
  expect(window.location.pathname).toBe('/projects/beta/todo-by-human');

  await act(async () => {
    releaseBetaAwaitingOwnerList();
    await settlePersistence();
  });

  await waitFor(() => {
    expect(window.location.pathname).toBe('/projects/beta/prs');
  });
  await waitFor(() => {
    expect(window.location.hash).toBe(
      `#item/${betaAwaitingOwnerItem.projectItemId}`,
    );
  });
});

test('with timer mode off, a tab whose fresh snapshot has no pending items stays selected while another tab has items', async () => {
  localStorage.setItem(
    overlayStorageKey('beta'),
    JSON.stringify({
      [betaTodoByHumanItem.projectItemId]: {
        done: true,
        mode: 'todo-by-human',
        ts: Date.parse(snapshotGeneratedAt) + 1000,
      },
    }),
  );
  localStorage.setItem(
    'tdpm-timer-settings',
    JSON.stringify({ timerMode: false, projectMinutes: { acme: 1, beta: 5 } }),
  );
  window.history.replaceState({}, '', '/projects/beta/todo-by-human');
  global.fetch = createHarness(
    {
      beta: {
        'todo-by-human': [betaTodoByHumanItem],
        prs: [betaAwaitingOwnerItem],
      },
    },
    {
      todoByHumanCounts: { acme: 0, beta: 1 },
      awaitingOwnerCounts: { acme: 0, beta: 1 },
    },
  ) as unknown as typeof fetch;
  await seedConsoleOfflineStore({
    beta: {
      'todo-by-human': [betaTodoByHumanItem],
      prs: [betaAwaitingOwnerItem],
    },
  });
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(view.getByText('Awaiting Owner')).toBeInTheDocument();
  });
  await act(async () => {
    await settlePersistence();
  });

  expect(window.location.pathname).toBe('/projects/beta/todo-by-human');
  expect(window.location.hash).toBe('');
});
