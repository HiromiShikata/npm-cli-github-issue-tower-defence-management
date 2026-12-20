import { setImmediate as realSetImmediate } from 'node:timers';
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from '@testing-library/react';
import { whenPersistedWritesSettled } from '../hooks/consoleActionDelivery';
import { createConsoleOfflineStore } from '../lib/consoleOfflineStore';
import { ConsolePage } from './ConsolePage';

jest.mock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

jest.mock('../lib/attachmentBlobStore', () => {
  const stored = new Map<string, File[]>();
  return {
    attachmentBlobStore: {
      putAttachments: async (actionId: string, files: File[]) => {
        stored.set(actionId, files);
      },
      loadAttachments: async (actionId: string) => stored.get(actionId) ?? [],
      deleteAttachments: async (actionId: string) => {
        stored.delete(actionId);
      },
    },
  };
});

const CREATE_PATH = '/api/createissue';
const FLEET_CREATE_URL = 'https://github.com/example/fleet/issues/new';
const ATTACHMENT_NAME = 'evidence.png';
const UNDO_WINDOW_MS = 30000;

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
      : [],
  defaultNameWithOwner: 'o/r',
  tab,
});

const installFetch = (): jest.Mock => {
  const fetchMock = jest.fn(async (url: string) => {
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
          pjcodes: ['acme'],
          fleetTaskCreateUrl: FLEET_CREATE_URL,
          workflowStoryEntries: [
            {
              storyName: 'Fleet task',
              storyOptionId: 'opt-fleet-task',
              color: 'GREEN',
              description: '',
              openItemCount: 0,
              storyViewUrl: null,
              items: [],
            },
          ],
          workflowAgentOptions: [
            { id: 'agent-fleet', name: 'fleet-operator', color: 'PURPLE' },
          ],
        }),
      };
    }
    if (url.startsWith('/api/comments')) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          comments: [
            {
              author: 'bot',
              body: 'A comment to turn into a task.',
              createdAt: '2026-06-19T00:00:00.000Z',
            },
          ],
        }),
      };
    }
    if (url === CREATE_PATH) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          issueUrl: 'https://github.com/o/r/issues/100',
        }),
      };
    }
    return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
  });
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const createRequestCount = (fetchMock: jest.Mock): number =>
  fetchMock.mock.calls.filter(([url]) => url === CREATE_PATH).length;

