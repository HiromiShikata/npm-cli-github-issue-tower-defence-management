import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import {
  flushPersistedConsoleActions,
  savePersistedConsoleActions,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';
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

const STORIES_BY_PJCODE: Record<string, Record<string, unknown>> = {
  acme: {
    defaultNameWithOwner: 'acme-owner/acme-repo',
    agentOptions: [{ id: 'acme-ag1', name: 'acme-agent', color: 'GRAY' }],
    stories: [
      {
        storyName: 'Acme story',
        storyOptionId: 'acme-st1',
        color: 'BLUE',
        openItemCount: 1,
        storyViewUrl: null,
      },
      {
        storyName: 'Shared story',
        storyOptionId: 'acme-shared',
        color: 'BLUE',
        openItemCount: 1,
        storyViewUrl: null,
      },
    ],
  },
  beta: {
    defaultNameWithOwner: 'beta-owner/beta-repo',
    agentOptions: [{ id: 'beta-ag1', name: 'beta-agent', color: 'GRAY' }],
    stories: [
      {
        storyName: 'Beta story',
        storyOptionId: 'beta-st1',
        color: 'GREEN',
        openItemCount: 1,
        storyViewUrl: null,
      },
      {
        storyName: 'Shared story',
        storyOptionId: 'beta-shared',
        color: 'GREEN',
        openItemCount: 1,
        storyViewUrl: null,
      },
    ],
  },
};

type CreateScript = {
  ok: boolean;
  status: number;
  body: Record<string, unknown>;
};

type UploadScript = CreateScript;

const CREATED_ISSUE_URL = 'https://github.com/beta-owner/beta-repo/issues/99';

const createdScript: CreateScript = {
  ok: true,
  status: 200,
  body: { ok: true, issueUrl: CREATED_ISSUE_URL },
};

const installFetch = (scripts: {
  create: CreateScript;
  upload: UploadScript;
}): jest.Mock => {
  const fetchMock = jest.fn(
    async (url: string): Promise<unknown> => {
      const listMatch = url.match(/\/projects\/([^/]+)\/([^/]+)\/list\.json/);
      if (listMatch !== null) {
        const [, pjcode, tab] = listMatch;
        const payload = tab === 'stories' ? STORIES_BY_PJCODE[pjcode] : {};
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcode,
            generatedAt: '2026-06-19T00:00:00.000Z',
            statusOptions: [],
            agentOptions: [],
            storyOptions: [],
            storyColors: {},
            stories: [],
            items: [],
            defaultNameWithOwner: STORIES_BY_PJCODE[pjcode]
              ?.defaultNameWithOwner,
            ...payload,
          }),
        };
      }
      if (url === '/api/projects') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            pjcodes: ['acme', 'beta'],
            disabledPjcodes: [],
          }),
        };
      }
      const scripted =
        url === '/api/createissue'
          ? scripts.create
          : url === '/api/upload'
            ? scripts.upload
            : null;
      if (scripted !== null) {
        return {
          ok: scripted.ok,
          status: scripted.status,
          json: async () => scripted.body,
          text: async () => JSON.stringify(scripted.body),
        };
      }
      if (url === '/api/comment') {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            comment: {
              id: 1,
              author: 'bot',
              body: 'x',
              createdAt: '2026-06-19T00:00:00.000Z',
            },
          }),
          text: async () => '{}',
        };
      }
      return { ok: true, status: 200, json: async () => ({ body: '# body' }) };
    },
  );
  global.fetch = fetchMock as unknown as typeof fetch;
  return fetchMock;
};

const createIssueBodies = (fetchMock: jest.Mock): Record<string, unknown>[] =>
  fetchMock.mock.calls
    .filter(([url]: [string]) => url === '/api/createissue')
    .map(
      ([, init]: [string, { body?: string }]) =>
        JSON.parse(init.body ?? '{}') as Record<string, unknown>,
    );

const openHeaderCreateDialog = async (): Promise<void> => {
  window.history.replaceState({}, '', '/projects/acme/stories?k=token');
  render(<ConsolePage />);
  await waitFor(() => {
    expect(
      screen.getByRole('button', { name: 'Create new task' }),
    ).toBeEnabled();
  });
  fireEvent.click(screen.getByRole('button', { name: 'Create new task' }));
  await waitFor(() => {
    expect(
      screen.getByRole('dialog', { name: 'Create new task' }),
    ).toBeInTheDocument();
  });
  await waitFor(() => {
    expect(
      screen.getByRole('button', { name: 'Project acme' }),
    ).toBeInTheDocument();
  });
};

const dialog = () =>
  within(screen.getByRole('dialog', { name: 'Create new task' }));

