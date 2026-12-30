import { setImmediate as realSetImmediate } from 'node:timers';
import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { whenPersistedWritesSettled } from '../hooks/consoleActionDelivery';
import { ConsolePage } from './ConsolePage';

const settlePersistence = async (): Promise<void> => {
  for (let round = 0; round < 10; round += 1) {
    await whenPersistedWritesSettled();
    await new Promise<void>((resolve) => {
      realSetImmediate(resolve);
    });
  }
};

const listPayload = (tab: string) => ({
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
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
      openItemCount: 1,
      storyViewUrl: null,
    },
  ],
  items:
    tab === 'prs'
      ? [
          {
            number: 851,
            title: 'Add serveConsole subcommand',
            url: 'https://github.com/o/r/pull/851',
            repo: 'o/r',
            nameWithOwner: 'o/r',
            projectItemId: 'PVTI_1',
            itemId: 'PVTI_1',
            isPr: true,
            relatedOpenPullRequestUrls: [],
            story: 'TDPM Console port',
            status: 'Awaiting Owner',
            agent: 'developer',
            nextActionDate: null,
            nextActionHour: null,
            dependedIssueUrls: [],
            labels: [],
            createdAt: '2026-06-17T00:00:00.000Z',
          },
        ]
      : tab === 'todo-by-human'
        ? [
            {
              number: 866,
              title: 'Notify finished issue preparation',
              url: 'https://github.com/o/r/issues/866',
              repo: 'o/r',
              nameWithOwner: 'o/r',
              projectItemId: 'PVTI_2',
              itemId: 'PVTI_2',
              isPr: false,
              relatedOpenPullRequestUrls: [],
              story: 'TDPM Console port',
              status: 'Todo by human',
              nextActionDate: null,
              nextActionHour: null,
              dependedIssueUrls: [],
              labels: [],
              createdAt: '2026-06-18T00:00:00.000Z',
            },
          ]
        : [],
});

const actionableCountsWithBetaTodoByHumanItem = {
  todoByHumanCounts: { beta: 1 },
  awaitingOwnerCounts: {},
};

const createHarness = (): jest.Mock =>
  jest.fn(async (url: string, init?: { method?: string }) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () => listPayload(listMatch[1]),
      };
    }
    if (url === '/api/projects') {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          pjcodes: ['acme', 'beta'],
          actionableCounts: actionableCountsWithBetaTodoByHumanItem,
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

const renderTimerModeConsole = async (): Promise<jest.Mock> => {
  window.history.replaceState({}, '', '/projects/acme/prs');
  localStorage.setItem(
    'tdpm-timer-settings',
    JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
  );
  const fetchMock = createHarness();
  global.fetch = fetchMock as unknown as typeof fetch;
  jest.useFakeTimers({ now: 0 });
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(view.getByText('Add serveConsole subcommand')).toBeInTheDocument();
  });
  jest.setSystemTime(61 * 1000);
  fireEvent.click(view.getByText('Add serveConsole subcommand'));
  fireEvent.click(await view.findByText('Approve & Merge'));
  await act(async () => {
    await settlePersistence();
  });
  await waitFor(() => {
    expect(window.location.pathname).toContain('/projects/beta/');
  });
  return fetchMock;
};

afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState({}, '', '/');
});

test('undo toast stays visible with its countdown after an automatic timer-mode project switch', async () => {
  await renderTimerModeConsole();
  await act(async () => {
    await settlePersistence();
  });

  expect(
    document.querySelector('.console-action-toast-stack-entry'),
  ).toBeInTheDocument();
  expect(
    document.querySelector('.console-action-toast-stack-entry button'),
  ).toHaveTextContent('Undo');

  act(() => {
    jest.advanceTimersByTime(100);
  });
  const countdownAfterSwitch = document.querySelector(
    '.console-undo-toast-countdown',
  )?.textContent;
  expect(countdownAfterSwitch).toBe('5s');

  act(() => {
    jest.advanceTimersByTime(2500);
  });

  expect(
    document.querySelector('.console-action-toast-stack-entry'),
  ).toBeInTheDocument();
  const countdownDuringGrace = document.querySelector(
    '.console-undo-toast-countdown',
  )?.textContent;
  expect(countdownDuringGrace).not.toBe(countdownAfterSwitch);
  expect(Number.parseInt(countdownDuringGrace ?? '', 10)).toBeLessThan(
    Number.parseInt(countdownAfterSwitch ?? '', 10),
  );

  act(() => {
    jest.advanceTimersByTime(2600);
  });

  expect(
    document.querySelector('.console-action-toast-stack-entry'),
  ).toBeNull();
});

test('pressing Undo after an automatic project switch sends no write, removes the action, and does not navigate back', async () => {
  const fetchMock = await renderTimerModeConsole();

  fireEvent.click(
    document.querySelector(
      '.console-action-toast-stack-entry button',
    ) as HTMLElement,
  );
  act(() => {
    jest.advanceTimersByTime(6000);
  });
  await act(async () => {
    await settlePersistence();
  });

  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(0);
  expect(
    document.querySelector('.console-action-toast-stack-entry'),
  ).not.toBeInTheDocument();
  expect(window.location.pathname).toContain('/projects/beta/');
});

test('action enqueued before an automatic project switch is delivered exactly once only after the grace elapses', async () => {
  const fetchMock = await renderTimerModeConsole();

  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(0);
  act(() => {
    jest.advanceTimersByTime(5100);
  });
  await act(async () => {
    await settlePersistence();
  });

  expect(
    fetchMock.mock.calls.filter(([, init]) => init?.method === 'POST'),
  ).toHaveLength(1);
});

test('save that settles after an automatic timer-mode project switch does not close the first item opened in the new project', async () => {
  window.history.replaceState({}, '', '/projects/acme/prs');
  localStorage.setItem(
    'tdpm-timer-settings',
    JSON.stringify({ timerMode: true, projectMinutes: { acme: 1, beta: 5 } }),
  );
  global.fetch = createHarness() as unknown as typeof fetch;
  jest.useFakeTimers({ now: 0 });
  const view = render(<ConsolePage />);
  await waitFor(() => {
    expect(view.getByText('Add serveConsole subcommand')).toBeInTheDocument();
  });
  jest.setSystemTime(61 * 1000);
  fireEvent.click(view.getByText('Add serveConsole subcommand'));
  fireEvent.click(await view.findByText('Approve & Merge'));
  act(() => {
    jest.advanceTimersByTime(5000);
  });
  await waitFor(() => {
    expect(window.location.pathname).toContain('/projects/beta/');
  });
  await waitFor(() => {
    expect(window.location.hash).toBe('#item/PVTI_2');
  });

  await act(async () => {
    await settlePersistence();
  });

  expect(window.location.pathname).toContain('/projects/beta/');
  expect(window.location.hash).toBe('#item/PVTI_2');
});