const attachFile = async (): Promise<void> => {
  const file = new File(['x'], ATTACHMENT_NAME, { type: 'image/png' });
  (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
    async () => new Uint8Array([120]).buffer;
  const dialog = within(document.body).getByRole('dialog');
  const fileInput = dialog.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  Object.defineProperty(fileInput, 'files', {
    value: [file],
    configurable: true,
  });
  await act(async () => {
    fireEvent.change(fileInput);
  });
  await waitFor(() => {
    expect(
      dialog.querySelector('.console-task-create-dialog-file-name')
        ?.textContent,
    ).toBe(ATTACHMENT_NAME);
  });
};

const submitCreate = async (title: string) => {
  fireEvent.click(
    within(document.body).getByRole('button', { name: /^create$/i }),
  );
  await waitFor(() => {
    expect(
      within(document.body).getByText(new RegExp(`Creating task — "${title}"`)),
    ).toBeInTheDocument();
  });
};

const expectRestoredDialog = async (expected: {
  title: string;
  body: string;
  story: string;
  agent: string;
}): Promise<void> => {
  await waitFor(() => {
    expect(within(document.body).getByRole('dialog')).toBeInTheDocument();
  });
  const dialog = within(document.body).getByRole('dialog');
  expect(
    (dialog.querySelector('[aria-label="Title"]') as HTMLTextAreaElement).value,
  ).toBe(expected.title);
  expect(
    (dialog.querySelector('[aria-label="Body"]') as HTMLTextAreaElement).value,
  ).toBe(expected.body);
  expect(
    within(dialog).getByRole('button', { name: expected.story }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(
    within(dialog).getByRole('button', { name: expected.agent }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(
    dialog.querySelector('.console-task-create-dialog-file-name')?.textContent,
  ).toBe(ATTACHMENT_NAME);
};

const resetConsoleOfflineStore = async (): Promise<void> => {
  const store = createConsoleOfflineStore(indexedDB);
  for (const pjcode of ['acme', 'beta', 'globex']) {
    await store.replaceSync({
      schemaVersion: 1,
      pjcode,
      syncedAt: '2026-06-19T00:00:00.000Z',
      revision: 1,
      sinceRevision: null,
      detailProjectItemIds: pjcode === 'acme' ? ['PVTI_1'] : [],
      lists: {},
      details:
        pjcode === 'acme'
          ? [
              {
                projectItemId: 'PVTI_1',
                url: 'https://github.com/o/r/pull/851',
                body: '# body',
                comments: [
                  {
                    id: 'comment-1',
                    authorLogin: 'bot',
                    body: 'A comment to turn into a task.',
                    createdAt: '2026-06-19T00:00:00.000Z',
                  },
                ],
                commentsComplete: true,
                relatedOpenPullRequestUrls: [],
                isPr: true,
              },
            ]
          : [],
      completeness: { itemCount: 0, commentsCompleteCount: 0 },
    });
  }
};

beforeEach(async () => {
  await resetConsoleOfflineStore();
});

const seedCommentDetail = async (): Promise<void> => {
  const store = createConsoleOfflineStore(indexedDB);
  const stored = await store.readTabList('acme', 'prs');
  const storedStories = await store.readTabList('acme', 'stories');
  await store.replaceSync({
    schemaVersion: 1,
    pjcode: 'acme',
    syncedAt: '2026-06-19T00:00:00.000Z',
    revision: 2,
    sinceRevision: 1,
    detailProjectItemIds: ['PVTI_1'],
    lists: {
      prs: stored?.list ?? listPayload('prs'),
      stories: storedStories?.list ?? listPayload('stories'),
    },
    details: [
      {
        projectItemId: 'PVTI_1',
        url: 'https://github.com/o/r/pull/851',
        body: '# body',
        comments: [
          {
            id: 'comment-1',
            authorLogin: 'bot',
            body: 'A comment to turn into a task.',
            createdAt: '2026-06-19T00:00:00.000Z',
          },
        ],
        commentsComplete: true,
        relatedOpenPullRequestUrls: [],
        isPr: true,
      },
    ],
    completeness: { itemCount: 1, commentsCompleteCount: 1 },
  });
};

describe('ConsolePage create-task dialog after Undo', () => {
  beforeEach(() => {
    localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/prs?k=token');
    jest.useFakeTimers();
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
  });

  it('header dialog: Undo reopens the dialog with title, body, story, agent and attachment, and sends nothing', async () => {
    const fetchMock = installFetch();
    const { getByRole, getByLabelText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });
    fireEvent.click(getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Header task' },
    });
    fireEvent.change(getByLabelText('Body'), {
      target: { value: 'Header body' },
    });
    fireEvent.click(getByRole('button', { name: 'TDPM Console port' }));
    fireEvent.click(getByRole('button', { name: 'developer' }));
    await attachFile();
    await submitCreate('Header task');

    fireEvent.click(getByRole('button', { name: 'Undo' }));
    await act(async () => {
      await settlePersistence();
    });

    await expectRestoredDialog({
      title: 'Header task',
      body: 'Header body',
      story: 'TDPM Console port',
      agent: 'developer',
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    });
    expect(createRequestCount(fetchMock)).toBe(0);
  });

  it('fleet dialog: Undo reopens the dialog with title, body, story, agent and attachment, and sends nothing', async () => {
    const fetchMock = installFetch();
    const { getByRole, getByLabelText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Fleet task title' },
    });
    fireEvent.change(getByLabelText('Body'), {
      target: { value: 'Fleet body' },
    });
    fireEvent.click(getByRole('button', { name: 'Fleet task' }));
    fireEvent.click(getByRole('button', { name: 'fleet-operator' }));
    await attachFile();
    await submitCreate('Fleet task title');

    fireEvent.click(getByRole('button', { name: 'Undo' }));
    await act(async () => {
      await settlePersistence();
    });

    await expectRestoredDialog({
      title: 'Fleet task title',
      body: 'Fleet body',
      story: 'Fleet task',
      agent: 'fleet-operator',
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    });
    expect(createRequestCount(fetchMock)).toBe(0);
  });

  it('comment dialog: Undo reopens the dialog with title, body, story, agent and attachment, and sends nothing', async () => {
    jest.useRealTimers();
    const fetchMock = installFetch();
    const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    await seedCommentDetail();
    jest.useFakeTimers();
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(
        getAllByTitle('Create workflow improvement issue from this comment')
          .length,
      ).toBeGreaterThan(0);
    });
    fireEvent.click(
      getAllByTitle('Create workflow improvement issue from this comment')[0],
    );
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Comment task' },
    });
    fireEvent.change(getByLabelText('Body'), {
      target: { value: 'Comment body' },
    });
    fireEvent.click(getByRole('button', { name: 'TDPM Console port' }));
    fireEvent.click(getByRole('button', { name: 'developer' }));
    await attachFile();
    await submitCreate('Comment task');

    fireEvent.click(getByRole('button', { name: 'Undo' }));
    await act(async () => {
      await settlePersistence();
    });

    await expectRestoredDialog({
      title: 'Comment task',
      body: 'Comment body',
      story: 'TDPM Console port',
      agent: 'developer',
    });
    await act(async () => {
      await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
    });
    expect(createRequestCount(fetchMock)).toBe(0);
  });

  it('header dialog without Undo: the task is created once and reopening the dialog shows empty fields', async () => {
    const fetchMock = installFetch();
    const { getByRole, getByLabelText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(getByRole('button', { name: 'Create new task' })).toBeEnabled();
    });
    fireEvent.click(getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Committed task' },
    });
    fireEvent.change(getByLabelText('Body'), {
      target: { value: 'Committed body' },
    });
    await submitCreate('Committed task');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
      await settlePersistence();
    });

    expect(createRequestCount(fetchMock)).toBe(1);
    fireEvent.click(getByRole('button', { name: 'Create new task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    expect((getByLabelText('Title') as HTMLTextAreaElement).value).toBe('');
    expect((getByLabelText('Body') as HTMLTextAreaElement).value).toBe('');
  });

  it('fleet dialog without Undo: the task is created once and reopening the dialog shows empty fields', async () => {
    const fetchMock = installFetch();
    const { getByRole, getByLabelText } = render(<ConsolePage />);
    await waitFor(() => {
      expect(
        getByRole('button', { name: 'Create fleet task' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Committed fleet task' },
    });
    fireEvent.change(getByLabelText('Body'), {
      target: { value: 'Committed fleet body' },
    });
    fireEvent.click(getByRole('button', { name: 'Fleet task' }));
    fireEvent.click(getByRole('button', { name: 'fleet-operator' }));
    await submitCreate('Committed fleet task');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
      await settlePersistence();
    });

    expect(createRequestCount(fetchMock)).toBe(1);
    fireEvent.click(getByRole('button', { name: 'Create fleet task' }));
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    expect((getByLabelText('Title') as HTMLTextAreaElement).value).toBe('');
    expect((getByLabelText('Body') as HTMLTextAreaElement).value).toBe('');
  });

  it('comment dialog without Undo: the task is created once and reopening the dialog shows empty fields', async () => {
    jest.useRealTimers();
    const fetchMock = installFetch();
    const { getByText, getAllByTitle, getByRole, getByLabelText } = render(
      <ConsolePage />,
    );
    await waitFor(() => {
      expect(getByText('Add serveConsole subcommand')).toBeInTheDocument();
    });
    await seedCommentDetail();
    jest.useFakeTimers();
    fireEvent.click(getByText('Add serveConsole subcommand'));
    await waitFor(() => {
      expect(
        getAllByTitle('Create workflow improvement issue from this comment')
          .length,
      ).toBeGreaterThan(0);
    });
    fireEvent.click(
      getAllByTitle('Create workflow improvement issue from this comment')[0],
    );
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    fireEvent.change(getByLabelText('Title'), {
      target: { value: 'Committed comment task' },
    });
    await submitCreate('Committed comment task');
    await act(async () => {
      await jest.advanceTimersByTimeAsync(UNDO_WINDOW_MS);
      await settlePersistence();
    });

    expect(createRequestCount(fetchMock)).toBe(1);
    fireEvent.click(
      getAllByTitle('Create workflow improvement issue from this comment')[0],
    );
    await waitFor(() => {
      expect(getByRole('dialog')).toBeInTheDocument();
    });
    expect((getByLabelText('Title') as HTMLTextAreaElement).value).toBe('');
  });
});