const submitCreate = async (): Promise<void> => {
  jest.useFakeTimers();
  fireEvent.click(dialog().getByRole('button', { name: 'Create' }));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ACTION_TOAST_DELAY_MS + 30000);
  });
};

const attachFile = async (fileName: string): Promise<void> => {
  const file = new File(['x'], fileName, { type: 'image/png' });
  (file as unknown as { arrayBuffer: () => Promise<ArrayBuffer> }).arrayBuffer =
    async () => new Uint8Array([120]).buffer;
  const fileInput = document.querySelector(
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
      document.querySelector('.console-task-create-dialog-file-name'),
    ).toBeInTheDocument();
  });
};

const fillCrossProjectDraft = async (): Promise<void> => {
  await openHeaderCreateDialog();
  fireEvent.change(screen.getByLabelText('Title'), {
    target: { value: 'Task for beta' },
  });
  fireEvent.change(screen.getByLabelText('Body'), {
    target: { value: 'Body for beta' },
  });
  selectProject('beta');
  fireEvent.click(await dialog().findByRole('button', { name: 'Beta story' }));
  fireEvent.click(dialog().getByRole('button', { name: 'beta-agent' }));
  await attachFile('evidence.png');
  await waitFor(() => {
    expect(dialog().getByRole('button', { name: 'Create' })).toBeEnabled();
  });
};

const expectReopenedForBeta = (reason: RegExp): void => {
  const reopened = dialog();
  expect(reopened.getByRole('button', { name: 'Project beta' })).toBeInTheDocument();
  expect(reopened.getByLabelText('Title')).toHaveValue('Task for beta');
  expect(reopened.getByLabelText('Body')).toHaveValue('Body for beta');
  expect(
    reopened.getByRole('button', { name: 'Beta story' }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(
    reopened.getByRole('button', { name: 'beta-agent' }),
  ).toHaveAttribute('aria-pressed', 'true');
  expect(
    document.querySelector('.console-task-create-dialog-file-name'),
  ).toHaveTextContent('evidence.png');
  expect(reopened.getByRole('alert').textContent ?? '').toMatch(reason);
  expect(window.location.pathname).toBe('/projects/acme/stories');
};



const selectProject = (pjcode: string, from = 'acme'): void => {
  fireEvent.click(screen.getByRole('button', { name: `Project ${from}` }));
  const menu = screen.getByRole('menu', { name: 'Select project' });
  fireEvent.click(
    within(menu).getByRole('menuitem', { name: new RegExp(`^${pjcode}`) }),
  );
};

describe('ConsolePage cross-project create failure', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(async () => {
    savePersistedConsoleActions([]);
    await whenPersistedWritesSettled();
    await flushPersistedConsoleActions();
    jest.useRealTimers();
    jest.restoreAllMocks();
    sessionStorage.clear();
  });

  it('reopens the dialog for the destination project with retained values and the failure reason when the attachment step cannot complete, and resubmitting does not create a second issue', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = installFetch({
      create: createdScript,
      upload: {
        ok: false,
        status: 400,
        body: { error: 'file is not an accepted type' },
      },
    });
    await fillCrossProjectDraft();

    await submitCreate();

    await waitFor(() => {
      expect(
        screen.getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    expectReopenedForBeta(/will not be retried/);
    expect(createIssueBodies(fetchMock)).toHaveLength(1);
    expect(createIssueBodies(fetchMock)[0]).toEqual(
      expect.objectContaining({ pjcode: 'beta', title: 'Task for beta' }),
    );

    await submitCreate();

    expect(createIssueBodies(fetchMock)).toHaveLength(1);
  });

  it('reopens the dialog for the destination project when the creation cannot be confirmed, and resubmitting reuses the same action id', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => undefined);
    const fetchMock = installFetch({
      create: {
        ok: false,
        status: 500,
        body: {
          ok: false,
          listingUnavailable: true,
          error: 'Failed to create the task. Please try again.',
        },
      },
      upload: createdScript,
    });
    await fillCrossProjectDraft();

    await submitCreate();

    await waitFor(() => {
      expect(
        screen.getByRole('dialog', { name: 'Create new task' }),
      ).toBeInTheDocument();
    });
    expectReopenedForBeta(/could not be reached/i);
    const requestsAfterFirstSubmit = createIssueBodies(fetchMock);
    expect(requestsAfterFirstSubmit.length).toBeGreaterThan(0);
    expect(requestsAfterFirstSubmit[0]).toEqual(
      expect.objectContaining({ pjcode: 'beta' }),
    );

    await submitCreate();

    const allRequests = createIssueBodies(fetchMock);
    expect(allRequests.length).toBeGreaterThan(requestsAfterFirstSubmit.length);
    for (const request of allRequests) {
      expect(request.actionId).toBe(requestsAfterFirstSubmit[0].actionId);
    }
  });
});
