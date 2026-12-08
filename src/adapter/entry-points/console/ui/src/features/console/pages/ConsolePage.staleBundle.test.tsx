import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { postConsoleCreateIssue } from '../lib/consoleApi';
import { consoleReloadGate } from '../lib/consoleReloadGate';
import {
  PENDING_CREATE_TASK_STORAGE_KEY,
  type PendingCreateTaskInput,
  savePendingCreateTask,
} from '../lib/consoleVersionSkew';
import { createIssueWithRetry } from '../lib/createIssueWithRetry';
import {
  ConsolePage,
  createEmptyAttachmentSubmissionProgress,
  createIssueWithAttachments,
} from './ConsolePage';

jest.mock('../lib/consoleApi', () => ({
  ...jest.requireActual('../lib/consoleApi'),
  postConsoleCreateIssue: jest.fn(),
}));

jest.mock('../lib/createIssueWithRetry', () => ({
  createIssueWithRetry: jest.fn(),
}));

class MapStorage implements Storage {
  private readonly values = new Map<string, string>();
  get length(): number {
    return this.values.size;
  }
  clear(): void {
    this.values.clear();
  }
  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }
  key(index: number): string | null {
    return [...this.values.keys()][index] ?? null;
  }
  removeItem(key: string): void {
    this.values.delete(key);
  }
  setItem(key: string, value: string): void {
    this.values.set(key, value);
  }
}

const createInput: {
  title: string;
  storyName: string | null;
  agentOptionId: string | null;
  body: string | null;
  files: File[];
} = {
  title: 'Recovered task',
  storyName: null,
  agentOptionId: null,
  body: null,
  files: [],
};

const createWithDependencies = createIssueWithAttachments as unknown as (
  pjcode: string,
  nameWithOwner: string,
  input: typeof createInput,
  progress: ReturnType<typeof createEmptyAttachmentSubmissionProgress>,
  onNotice: undefined,
  deps: {
    bundleVersion: string;
    reloadPage: (serverVersion: string) => boolean;
    storage: Storage;
  },
) => Promise<void>;

describe('createIssueWithAttachments stale bundle recovery', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    (createIssueWithRetry as jest.Mock).mockImplementation(async (send) => {
      await send({
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'Recovered task',
        storyName: '',
        actionId: 'action-1',
        agentOptionId: null,
        body: null,
      });
      return { kind: 'notCreated', reason: 'HTTP 400' };
    });
  });

  it('stores the task and reloads without throwing when the server is newer', async () => {
    const storage = new MapStorage();
    const reloadPage = jest.fn().mockReturnValue(true);
    (postConsoleCreateIssue as jest.Mock).mockResolvedValue({
      httpStatus: 400,
      body: { error: 'actionId is required' },
      serverVersion: '2.0.0',
    });

    await expect(
      createWithDependencies(
        'acme',
        'acme/portal',
        createInput,
        createEmptyAttachmentSubmissionProgress(),
        undefined,
        { bundleVersion: '1.0.0', reloadPage, storage },
      ),
    ).resolves.toBeUndefined();

    expect(
      JSON.parse(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY) ?? ''),
    ).toEqual({
      actionId: expect.any(String),
      pjcode: 'acme',
      nameWithOwner: 'acme/portal',
      title: 'Recovered task',
      storyName: '',
      agentOptionId: null,
      body: null,
    } satisfies PendingCreateTaskInput);
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it('keeps the existing failure for a 4xx response without version skew', async () => {
    const storage = new MapStorage();
    const reloadPage = jest.fn();
    savePendingCreateTask(storage, {
      pjcode: 'sentinel',
      nameWithOwner: 'sentinel/repository',
      title: 'sentinel',
      storyName: '',
      agentOptionId: null,
      body: null,
    });
    (postConsoleCreateIssue as jest.Mock).mockResolvedValue({
      httpStatus: 400,
      body: { error: 'invalid request' },
      serverVersion: '1.0.0',
    });

    await expect(
      createWithDependencies(
        'acme',
        'acme/portal',
        createInput,
        createEmptyAttachmentSubmissionProgress(),
        undefined,
        { bundleVersion: '1.0.0', reloadPage, storage },
      ),
    ).rejects.toThrow('Failed to create the task. Please try again.');
    expect(reloadPage).not.toHaveBeenCalled();
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).not.toBeNull();
  });

  it('shows the attachment recovery message without reloading or storing the task', async () => {
    const storage = new MapStorage();
    const reloadPage = jest.fn();
    (postConsoleCreateIssue as jest.Mock).mockResolvedValue({
      httpStatus: 400,
      body: { error: 'actionId is required' },
      serverVersion: '2.0.0',
    });

    await expect(
      createWithDependencies(
        'acme',
        'acme/portal',
        { ...createInput, files: [new File(['content'], 'attachment.txt')] },
        createEmptyAttachmentSubmissionProgress(),
        undefined,
        { bundleVersion: '1.0.0', reloadPage, storage },
      ),
    ).rejects.toThrow(
      'The console was updated. Reload the page, re-add attachments, and create the task again.',
    );
    expect(reloadPage).not.toHaveBeenCalled();
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBeNull();
  });

  it('throws and removes the saved task when the version reload is blocked', async () => {
    const storage = new MapStorage();
    const reloadPage = jest.fn().mockReturnValue(false);
    (postConsoleCreateIssue as jest.Mock).mockResolvedValue({
      httpStatus: 400,
      body: { error: 'actionId is required' },
      serverVersion: '2.0.0',
    });

    await expect(
      createWithDependencies(
        'acme',
        'acme/portal',
        createInput,
        createEmptyAttachmentSubmissionProgress(),
        undefined,
        { bundleVersion: '1.0.0', reloadPage, storage },
      ),
    ).rejects.toThrow(
      'The console was updated and this page already reloaded for this version. Reload the page, then create the task again.',
    );
    expect(storage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBeNull();
    expect(reloadPage).toHaveBeenCalledTimes(1);
  });

  it('holds and releases the reload gate when create throws', async () => {
    const release = jest.fn();
    const beginBusy = jest
      .spyOn(consoleReloadGate, 'beginBusy')
      .mockReturnValue(release);
    const storage = new MapStorage();
    (postConsoleCreateIssue as jest.Mock).mockResolvedValue({
      httpStatus: 400,
      body: { error: 'invalid request' },
      serverVersion: '1.0.0',
    });

    await expect(
      createWithDependencies(
        'acme',
        'acme/portal',
        createInput,
        createEmptyAttachmentSubmissionProgress(),
        undefined,
        {
          bundleVersion: '1.0.0',
          reloadPage: jest.fn().mockReturnValue(true),
          storage,
        },
      ),
    ).rejects.toThrow('Failed to create the task. Please try again.');
    expect(beginBusy).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
    beginBusy.mockRestore();
  });
});

