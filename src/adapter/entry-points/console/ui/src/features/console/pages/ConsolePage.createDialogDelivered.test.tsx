// Acceptance criterion 4 encoded here (derived from the bug report, not from the code):
// when the create action is resolved as delivered by any path (direct response, queue
// re-send, or the server's "already created" answer for its action id), the create
// dialog closes and its draft (title, body, attachments) is cleared, so the same draft
// cannot be submitted a second time.
// The modules are loaded after the registry is reset and the diagnostics stub is
// registered. The shared jest setup already loads consoleActionDelivery, which loads
// the real clientDiagnostics module (it would send XHR requests to the console
// server); a static import would keep that real module in the page.
import type { ConsolePage as ConsolePageComponent } from './ConsolePage';

jest.resetModules();

const CREATE_PATH = '/api/createissue';
const CREATE_STATUS_PATH = '/api/createtaskstatus';
const UPLOAD_PATH = '/api/upload';
const COMMENT_PATH = '/api/comment';
const CONNECTIVITY_PATH = '/api/connectivity';
const CONNECTION_RESET_MESSAGE = 'connection reset';
const CREATED_ISSUE_URL = 'https://github.com/o/r/issues/2';
const TASK_TITLE = 'Lost response task';
const TASK_BODY = 'Lost response task body';
const TASK_FILE_NAME = 'attachment.png';
const FIVE_SECONDS_MS = 5_000;
const WINDOW_MS = 4 * 60 * 1000;

// Client diagnostics would send XHR requests to the console server; no test touches the network.
jest.doMock('../lib/clientDiagnostics', () => ({
  flushClientDiagnostics: jest.fn(() => Promise.resolve()),
  recordClientDiagnostic: jest.fn(),
}));

jest.doMock('../lib/navigation', () => ({
  navigateReplace: jest.fn(),
  navigateAssign: jest.fn(),
  navigatePush: jest.fn(),
  navigateReplaceState: jest.fn(),
}));

// The real AttachmentFilesMissingError class is kept so consoleActionDelivery's
// instanceof check still matches. filesVanished makes the stored files disappear.
jest.doMock('../lib/attachmentBlobStore', () => {
  const actual = jest.requireActual('../lib/attachmentBlobStore');
  const stored = new Map<string, File[]>();
  const attachmentStoreTestState = { filesVanished: false };
  return {
    ...actual,
    attachmentStoreTestState,
    attachmentBlobStore: {
      putAttachments: async (actionId: string, files: File[]) => {
        stored.set(actionId, files);
      },
      loadAttachments: async (actionId: string) => {
        if (attachmentStoreTestState.filesVanished) {
          throw new actual.AttachmentFilesMissingError();
        }
        return stored.get(actionId) ?? [];
      },
      deleteAttachments: async (actionId: string) => {
        stored.delete(actionId);
      },
    },
  };
});

const { act, fireEvent, render, waitFor } = require('@testing-library/react');
const { ConsolePage } = require('./ConsolePage') as {
  ConsolePage: typeof ConsolePageComponent;
};
const attachmentStoreModule = require('../lib/attachmentBlobStore') as {
  attachmentStoreTestState: { filesVanished: boolean };
};
const attachmentStoreTestState = attachmentStoreModule.attachmentStoreTestState;

const jsonResponse = (status: number, body: unknown) => ({
  ok: status >= 200 && status < 300,
  status,
  headers: { get: () => null },
  text: async () => JSON.stringify(body),
  json: async () => body,
});

const listPayload = (tab: string) => ({
  pjcode: 'acme',
  generatedAt: '2026-06-19T00:00:00.000Z',
  statusOptions: [{ id: 's1', name: 'Awaiting Workspace', color: 'BLUE' }],
  agentOptions: [],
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
  items: [],
  defaultNameWithOwner: 'o/r',
  tab,
});

// Routes the console's requests. createAnswer(sendNumber) answers each create send;
// statusAnswer answers the "was the task already created for this action id" check.
const installConsoleFetch = (options: {
  createAnswer: (sendNumber: number) => Promise<unknown>;
  statusAnswer: () => Promise<unknown>;
}) => {
  const createSends: unknown[] = [];
  let statusChecks = 0;
  global.fetch = jest.fn(async (url: string, init?: { body?: string }) => {
    const listMatch = url.match(/\/projects\/[^/]+\/([^/]+)\/list\.json/);
    if (listMatch !== null) {
      return {
        ok: true,
        status: 200,
        json: async () => listPayload(listMatch[1]),
      };
    }
    if (url === '/api/projects') {
      return jsonResponse(200, { pjcodes: ['acme'] });
    }
    if (url === CREATE_PATH) {
      const body = JSON.parse(init?.body ?? '{}') as { actionId: unknown };
      createSends.push(body.actionId);
      return options.createAnswer(createSends.length);
    }
    if (url === CREATE_STATUS_PATH) {
      statusChecks += 1;
      return options.statusAnswer();
    }
    if (url === UPLOAD_PATH) {
      return jsonResponse(200, {
        markdown: `![${TASK_FILE_NAME}](https://example.com/${TASK_FILE_NAME})`,
      });
    }
    if (url === COMMENT_PATH) {
      return jsonResponse(200, {
        comment: {
          id: 1,
          author: 'bot',
          body: 'attachment',
          createdAt: '2026-06-19T00:00:00.000Z',
        },
      });
    }
    if (url === CONNECTIVITY_PATH) {
      return jsonResponse(200, {});
    }
    return jsonResponse(200, { body: '# body' });
  }) as unknown as typeof fetch;
  return {
    createSendCount: () => createSends.length,
    statusCheckCount: () => statusChecks,
  };
};

