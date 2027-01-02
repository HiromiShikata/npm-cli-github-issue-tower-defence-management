/** @vitest-environment jsdom */

import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { pendingOperationSendQueue } from '../../../../usecase/pendingOperationSendQueue';
import type { ScreenData } from '../../../../usecase/screenData';
import { ProjectItemDetailView } from './ProjectItemDetailView';

const createdIssueUrl = 'https://github.com/example/repository/issues/14';

const makeScreen = (): ScreenData => ({
  snapshot: { screenUrl: '/', revision: 1, pinnedAt: new Date(0) },
  project: {
    pjcode: 'project',
    name: 'Project',
    githubProjectUrl: 'https://github.com/example/project',
  },
  defaultNameWithOwner: 'example/repository',
  issueOperationsEnabled: true,
  stories: [],
  rejectedOperationCount: 0,
  items: [
    {
      projectItemId: 'item',
      kind: 'Issue',
      number: 1,
      title: 'Item',
      status: 'Todo by human',
      storyOptionId: null,
      agent: null,
      nextActionDate: null,
      nextActionHour: null,
      updatedAt: new Date(0),
      isClosed: false,
      assigneeLogins: [],
      dependedIssueUrls: [],
      statusLabelTargetStatus: null,
      hasStatusLabelMismatch: false,
      repositoryNameWithOwner: 'example/repository',
    },
  ],
  itemDetail: {
    projectItemId: 'item',
    detail: {
      projectItemId: 'item',
      body: 'Description body',
      updatedAt: new Date(0),
      title: 'Item',
      url: 'https://github.com/example/item',
      pullRequest: null,
    },
    comments: [
      {
        commentId: 'comment-1',
        projectItemId: 'item',
        author: 'owner',
        body: 'Please investigate this failure',
        createdAt: new Date(0),
      },
    ],
  },
});

type ScreenDataWithDefaultNameWithOwner = ScreenData & {
  defaultNameWithOwner: string;
};

const makeScreenWithDefaultRepository =
  (): ScreenDataWithDefaultNameWithOwner => ({
    ...makeScreen(),
    defaultNameWithOwner: 'default-owner/default-repository',
  });

const renderView = async (
  onSubmit: (action: unknown) => Promise<boolean>,
  createdTaskUrls: string[] = [],
) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ProjectItemDetailView
        screen={makeScreen()}
        projectItemId="item"
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={onSubmit}
        createdTaskUrls={createdTaskUrls}
      />,
    );
  });
  return { container, root };
};

const renderViewWithScreen = async (
  screen: ScreenData,
  onSubmit: (action: unknown) => Promise<boolean>,
) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <ProjectItemDetailView
        screen={screen}
        projectItemId="item"
        foldSettings={{ oldestCount: 2, latestCount: 2 }}
        onSubmit={onSubmit}
        createdTaskUrls={[]}
      />,
    );
  });
  return { container, root };
};

const flush = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
};