describe('ConsolePage pending stale-bundle recovery', () => {
  const responseBody = {
    pjcodes: ['acme'],
    generatedAt: '2026-11-29T00:00:00.000Z',
    statusOptions: [],
    agentOptions: [],
    storyOptions: [],
    storyColors: {},
    stories: [],
    items: [],
    defaultNameWithOwner: 'acme/portal',
  };

  beforeEach(() => {
    jest.clearAllMocks();
    window.localStorage.clear();
    window.history.replaceState({}, '', '/projects/acme/stories?k=token');
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => responseBody,
    }) as unknown as typeof fetch;
    (postConsoleCreateIssue as jest.Mock).mockResolvedValue({
      httpStatus: 201,
      body: { issueUrl: 'https://github.com/acme/portal/issues/1' },
      serverVersion: '1.0.0',
    });
  });

  it('submits a stored task once with a non-empty actionId and removes the key', async () => {
    window.localStorage.setItem(
      PENDING_CREATE_TASK_STORAGE_KEY,
      JSON.stringify({
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'Recovered task',
        storyName: '',
        agentOptionId: null,
        body: null,
      } satisfies PendingCreateTaskInput),
    );

    const view = render(<ConsolePage />);
    await waitFor(() => {
      expect(postConsoleCreateIssue).toHaveBeenCalledTimes(1);
    });
    const request = (postConsoleCreateIssue as jest.Mock).mock.calls[0]?.[0] as
      { actionId?: string } | undefined;
    expect(request?.actionId).toEqual(expect.any(String));
    expect(request?.actionId).not.toBe('');
    expect(window.localStorage.getItem(PENDING_CREATE_TASK_STORAGE_KEY)).toBe(
      null,
    );

    view.unmount();
    render(<ConsolePage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(postConsoleCreateIssue).toHaveBeenCalledTimes(1);
  });

  it('dismisses the create notice so it stops holding the reload gate', async () => {
    window.localStorage.setItem(
      PENDING_CREATE_TASK_STORAGE_KEY,
      JSON.stringify({
        pjcode: 'acme',
        nameWithOwner: 'acme/portal',
        title: 'Task with an unconfirmed creation',
        storyName: '',
        agentOptionId: null,
        body: null,
      } satisfies PendingCreateTaskInput),
    );
    (createIssueWithRetry as jest.Mock).mockResolvedValue({
      kind: 'unconfirmed',
      reason: 'listing unavailable',
      listingUnavailable: true,
    });
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    render(<ConsolePage />);
    await waitFor(() => {
      expect(screen.getByRole('status').textContent).toContain(
        'could not be reached',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => {
      expect(screen.queryByRole('status')).toBeNull();
    });
  });

  it('does not submit on mount when no pending task is stored', async () => {
    render(<ConsolePage />);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(postConsoleCreateIssue).not.toHaveBeenCalled();
  });
});