const createUploadTestFile = (name: string): File => {
  const file = new File(['x'], name, { type: 'image/png' });
  Object.defineProperty(file, 'arrayBuffer', {
    configurable: true,
    value: async (): Promise<ArrayBuffer> => new Uint8Array([120]).buffer,
  });
  return file;
};

const flushMicrotasks = async (): Promise<void> => {
  for (let tick = 0; tick < 12; tick += 1) {
    await Promise.resolve();
  }
};

const advanceByMs = async (ms: number, stepMs: number): Promise<void> => {
  for (let elapsed = 0; elapsed < ms; elapsed += stepMs) {
    await act(async () => {
      jest.advanceTimersByTime(stepMs);
      await flushMicrotasks();
    });
  }
};

const TABLE: Array<{
  name: string;
  withAttachment: boolean;
  createAnswer: (sendNumber: number) => Promise<unknown>;
  statusAnswer: () => Promise<unknown>;
  // Which delivery path must have run, so a harness fault is not mistaken for a pass.
  pathRan: (run: { createSends: number; statusChecks: number }) => boolean;
}> = [
  {
    name: 'a direct response',
    withAttachment: false,
    createAnswer: async () =>
      jsonResponse(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
    statusAnswer: async () => jsonResponse(200, { ok: false }),
    pathRan: (run) => run.createSends === 1 && run.statusChecks === 0,
  },
  {
    name: 'a queue re-send after a lost response',
    withAttachment: false,
    createAnswer: async (sendNumber) =>
      sendNumber === 1
        ? Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE))
        : jsonResponse(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
    statusAnswer: async () => jsonResponse(200, { ok: false }),
    pathRan: (run) => run.createSends >= 2,
  },
  {
    name: 'a queue re-send after a lost response, with an attachment',
    withAttachment: true,
    createAnswer: async (sendNumber) =>
      sendNumber === 1
        ? Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE))
        : jsonResponse(200, { ok: true, issueUrl: CREATED_ISSUE_URL }),
    statusAnswer: async () => jsonResponse(200, { ok: false }),
    pathRan: (run) => run.createSends >= 2,
  },
  {
    name: "the server's already-created answer, with an attachment whose stored files are gone",
    withAttachment: true,
    createAnswer: async (sendNumber) => {
      if (sendNumber === 1) {
        attachmentStoreTestState.filesVanished = true;
      }
      return Promise.reject(new TypeError(CONNECTION_RESET_MESSAGE));
    },
    statusAnswer: async () =>
      jsonResponse(200, { ok: true, url: CREATED_ISSUE_URL }),
    pathRan: (run) => run.statusChecks >= 1,
  },
];

describe('ConsolePage create dialog after its create action is delivered', () => {
  let originalFetch: typeof fetch;

  beforeEach(() => {
    originalFetch = global.fetch;
    attachmentStoreTestState.filesVanished = false;
    localStorage.clear();
    sessionStorage.clear();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    jest.useRealTimers();
    jest.restoreAllMocks();
    attachmentStoreTestState.filesVanished = false;
    localStorage.clear();
    sessionStorage.clear();
  });

  it.each(TABLE)(
    'closes the dialog and clears its draft once the create is delivered, for $name',
    async ({ withAttachment, createAnswer, statusAnswer, pathRan }) => {
      jest.useFakeTimers();
      const calls = installConsoleFetch({ createAnswer, statusAnswer });
      window.history.replaceState({}, '', '/projects/acme/stories?k=token');
      const view = render(<ConsolePage />);
      await waitFor(() => {
        expect(
          view.getByRole('button', { name: 'Create new task' }),
        ).toBeEnabled();
      });
      fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          view.getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      fireEvent.change(view.getByLabelText('Title'), {
        target: { value: TASK_TITLE },
      });
      fireEvent.change(view.getByLabelText('Body'), {
        target: { value: TASK_BODY },
      });
      if (withAttachment) {
        const fileInput = document.querySelector(
          'input[type="file"]',
        ) as HTMLInputElement;
        Object.defineProperty(fileInput, 'files', {
          value: [createUploadTestFile(TASK_FILE_NAME)],
          configurable: true,
        });
        await act(async () => fireEvent.change(fileInput));
        await waitFor(() =>
          expect(
            document.querySelector('.console-task-create-dialog-file-name'),
          ).toBeInTheDocument(),
        );
      }
      fireEvent.click(view.getByRole('button', { name: 'Create' }));

      await advanceByMs(WINDOW_MS, FIVE_SECONDS_MS);

      const run = {
        createSends: calls.createSendCount(),
        statusChecks: calls.statusCheckCount(),
      };
      expect({
        pathRan: pathRan(run),
        dialogOpenAfterDelivery:
          view.queryByRole('dialog', { name: 'Create new task' }) !== null,
      }).toEqual({ pathRan: true, dialogOpenAfterDelivery: false });

      fireEvent.click(view.getByRole('button', { name: 'Create new task' }));
      await waitFor(() => {
        expect(
          view.getByRole('dialog', { name: 'Create new task' }),
        ).toBeInTheDocument();
      });
      expect(view.getByLabelText('Title')).toHaveValue('');
      expect(view.getByLabelText('Body')).toHaveValue('');
      expect(
        document.querySelector('.console-task-create-dialog-file-name'),
      ).toBeNull();
    },
    60_000,
  );
});