describe('ProjectItemCommentCreateTask', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('enqueues exactly one CreateTaskStatus with the repository and title, without changing the displayed comment before submit', async () => {
    const onSubmit = vi.fn(async () => true);
    const { container, root } = await renderView(onSubmit);
    const displayedCommentBeforeSubmit =
      container.querySelector('.console-comment p')?.textContent;
    const displayedCommentCountBeforeSubmit = container.querySelector(
      '[data-v2-comment-panel="true"] h2',
    )?.textContent;
    expect(displayedCommentBeforeSubmit).toBe(
      'Please investigate this failure',
    );
    expect(displayedCommentCountBeforeSubmit).toBe('Comments 1');
    const createTaskButton = container.querySelector<HTMLButtonElement>(
      '[data-action="CreateTaskStatus"]',
    );
    expect(createTaskButton).not.toBeNull();
    await act(async () => {
      createTaskButton?.click();
    });
    expect(container.querySelector('.console-comment p')?.textContent).toBe(
      displayedCommentBeforeSubmit,
    );
    expect(
      container.querySelector('[data-v2-comment-panel="true"] h2')?.textContent,
    ).toBe(displayedCommentCountBeforeSubmit);

    const title = container.querySelector<HTMLInputElement>(
      '[aria-label="Task title"]',
    );
    expect(title).not.toBeNull();
    if (title) {
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set;
        setValue?.call(title, 'Task from comment');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    const submit = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Create task',
    );
    expect(submit).not.toBeUndefined();
    await act(async () => {
      submit?.click();
    });
    await flush();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledWith({
      type: 'CreateTaskStatus',
      nameWithOwner: 'example/repository',
      title: 'Task from comment',
      commentBody: 'Please investigate this failure',
      itemUrl: 'https://github.com/example/item',
      itemTitle: 'Item',
    });
    root.unmount();
  });

  it('closes the create-task form on submit without waiting for the send to settle', async () => {
    const onSubmit = vi.fn(() => new Promise<boolean>(() => undefined));
    const { container, root } = await renderView(onSubmit);
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-action="CreateTaskStatus"]')
        ?.click();
    });
    const title = container.querySelector<HTMLInputElement>(
      '[aria-label="Task title"]',
    );
    expect(title).not.toBeNull();
    if (title) {
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set;
        setValue?.call(title, 'Task from comment');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    const submit = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Create task',
    );
    expect(submit).not.toBeUndefined();
    await act(async () => {
      submit?.click();
    });
    await flush();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(container.querySelector('[aria-label="Task title"]')).toBeNull();
    root.unmount();
  });

  it('enqueues a CreateTaskStatus for the project default repository when created from a comment', async () => {
    const onSubmit = vi.fn(async () => true);
    const { container, root } = await renderViewWithScreen(
      makeScreenWithDefaultRepository(),
      onSubmit,
    );
    await act(async () => {
      container
        .querySelector<HTMLButtonElement>('[data-action="CreateTaskStatus"]')
        ?.click();
    });

    const title = container.querySelector<HTMLInputElement>(
      '[aria-label="Task title"]',
    );
    expect(title).not.toBeNull();
    if (title) {
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set;
        setValue?.call(title, 'Task from comment');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    await act(async () => {
      Array.from(container.querySelectorAll('button'))
        .find((button) => button.textContent === 'Create task')
        ?.click();
    });
    await flush();

    expect(onSubmit).toHaveBeenCalledWith({
      type: 'CreateTaskStatus',
      nameWithOwner: 'default-owner/default-repository',
      title: 'Task from comment',
      commentBody: 'Please investigate this failure',
      itemUrl: 'https://github.com/example/item',
      itemTitle: 'Item',
    });
    root.unmount();
  });

  it('disables task creation when the screen has no default repository', async () => {
    const onSubmit = vi.fn(async () => true);
    const { container, root } = await renderViewWithScreen(
      { ...makeScreen(), defaultNameWithOwner: null },
      onSubmit,
    );

    const createTaskButton = container.querySelector<HTMLButtonElement>(
      '[data-action="CreateTaskStatus"]',
    );
    expect(createTaskButton).not.toBeNull();
    expect(createTaskButton).toHaveProperty('disabled', true);
    await act(async () => {
      createTaskButton?.click();
    });

    expect(container.querySelector('[aria-label="Task title"]')).toBeNull();
    expect(onSubmit).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'CreateTaskStatus' }),
    );
    root.unmount();
  });

  it.each(['', '   '])(
    'does not submit a CreateTaskStatus when the task title is blank (%j)',
    async (blankTitle) => {
      const onSubmit = vi.fn(async () => true);
      const { container, root } = await renderView(onSubmit);
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>('[data-action="CreateTaskStatus"]')
          ?.click();
      });
      const title = container.querySelector<HTMLInputElement>(
        '[aria-label="Task title"]',
      );
      expect(title).not.toBeNull();
      if (title) {
        await act(async () => {
          const setValue = Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            'value',
          )?.set;
          setValue?.call(title, blankTitle);
          title.dispatchEvent(new Event('input', { bubbles: true }));
        });
      }
      const submit = Array.from(container.querySelectorAll('button')).find(
        (button) => button.textContent === 'Create task',
      );
      expect(submit).not.toBeUndefined();
      expect(submit).toHaveProperty('disabled', true);
      await act(async () => submit?.click());
      expect(onSubmit).not.toHaveBeenCalled();
      root.unmount();
    },
  );

  it('saves the created task URL from the send queue as a notice for the item', async () => {
    const operation = {
      operationId: 'operation-1',
      projectItemId: 'item',
      state: 'Queued' as const,
      attemptCount: 0,
      rejectionReason: null,
      createdAt: new Date(0),
      kind: 'CreateTaskStatus' as const,
      value: {
        nameWithOwner: 'example/repository',
        title: 'Task from comment',
      },
    };
    const operations = [operation];
    const saved: unknown[] = [];
    const localStore = {
      pendingOperationRepository: {
        listByProject: vi.fn(async () => operations),
        find: vi.fn(),
        save: vi.fn(),
        delete: vi.fn(),
      },
      createdTaskNoticeRepository: {
        save: vi.fn(async (_pjcode: string, notice: unknown) => {
          saved.push(notice);
        }),
        listByProjectItem: vi.fn(),
        deleteByProjectItem: vi.fn(),
      },
    } as never;
    const serverGateway = {
      submitOperation: vi.fn(async () => ({
        kind: 'applied' as const,
        createdIssueUrl,
      })),
    } as never;
    await pendingOperationSendQueue({
      localStore,
      serverGateway,
      clock: { now: () => new Date() },
    })('project');
    expect(saved).toEqual([{ projectItemId: 'item', createdIssueUrl }]);
  });

  it('shows the created issue URL after the server reports it for the operation', async () => {
    const onSubmit = vi.fn(async () => true);
    const { container, root } = await renderView(onSubmit, [createdIssueUrl]);

    expect(container.querySelector('[role="status"]')?.textContent).toContain(
      createdIssueUrl,
    );
    root.unmount();
  });

  it('restores the server comment after rejection and continues with another queued operation', async () => {
    const onSubmit = vi
      .fn<() => Promise<boolean>>()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    const { container, root } = await renderView(onSubmit);
    const createTaskButton = container.querySelector<HTMLButtonElement>(
      '[data-action="CreateTaskStatus"]',
    );
    expect(createTaskButton).not.toBeNull();
    await act(async () => {
      createTaskButton?.click();
    });
    const title = container.querySelector<HTMLInputElement>(
      '[aria-label="Task title"]',
    );
    expect(title).not.toBeNull();
    if (title) {
      await act(async () => {
        const setValue = Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          'value',
        )?.set;
        setValue?.call(title, 'Task from comment');
        title.dispatchEvent(new Event('input', { bubbles: true }));
      });
    }
    const submit = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Create task',
    );
    expect(submit).not.toBeUndefined();
    await act(async () => {
      submit?.click();
    });
    await flush();

    expect(container.textContent).toContain('Please investigate this failure');
    const comment = container.querySelector<HTMLTextAreaElement>(
      'textarea[placeholder="Leave a comment…"]',
    );
    expect(comment).not.toBeNull();
    await act(async () => {
      comment?.dispatchEvent(new Event('input', { bubbles: true }));
      Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
        .find((button) => button.textContent === 'Comment')
        ?.click();
    });
    await flush();
    expect(onSubmit).toHaveBeenCalledTimes(2);
    root.unmount();
  });
});
