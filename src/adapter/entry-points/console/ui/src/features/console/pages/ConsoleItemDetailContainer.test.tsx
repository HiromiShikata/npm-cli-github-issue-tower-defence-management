import { act, fireEvent, render, waitFor } from '@testing-library/react';
import { CONSOLE_ACTION_DELIVERY_STORAGE_KEY } from '../hooks/consoleActionDelivery';
import {
  ConsoleActionPartiallySentError,
  type ConsoleOfflinePayload,
  useConsoleActionQueue,
} from '../hooks/useConsoleActionQueue';
import type { ConsoleCaches } from '../hooks/useConsoleCaches';
import {
  buildTriageRequest,
  type ConsoleOperationsApi,
  TRIAGE_OPERATION_PATH,
  useConsoleOperations,
} from '../hooks/useConsoleOperations';
import { useConsoleOverlay } from '../hooks/useConsoleOverlay';
import {
  COMMENT_OPERATION_PATH,
  SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
} from '../lib/consoleApi';
import { ResourceCache } from '../lib/resourceCache';
import { colorFromEnum } from '../logic/colors';
import {
  clearConsoleItemOpenTimesForTest,
  readConsoleItemOpenedAt,
} from '../logic/consoleItemOpenTimes';
import { AWAITING_WORKSPACE_NAME } from '../logic/operations';
import type {
  ConsoleChangedFile,
  ConsoleComment,
  ConsoleListItem,
  ConsoleRelatedPullRequest,
  ConsoleStoryColorSource,
} from '../logic/types';
import {
  consoleAgentOptionsFixture,
  consoleChangedFilesFixture,
  consoleListItemsFixture,
  consoleRelatedPullRequestsFixture,
  consoleStatusOptionsFixture,
  consoleStoryColorsFixture,
  consoleStoryOptionsFixture,
} from '../testing/fixtures';
import {
  ConsoleItemDetailContainer,
  type ConsoleItemDetailContainerProps,
} from './ConsoleItemDetailContainer';

const prItem = consoleListItemsFixture[0];
const issueItem = consoleListItemsFixture[2];

type CachesOverrides = {
  relatedPrs?: ConsoleRelatedPullRequest[];
  prFiles?: ConsoleChangedFile[];
  relatedPrsNeverResolve?: boolean;
  body?: string;
  comments?: (ConsoleComment & { id: number })[];
};

const buildCaches = (overrides: CachesOverrides = {}): ConsoleCaches => {
  const client = {
    fetchItemBody: async () => overrides.body ?? '# body',
    fetchComments: async () => overrides.comments ?? [],
    fetchPrFiles: async () => overrides.prFiles ?? [],
    fetchPrCommits: async () => [],
    fetchRelatedPrs: async () =>
      overrides.relatedPrsNeverResolve === true
        ? new Promise<ConsoleRelatedPullRequest[]>(() => {})
        : (overrides.relatedPrs ?? []),
    fetchIssueState: async () => ({
      state: 'open',
      merged: false,
      isPullRequest: true,
      title: 'Container fixture title',
      stateReason: '',
    }),
    fetchPullRequestStatus: async () => ({
      found: true,
      isConflicted: false,
      mergeableStatus: 'MERGEABLE' as const,
      isPassedAllCiJob: true,
      isCiStateSuccess: true,
      isBranchOutOfDate: false,
      missingRequiredCheckNames: [],
    }),
  };
  return {
    client,
    body: new ResourceCache(client.fetchItemBody),
    comments: new ResourceCache(client.fetchComments),
    files: new ResourceCache(client.fetchPrFiles),
    commits: new ResourceCache(client.fetchPrCommits),
    relatedPrs: new ResourceCache(client.fetchRelatedPrs),
    state: new ResourceCache(client.fetchIssueState),
    prStatus: new ResourceCache(client.fetchPullRequestStatus),
  };
};

const buildOperations = (): ConsoleOperationsApi => {
  const operations = {
    reviewPullRequest: jest.fn(async () => {}),
    setNextActionDate: jest.fn(async () => {}),
    setNextActionDateValue: jest.fn(async () => {}),
    setNextActionHourValue: jest.fn(async () => {}),
    setStory: jest.fn(async () => {}),
    setAgent: jest.fn(async () => {}),
    setStatus: jest.fn(async () => {}),
    setInTmuxByHuman: jest.fn(async () => {}),
    closeIssue: jest.fn(async () => {}),
    okAndMoveToAwaitingWorkspace: jest.fn(async () => {}),
    addComment: jest.fn(async () => ({
      id: 1,
      author: 'HiromiShikata',
      body: 'comment body',
      createdAt: '2026-06-19T11:58:00.000Z',
    })),
    addCommentAndMoveToAwaitingWorkspace: jest.fn(async () => ({
      id: 1,
      author: 'HiromiShikata',
      body: 'comment body',
      createdAt: '2026-06-19T11:58:00.000Z',
    })),
    uploadAttachment: jest.fn(async () => ''),
    addInlineReviewComment: jest.fn(async () => {}),
    issueRename: jest.fn(async () => {}),
    deleteAllComments: jest.fn(async () => {}),
    setDependedIssueUrl: jest.fn(async () => {}),
    replaceDependedIssueUrl: jest.fn(async () => {}),
  };
  return operations;
};

type OperationsWithAtomicAwaitingWorkspace = ConsoleOperationsApi & {
  addCommentAndMoveToAwaitingWorkspace: jest.Mock;
};

const buildOperationsWithAtomicAwaitingWorkspace = (
  addCommentAndMoveToAwaitingWorkspace: jest.Mock,
): OperationsWithAtomicAwaitingWorkspace => ({
  ...buildOperations(),
  addCommentAndMoveToAwaitingWorkspace,
});

const findCommentsPanelToggle = (container: HTMLElement): HTMLElement => {
  const toggle = Array.from(
    container.querySelectorAll('.console-panel-toggle'),
  ).find((element) =>
    element
      .querySelector('.console-panel-title')
      ?.textContent?.startsWith('Comments'),
  );
  if (toggle === undefined) {
    throw new Error('Comments panel toggle is not rendered');
  }
  return toggle as HTMLElement;
};

describe('ConsoleItemDetailContainer', () => {
  it.each([
    [
      'Comment & Close',
      (view: ReturnType<typeof render>) => {
        fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
          target: { value: 'offline close note' },
        });
        fireEvent.click(view.getByText('Comment & Close'));
      },
      0,
      2500,
      2,
    ],
    [
      'OK & Close',
      (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('OK & Close'));
      },
      0,
      2500,
      2,
    ],
  ] as const)(
    'captures press-time timing only on the comment payload for %s',
    (_name, press, openedAtMs, pressedAtMs, expectedPayloadCount) => {
      const now = jest
        .spyOn(Date, 'now')
        .mockReturnValueOnce(openedAtMs)
        .mockReturnValueOnce(pressedAtMs);
      const onQueueAction = jest.fn();
      const view = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches()}
          operations={buildOperations()}
          pjcode="acme"
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );
      press(view);

      const payloads = onQueueAction.mock.calls[0]?.[0].offline;
      expect(payloads).toHaveLength(expectedPayloadCount);
      expect(payloads?.[0]?.requestBody).toEqual(
        expect.objectContaining({
          openedToActionMs: pressedAtMs - openedAtMs,
          elapsedAction:
            _name === 'OK & Close' ? 'ok_and_close' : 'comment_and_close',
        }),
      );
      expect(payloads?.[1]?.requestBody).not.toEqual(
        expect.objectContaining({
          openedToActionMs: expect.anything(),
          elapsedAction: expect.anything(),
        }),
      );
      now.mockRestore();
    },
  );

  it('holds an offline comment with press-time timing and preserves it after the clock advances', async () => {
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(3501);
    const onOfflineActionsCreate = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn
        onOfflineActionsCreate={onOfflineActionsCreate}
      />,
    );
    fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
      target: { value: 'held while offline' },
    });
    fireEvent.click(view.getByText('Comment'));
    now.mockReturnValue(99_999);

    await waitFor(() => expect(onOfflineActionsCreate).toHaveBeenCalled());
    expect(
      onOfflineActionsCreate.mock.calls[0][0].payloads[0].requestBody,
    ).toEqual(
      expect.objectContaining({
        openedToActionMs: 2501,
        elapsedAction: 'comment',
      }),
    );
    now.mockRestore();
  });

  it('does not add timing keys when the item has no recorded open time', () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(5000);
    const onQueueAction = jest.fn();
    const view = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        pjcode="acme"
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    clearConsoleItemOpenTimesForTest();
    fireEvent.click(view.getByText('+1h'));
    expect(onQueueAction.mock.calls[0]?.[0].offline[0].requestBody).not.toEqual(
      expect.objectContaining({
        openedToActionMs: expect.anything(),
        elapsedAction: expect.anything(),
      }),
    );
    now.mockRestore();
  });

  // now = 2026-06-19T12:00:00Z; hour snoozes record the target UTC hour,
  // date snoozes record the target Next Action Date.
  it.each([
    ['+1h', 'snooze_1hour', '13'],
    ['+3h', 'snooze_3hours', '15'],
    ['+6h', 'snooze_6hours', '18'],
    ['+1d', 'snooze_1day', '2026-06-20'],
    ['+2d', 'snooze_2days', '2026-06-21'],
    ['+3d', 'snooze_3days', '2026-06-22'],
    ['+5d', 'snooze_5days', '2026-06-24'],
    ['+1w skip', 'snooze_1week', '2026-06-26'],
    ['+1mo', 'snooze_1month', '2026-07-19'],
  ] as const)(
    'records the action id and resulting value for snooze %s',
    async (buttonText, action, value) => {
      const now = jest
        .spyOn(Date, 'now')
        .mockReturnValue(Date.parse('2026-06-19T12:00:00.000Z'));
      const operations = buildOperations();
      const onQueueAction = jest.fn();
      const view = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches()}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );
      fireEvent.click(view.getByRole('button', { name: buttonText }));
      await onQueueAction.mock.calls[0][0].commit();
      const record = (operations.setNextActionDate as jest.Mock).mock
        .calls[0][4];
      expect(record).toEqual({ action, value });
      now.mockRestore();
    },
  );

  it('records the item URL open time when the item detail opens', () => {
    jest.spyOn(Date, 'now').mockReturnValue(123_456);
    clearConsoleItemOpenTimesForTest();

    render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    expect(readConsoleItemOpenedAt(prItem.url)).toBe(123_456);
    jest.restoreAllMocks();
  });

  it('queues the review action and commits it through the operations api for a PR item', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    await waitFor(() => {
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    });
    fireEvent.click(getByText('Approve & Merge'));
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({ type: 'review', action: 'approve_and_merge' });
    expect(input.item).toBe(prItem);
    expect(operations.reviewPullRequest).not.toHaveBeenCalled();
    input.commit();
    expect(operations.reviewPullRequest).toHaveBeenCalledWith(
      prItem,
      prItem.url,
      'approve_and_merge',
      [],
      expect.any(String),
      expect.any(Number),
      { action: 'approve_and_merge' },
    );
  });

  it('renders the comment input as soon as the item detail opens, without any interaction', () => {
    const { getByPlaceholderText } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    expect(getByPlaceholderText('Leave a comment…')).toBeInTheDocument();
  });

  it('puts a posted comment in the scrolling comment list and leaves the sticky dock holding only the input', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async (_item, body) => ({
      id: 2,
      author: 'HiromiShikata',
      body,
      createdAt: '2026-06-19T11:58:00.000Z',
    }));
    const { container, getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'The dock must not grow with every comment.' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(
        container.querySelector('.console-comment-list')?.textContent,
      ).toContain('The dock must not grow with every comment.');
    });
    expect(
      container.querySelector('.console-detail-dock')?.textContent,
    ).not.toContain('The dock must not grow with every comment.');
    expect(
      container.querySelectorAll('.console-detail-dock .console-comment')
        .length,
    ).toBe(0);
  });

  it('expands the comments panel of a pull request item by default and shows a posted comment', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async (_item, body) => ({
      id: 2,
      author: 'HiromiShikata',
      body,
      createdAt: '2026-06-19T11:58:00.000Z',
    }));
    const { container, getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(findCommentsPanelToggle(container).textContent).toContain(
        'Comments (0)',
      );
    });
    expect(
      findCommentsPanelToggle(container).getAttribute('aria-expanded'),
    ).toBe('true');

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Posted from the pull request item.' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(findCommentsPanelToggle(container).textContent).toContain(
        'Comments (1)',
      );
    });
    expect(
      findCommentsPanelToggle(container).getAttribute('aria-expanded'),
    ).toBe('true');
    expect(container.querySelector('.console-comment-list')).not.toBeNull();
  });

  it('keeps a reader-collapsed comments panel collapsed after a comment is posted on an issue item', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async (_item, body) => ({
      id: 2,
      author: 'HiromiShikata',
      body,
      createdAt: '2026-06-19T11:58:00.000Z',
    }));
    const { container, getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(findCommentsPanelToggle(container).textContent).toContain(
        'Comments (0)',
      );
    });
    fireEvent.click(findCommentsPanelToggle(container));
    expect(
      findCommentsPanelToggle(container).getAttribute('aria-expanded'),
    ).toBe('false');

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Posted from the issue item.' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(findCommentsPanelToggle(container).textContent).toContain(
        'Comments (1)',
      );
    });
    expect(
      findCommentsPanelToggle(container).getAttribute('aria-expanded'),
    ).toBe('false');
    expect(container.querySelector('.console-comment-list')).toBeNull();
  });

  it('shows Approve for an issue item from the generated related open pull request urls before the related pull requests are fetched', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const bakedPullRequestUrl =
      'https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/pull/1372';
    const itemWithBakedPullRequest = {
      ...issueItem,
      relatedOpenPullRequestUrls: [bakedPullRequestUrl],
    };
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={itemWithBakedPullRequest}
        caches={buildCaches({ relatedPrsNeverResolve: true })}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    expect(getByText('Approve & Merge')).toBeInTheDocument();
    fireEvent.click(getByText('Approve & Merge'));
    const input = onQueueAction.mock.calls[0][0];
    input.commit();
    expect(operations.reviewPullRequest).toHaveBeenCalledWith(
      itemWithBakedPullRequest,
      bakedPullRequestUrl,
      'approve_and_merge',
      [],
      expect.any(String),
      expect.any(Number),
      { action: 'approve_and_merge' },
    );
  });

  it('disables Reject until an inline comment is entered and then commits it as the request-changes review', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const {
      container,
      findByRole,
      getAllByRole,
      getByPlaceholderText,
      getByText,
    } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches({ prFiles: consoleChangedFilesFixture })}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('Reject')).toBeInTheDocument();
    });
    expect(getByText('Reject')).toBeDisabled();

    const fileRow = await findByRole('button', {
      name: new RegExp(
        consoleChangedFilesFixture[0].path.split('/').at(-1) ?? '',
      ),
    });
    fireEvent.click(fileRow);
    const commentButton = getAllByRole('button', {
      name: /^Comment on line/,
    })[0];
    fireEvent.click(commentButton);
    fireEvent.change(
      getByPlaceholderText('Leave a review comment on this line…'),
      { target: { value: 'Please rename this variable.' } },
    );
    const submitButton = container.querySelector(
      '.console-diff-composer-submit',
    );
    fireEvent.click(submitButton as Element);

    await waitFor(() => {
      expect(getByText('Reject')).not.toBeDisabled();
    });

    fireEvent.click(getByText('Reject'));
    const rejectInput = onQueueAction.mock.calls.at(-1)?.[0];
    expect(rejectInput.kind).toEqual({
      type: 'review',
      action: 'request_changes',
    });
    rejectInput.commit();
    const reviewCall = (
      operations.reviewPullRequest as jest.Mock
    ).mock.calls.at(-1);
    expect(reviewCall?.[2]).toBe('request_changes');
    expect(reviewCall?.[3]).toEqual([
      {
        path: consoleChangedFilesFixture[0].path,
        line: expect.any(Number),
        side: expect.stringMatching(/LEFT|RIGHT/),
        body: 'Please rename this variable.',
      },
    ]);
  });

  it('passes onSubmitAndMoveToAwaitingWorkspace to the composer when statusOptions includes Awaiting Workspace', () => {
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    expect(getByText('Comment & Awaiting Workspace')).toBeInTheDocument();
  });

  it('does not pass onSubmitAndMoveToAwaitingWorkspace to the composer when statusOptions does not include Awaiting Workspace', () => {
    const statusOptionsWithoutAwaitingWorkspace =
      consoleStatusOptionsFixture.filter(
        (o) => o.name !== AWAITING_WORKSPACE_NAME,
      );
    const { queryByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={statusOptionsWithoutAwaitingWorkspace}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    expect(queryByText('Comment & Awaiting Workspace')).toBeNull();
  });

  it('clicking Comment & Awaiting Workspace queues exactly one action whose commit atomically posts the comment and the status through addCommentAndMoveToAwaitingWorkspace', async () => {
    const postedComment = {
      author: 'HiromiShikata',
      body: 'test comment body',
      createdAt: '2026-06-19T11:58:00.000Z',
    };
    const addCommentAndMoveToAwaitingWorkspace = jest.fn(
      async () => postedComment,
    );
    const operations = buildOperationsWithAtomicAwaitingWorkspace(
      addCommentAndMoveToAwaitingWorkspace,
    );
    const onQueueAction = jest.fn();
    const { container, getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'test comment body' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({
      type: 'set_status',
      optionName: AWAITING_WORKSPACE_NAME,
    });
    expect(input.item).toBe(issueItem);
    expect(input.overlayPatch).toEqual({
      done: true,
      status: { name: 'Awaiting Workspace', color: 'BLUE' },
    });
    expect(addCommentAndMoveToAwaitingWorkspace).not.toHaveBeenCalled();
    expect(operations.addComment).not.toHaveBeenCalled();
    expect(operations.setStatus).not.toHaveBeenCalled();

    await input.commit();

    expect(addCommentAndMoveToAwaitingWorkspace).toHaveBeenCalledWith(
      issueItem,
      'test comment body',
      { id: 'd1c19cce', name: 'Awaiting Workspace', color: 'BLUE' },
      undefined,
      expect.any(Number),
      { action: 'comment_and_awaiting_workspace', value: 'Awaiting Workspace' },
    );
    expect(operations.addComment).not.toHaveBeenCalled();
    expect(operations.setStatus).not.toHaveBeenCalled();
    expect(onQueueAction).toHaveBeenCalledTimes(1);

    await waitFor(() => {
      expect(
        container.querySelector('.console-comment-list')?.textContent,
      ).toContain('test comment body');
    });
  });

  it('passes a revertAdvance callback on the Comment & Awaiting Workspace queue action that restores the draft typed at click time via onCommentDraftChange', async () => {
    const operations = buildOperations();
    const onCommentDraftChange = jest.fn();
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCommentDraftChange={onCommentDraftChange}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'should survive undo' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    onCommentDraftChange.mockClear();

    expect(typeof input.revertAdvance).toBe('function');
    input.revertAdvance();

    expect(onCommentDraftChange).toHaveBeenCalledWith('should survive undo');
  });

  it('undo merges the restored comment with newer text already persisted for the item', async () => {
    localStorage.setItem(
      'console-comment-drafts',
      JSON.stringify([[issueItem.projectItemId, 'follow-up words']]),
    );
    const operations = buildOperations();
    const onCommentDraftChange = jest.fn();
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
        onCommentDraftChange={onCommentDraftChange}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'first text' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));
    const input = onQueueAction.mock.calls[0][0];
    onCommentDraftChange.mockClear();

    input.revertAdvance();

    expect(onCommentDraftChange).toHaveBeenCalledWith(
      'first text\n\nfollow-up words',
    );
    localStorage.removeItem('console-comment-drafts');
  });

  it('does not call addCommentAndMoveToAwaitingWorkspace merely from clicking Comment & Awaiting Workspace; only the queued commit triggers it', async () => {
    let resolveAddCommentAndMoveToAwaitingWorkspace: (() => void) | undefined;
    const addCommentAndMoveToAwaitingWorkspace = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveAddCommentAndMoveToAwaitingWorkspace = () =>
            resolve({
              author: 'HiromiShikata',
              body: 'test comment body',
              createdAt: '2026-06-19T11:58:00.000Z',
            });
        }),
    );
    const operations = buildOperationsWithAtomicAwaitingWorkspace(
      addCommentAndMoveToAwaitingWorkspace,
    );
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'test comment body' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({
      type: 'set_status',
      optionName: AWAITING_WORKSPACE_NAME,
    });
    expect(addCommentAndMoveToAwaitingWorkspace).not.toHaveBeenCalled();

    const commitPromise = input.commit();
    await waitFor(() => {
      expect(addCommentAndMoveToAwaitingWorkspace).toHaveBeenCalled();
    });
    resolveAddCommentAndMoveToAwaitingWorkspace?.();
    await commitPromise;
  });

  it.each<[string, Error]>([
    ['comment POST failing', new Error('comment post failed')],
    [
      'status POST failing after the comment already posted',
      new Error('status post failed after comment already posted'),
    ],
  ])(
    'invoking commit calls onCommentError and rejects the commit promise when addCommentAndMoveToAwaitingWorkspace fails from %s',
    async (_label, cause) => {
      const addCommentAndMoveToAwaitingWorkspace = jest.fn(async () => {
        throw cause;
      });
      const operations = buildOperationsWithAtomicAwaitingWorkspace(
        addCommentAndMoveToAwaitingWorkspace,
      );
      const onCommentError = jest.fn();
      const onQueueAction = jest.fn();
      const { getByPlaceholderText, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches()}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
          onCommentError={onCommentError}
        />,
      );
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'test comment body' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));

      expect(onQueueAction).toHaveBeenCalledTimes(1);
      const input = onQueueAction.mock.calls[0][0];

      await expect(input.commit()).rejects.toBe(cause);

      expect(onCommentError).toHaveBeenCalledWith(
        expect.any(String),
        String(cause),
      );
      expect(onQueueAction).toHaveBeenCalledTimes(1);
      expect(operations.addComment).not.toHaveBeenCalled();
      expect(operations.setStatus).not.toHaveBeenCalled();
    },
  );

  it('surfaces a message to onCommentError for the status-set phase failing after the comment already posted that differs from the message shown when the comment POST itself fails', async () => {
    const commentPostFailureCause = new Error('comment post failed');
    const statusSetFailureAfterCommentPostedCause = new Error(
      'status post failed after comment already posted',
    );

    const commitAndCaptureCommentErrorMessage = async (
      cause: Error,
    ): Promise<string> => {
      const addCommentAndMoveToAwaitingWorkspace = jest.fn(async () => {
        throw cause;
      });
      const operations = buildOperationsWithAtomicAwaitingWorkspace(
        addCommentAndMoveToAwaitingWorkspace,
      );
      const onCommentError = jest.fn();
      const onQueueAction = jest.fn();
      const { getByPlaceholderText, getByText, unmount } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches()}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
          onCommentError={onCommentError}
        />,
      );
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'test comment body' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));

      const input = onQueueAction.mock.calls[0][0];
      await expect(input.commit()).rejects.toBe(cause);
      expect(onCommentError).toHaveBeenCalledTimes(1);
      const message = onCommentError.mock.calls[0][0] as string;
      unmount();
      return message;
    };

    const commentPostFailureMessage = await commitAndCaptureCommentErrorMessage(
      commentPostFailureCause,
    );
    const statusSetFailureAfterCommentPostedMessage =
      await commitAndCaptureCommentErrorMessage(
        statusSetFailureAfterCommentPostedCause,
      );

    expect(statusSetFailureAfterCommentPostedMessage).not.toBe(
      commentPostFailureMessage,
    );
    expect(statusSetFailureAfterCommentPostedMessage).not.toBe(
      'Failed to post comment',
    );
  });

  it('does not call addCommentAndMoveToAwaitingWorkspace a second time when the operator retries after the status-set phase failed and the comment had already posted', async () => {
    const statusSetFailureAfterCommentPostedCause = new Error(
      'status post failed after comment already posted',
    );
    const addCommentAndMoveToAwaitingWorkspace = jest
      .fn()
      .mockRejectedValueOnce(statusSetFailureAfterCommentPostedCause)
      .mockResolvedValueOnce({
        author: 'HiromiShikata',
        body: 'test comment body',
        createdAt: '2026-06-19T11:58:00.000Z',
      });
    const operations = buildOperationsWithAtomicAwaitingWorkspace(
      addCommentAndMoveToAwaitingWorkspace,
    );
    const onCommentError = jest.fn();
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'test comment body' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    const input = onQueueAction.mock.calls[0][0];
    await expect(input.commit()).rejects.toBe(
      statusSetFailureAfterCommentPostedCause,
    );
    expect(addCommentAndMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);

    await input.commit();

    expect(addCommentAndMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
  });

  it('calls onAfterMoveToAwaitingWorkspace after a successful status-set retry following a status-set phase failure', async () => {
    const statusSetFailureAfterCommentPostedCause = new Error(
      'status post failed after comment already posted',
    );
    const addCommentAndMoveToAwaitingWorkspace = jest
      .fn()
      .mockRejectedValueOnce(statusSetFailureAfterCommentPostedCause);
    const onAfterMoveToAwaitingWorkspace = jest.fn(async () => {});
    const operations = {
      ...buildOperationsWithAtomicAwaitingWorkspace(
        addCommentAndMoveToAwaitingWorkspace,
      ),
      onAfterMoveToAwaitingWorkspace,
    };
    const onCommentError = jest.fn();
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'test comment body' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    const input = onQueueAction.mock.calls[0][0];
    await expect(input.commit()).rejects.toBe(
      statusSetFailureAfterCommentPostedCause,
    );
    expect(onAfterMoveToAwaitingWorkspace).not.toHaveBeenCalled();

    await input.commit();

    expect(operations.setStatus).toHaveBeenCalledTimes(1);
    expect(onAfterMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
  });

  it('resolves the retry commit and reports onCommentError, without rejecting, when onAfterMoveToAwaitingWorkspace rejects after a successful status-set retry following a status-set phase failure', async () => {
    const statusSetFailureAfterCommentPostedCause = new Error(
      'status post failed after comment already posted',
    );
    const onAfterMoveToAwaitingWorkspaceFailureCause = new Error(
      'onAfterMoveToAwaitingWorkspace failed after retry status-set succeeded',
    );
    const addCommentAndMoveToAwaitingWorkspace = jest
      .fn()
      .mockRejectedValueOnce(statusSetFailureAfterCommentPostedCause);
    const onAfterMoveToAwaitingWorkspace = jest.fn(async () => {
      throw onAfterMoveToAwaitingWorkspaceFailureCause;
    });
    const operations = {
      ...buildOperationsWithAtomicAwaitingWorkspace(
        addCommentAndMoveToAwaitingWorkspace,
      ),
      onAfterMoveToAwaitingWorkspace,
    };
    const onCommentError = jest.fn();
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCommentError={onCommentError}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'test comment body' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    const input = onQueueAction.mock.calls[0][0];
    await expect(input.commit()).rejects.toBe(
      statusSetFailureAfterCommentPostedCause,
    );
    onCommentError.mockClear();

    await expect(input.commit()).resolves.toBeUndefined();

    expect(operations.setStatus).toHaveBeenCalledTimes(1);
    expect(onAfterMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
    expect(onCommentError).toHaveBeenCalledTimes(1);
    expect(onCommentError).toHaveBeenCalledWith(
      expect.any(String),
      String(onAfterMoveToAwaitingWorkspaceFailureCause),
    );

    const message = onCommentError.mock.calls[0][0] as string;
    expect(message).not.toBe(
      `Comment already posted, but retrying the move to Awaiting Workspace status failed: ${String(onAfterMoveToAwaitingWorkspaceFailureCause)}`,
    );
    expect(message).not.toBe('Failed to post comment');
  });

  it('re-throws the error from addCommentAndMoveToAwaitingWorkspace once commit runs, so the composer shows the error state', async () => {
    const error = new Error('network failure');
    const addCommentAndMoveToAwaitingWorkspace = jest.fn(async () => {
      throw error;
    });
    const operations = buildOperationsWithAtomicAwaitingWorkspace(
      addCommentAndMoveToAwaitingWorkspace,
    );
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText, findByRole } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'test comment body' },
    });
    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({
      type: 'set_status',
      optionName: AWAITING_WORKSPACE_NAME,
    });

    await expect(input.commit()).rejects.toBe(error);

    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('network failure');
    expect(onQueueAction).toHaveBeenCalledTimes(1);
  });

  it('calls onCommentDraftChange with empty string before queuing the status change when Comment & Awaiting Workspace is clicked', async () => {
    const operations = buildOperations();
    const onCommentDraftChange = jest.fn();
    const onQueueAction = jest.fn();
    let draftClearedBeforeStatusQueued = false;
    let hasSetStatus = false;

    onCommentDraftChange.mockImplementation((draft: string) => {
      if (draft === '' && !hasSetStatus) {
        draftClearedBeforeStatusQueued = true;
      }
    });

    onQueueAction.mockImplementation((input: { kind: { type: string } }) => {
      if (input.kind.type === 'set_status') {
        hasSetStatus = true;
      }
    });

    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        initialCommentDraft="test comment body"
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCommentDraftChange={onCommentDraftChange}
      />,
    );

    fireEvent.click(getByText('Comment & Awaiting Workspace'));

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: { type: 'set_status', optionName: AWAITING_WORKSPACE_NAME },
        }),
      );
    });

    expect(draftClearedBeforeStatusQueued).toBe(true);
  });

  it('collects an inline comment on an issue related pull request diff, enables Reject, and submits it as the request-changes review for that pull request url', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const relatedPullRequest = consoleRelatedPullRequestsFixture[0];
    const issueItemWithRelatedPullRequest = {
      ...issueItem,
      relatedOpenPullRequestUrls: [relatedPullRequest.url],
    };
    const {
      container,
      findByRole,
      getAllByRole,
      getByPlaceholderText,
      getByText,
    } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItemWithRelatedPullRequest}
        caches={buildCaches({
          relatedPrs: [relatedPullRequest],
          prFiles: consoleChangedFilesFixture,
        })}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('Reject')).toBeInTheDocument();
    });
    expect(getByText('Reject')).toBeDisabled();

    const fileRow = await findByRole('button', {
      name: new RegExp(
        consoleChangedFilesFixture[0].path.split('/').at(-1) ?? '',
      ),
    });
    fireEvent.click(fileRow);

    const commentButton = getAllByRole('button', {
      name: /^Comment on line/,
    })[0];
    fireEvent.click(commentButton);

    fireEvent.change(
      getByPlaceholderText('Leave a review comment on this line…'),
      { target: { value: 'Please rename this variable.' } },
    );
    const submitButton = container.querySelector(
      '.console-diff-composer-submit',
    );
    expect(submitButton).not.toBeNull();
    fireEvent.click(submitButton as Element);

    await waitFor(() => {
      expect(getByText('Reject')).not.toBeDisabled();
    });
    expect(operations.addInlineReviewComment).not.toHaveBeenCalled();

    fireEvent.click(getByText('Reject'));
    const rejectInput = onQueueAction.mock.calls.at(-1)?.[0];
    expect(rejectInput.kind).toEqual({
      type: 'review',
      action: 'request_changes',
    });
    rejectInput.commit();
    const reviewCall = (
      operations.reviewPullRequest as jest.Mock
    ).mock.calls.at(-1);
    expect(reviewCall?.[1]).toBe(relatedPullRequest.url);
    expect(reviewCall?.[2]).toBe('request_changes');
    expect(reviewCall?.[3]).toEqual([
      {
        path: consoleChangedFilesFixture[0].path,
        line: expect.any(Number),
        side: expect.stringMatching(/LEFT|RIGHT/),
        body: 'Please rename this variable.',
      },
    ]);
    expect(reviewCall?.[3][0].body).not.toBe('');
  });

  it('routes delete-all-comments through onQueueAction with the correct kind and commit', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('⚠')).toBeInTheDocument();
    });

    fireEvent.click(getByText('⚠'));
    fireEvent.click(getByText('Delete All Comments'));

    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({ type: 'delete_all_comments' });
    expect(input.item).toBe(issueItem);
    expect(operations.deleteAllComments).not.toHaveBeenCalled();

    await input.commit();
    expect(operations.deleteAllComments).toHaveBeenCalledWith(
      issueItem,
      expect.any(String),
    );
  });

  it('surfaces errors from deleteAllComments via the queue rather than swallowing them', async () => {
    const operations = buildOperations();
    const error = new Error('GitHub API failure');
    (operations.deleteAllComments as jest.Mock).mockRejectedValue(error);
    const onQueueAction = jest.fn();
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('⚠')).toBeInTheDocument();
    });

    fireEvent.click(getByText('⚠'));
    fireEvent.click(getByText('Delete All Comments'));

    const input = onQueueAction.mock.calls[0][0];
    await expect(input.commit()).rejects.toThrow('GitHub API failure');
  });

  it('queues the set_story action when a story option is selected', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByRole, getByTitle } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const storySelect = getByRole('combobox', { name: 'Set story' });
    fireEvent.change(storySelect, { target: { value: '28415d6c' } });
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({
      type: 'set_story',
      optionName: 'regular / workflow improvement',
    });
    expect(input.item).toBe(issueItem);
    expect(operations.setStory).not.toHaveBeenCalled();
    input.commit();
    expect(operations.setStory).toHaveBeenCalledWith(
      issueItem,
      {
        id: '28415d6c',
        name: 'regular / workflow improvement',
        color: 'GRAY',
      },
      expect.any(String),
      expect.any(Number),
      { action: 'set_story', value: 'regular / workflow improvement' },
    );
  });

  it('queues the set_story action with an overlayPatch that carries the selected story option id alongside its name and color', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByRole, getByTitle } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const storySelect = getByRole('combobox', { name: 'Set story' });
    fireEvent.change(storySelect, { target: { value: '28415d6c' } });
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.overlayPatch).toEqual({
      done: true,
      story: {
        id: '28415d6c',
        name: 'regular / workflow improvement',
        color: 'GRAY',
      },
    });
  });

  it('resolves the displayed story color by the story option id rather than by the story display name', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const storyColorsKeyedByNameAndById: ConsoleStoryColorSource = {
      'TDPM Console port': { color: 'RED' },
      'story-option-resolved-by-id': { color: 'PURPLE' },
    };
    const { container } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={[]}
        storyColors={storyColorsKeyedByNameAndById}
        storyName="TDPM Console port"
        storyOptionId="story-option-resolved-by-id"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    const dot = container.querySelector('.console-story-dot') as HTMLElement;
    expect(dot).toHaveStyle({ backgroundColor: colorFromEnum('PURPLE').dot });
    expect(dot.style.backgroundColor).not.toBe(colorFromEnum('RED').dot);
  });

  it('pre-selects the story dropdown by the resolved story option id, not by the first same-named option, when two story options share a display name', () => {
    const collidingStoryOptions = [
      { id: 'story_1', name: 'regular / A', color: 'BLUE' as const },
      { id: 'story_2', name: 'regular / A', color: 'RED' as const },
    ];
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByRole, getByTitle } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={collidingStoryOptions}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="regular / A"
        storyOptionId="story_2"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const storySelect = getByRole('combobox', {
      name: 'Set story',
    }) as HTMLSelectElement;
    expect(storySelect.value).toBe('story_2');
  });

  it('queues the set_agent action when an agent option is selected', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByRole, getByTitle } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={consoleAgentOptionsFixture}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const agentSelect = getByRole('combobox', { name: 'Set agent' });
    fireEvent.change(agentSelect, { target: { value: '95c55dd3' } });
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({ type: 'set_agent', optionName: 'developer' });
    expect(input.item).toBe(issueItem);
    expect(operations.setAgent).not.toHaveBeenCalled();
    input.commit();
    expect(operations.setAgent).toHaveBeenCalledWith(
      issueItem,
      {
        id: '95c55dd3',
        name: 'developer',
        color: 'GRAY',
      },
      expect.any(String),
      expect.any(Number),
      { action: 'set_agent', value: 'developer' },
    );
  });

  it('pre-selects the agent dropdown by the item agentOptionId rather than by the agent display name', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const duplicateNameAgentOptions = [
      { id: 'agent-first', name: 'developer', color: 'GRAY' as const },
      { id: 'agent-second', name: 'developer', color: 'BLUE' as const },
    ];
    const itemWithAgentOptionId = {
      ...issueItem,
      agent: 'developer',
      agentOptionId: 'agent-second',
    };
    const { getByRole, getByTitle } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={itemWithAgentOptionId}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={duplicateNameAgentOptions}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.click(getByTitle('Change agent or story'));
    const agentSelect = getByRole('combobox', {
      name: 'Set agent',
    }) as HTMLSelectElement;
    expect(agentSelect.value).toBe('agent-second');
  });

  it('provides overlayPatch with done and status when ok & Awaiting Workspace is triggered', () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    fireEvent.click(getByText('ok & Awaiting Workspace'));
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const input = onQueueAction.mock.calls[0][0];
    expect(input.overlayPatch).toEqual({
      done: true,
      status: { name: 'Awaiting Workspace', color: 'BLUE' },
    });
  });

  it('forwards elapsed timing to addComment when Comment & Close has no project code', async () => {
    const operations = buildOperations();
    const { container, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        pjcode={null}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.change(
      container.querySelector('.console-composer-input') as HTMLTextAreaElement,
      { target: { value: 'closing comment' } },
    );
    fireEvent.click(getByText('Comment & Close'));
    await waitFor(() =>
      expect(operations.addComment).toHaveBeenCalledWith(
        issueItem,
        'closing comment',
        expect.any(String),
        expect.any(Number),
        { action: 'comment_and_close' },
      ),
    );
  });

  it('clicking Comment & Close in the operations bar calls addComment then queues a close action', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { container, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
      />,
    );
    const textarea = container.querySelector(
      '.console-composer-input',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'closing comment' } });
    fireEvent.click(getByText('Comment & Close'));
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    await onQueueAction.mock.calls[0][0].commit();
    await waitFor(() => {
      expect(operations.addComment).toHaveBeenCalledWith(
        issueItem,
        'closing comment',
        expect.any(String),
        expect.any(Number),
        { action: 'comment_and_close' },
      );
    });
    expect(onQueueAction).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: { type: 'close', action: 'close' },
        item: issueItem,
        overlayPatch: { done: true, closed: true },
      }),
    );
  });

  it('does not queue the close action when addComment throws via Comment & Close in the operations bar', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async () => {
      throw new Error('network error');
    });
    const onQueueAction = jest.fn();
    const { container, getByText, findByRole } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    const textarea = container.querySelector(
      '.console-composer-input',
    ) as HTMLTextAreaElement;
    fireEvent.change(textarea, { target: { value: 'closing comment' } });
    fireEvent.click(getByText('Comment & Close'));
    await findByRole('alert');
    expect(onQueueAction).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: { type: 'close', action: 'close' } }),
    );
  });

  it('clicking OK & Close calls onQueueAction immediately even when addComment never resolves, and commit calls addComment then closeIssue', async () => {
    const operations = buildOperations();
    let resolveAddComment: (() => void) | undefined;
    operations.addComment = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveAddComment = () =>
            resolve({
              id: 5,
              author: 'HiromiShikata',
              body: 'ok',
              createdAt: '2026-06-19T11:58:00.000Z',
            });
        }),
    );
    const onQueueAction = jest.fn();
    const { getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    fireEvent.click(getByText('OK & Close'));
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: { type: 'ok_and_close' },
          item: issueItem,
          overlayPatch: { done: true, closed: true },
        }),
      );
    });
    expect(operations.addComment).not.toHaveBeenCalled();
    const input = onQueueAction.mock.calls[0][0];
    const commitPromise = input.commit();
    await waitFor(() => {
      expect(operations.addComment).toHaveBeenCalledWith(
        issueItem,
        'ok',
        expect.any(String),
        expect.any(Number),
        { action: 'ok_and_close' },
      );
    });
    expect(operations.closeIssue).not.toHaveBeenCalledWith(issueItem, 'close');
    resolveAddComment?.();
    await commitPromise;
    expect(operations.closeIssue).toHaveBeenCalledWith(
      issueItem,
      'close',
      expect.any(String),
      undefined,
      undefined,
    );
  });

  it('calls operations.issueRename with the item and new title when the user saves via the title editor', async () => {
    const operations = buildOperations();
    (operations.issueRename as jest.Mock).mockResolvedValue(undefined);
    const onQueueAction = jest.fn();
    const { getByRole } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    fireEvent.click(getByRole('button', { name: 'Edit title' }));
    fireEvent.change(getByRole('textbox', { name: 'Edit title' }), {
      target: { value: 'Renamed issue title' },
    });
    fireEvent.click(getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(operations.issueRename).toHaveBeenCalledWith(
        issueItem,
        'Renamed issue title',
      ),
    );
  });

  it('opens IssueCreateModalDialog with empty title and comment body as blockquote prefixed by item url and title when a comment create-workflow-issue button is clicked', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const commentCaches = buildCaches();
    commentCaches.comments = new ResourceCache(async () => [comment]);
    const onCreateIssueFromComment = {
      onSubmitProject: jest.fn().mockResolvedValue(undefined),
      onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
    };
    const { container } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={commentCaches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCreateIssueFromComment={onCreateIssueFromComment}
      />,
    );
    await waitFor(() => {
      expect(
        container.querySelector('.console-comment-create-workflow-issue'),
      ).not.toBeNull();
    });
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    await waitFor(() => {
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    });
    const titleTextarea = document.body.querySelector(
      '[aria-label="Title"]',
    ) as HTMLTextAreaElement | null;
    expect(titleTextarea).not.toBeNull();
    expect(titleTextarea?.value).toBe('');
    const bodyTextarea = document.body.querySelector(
      '[aria-label="Body"]',
    ) as HTMLTextAreaElement | null;
    expect(bodyTextarea).not.toBeNull();
    expect(bodyTextarea?.value).toBe(
      `${prItem.url}\n\n${prItem.title}\n\n\n\n\n\n> ${comment.body}`,
    );
  });

  it('includes comment body as blockquote in the dialog body when a comment create-workflow-issue button is clicked', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const commentCaches = buildCaches();
    commentCaches.comments = new ResourceCache(async () => [comment]);
    const onCreateIssueFromComment = {
      onSubmitProject: jest.fn().mockResolvedValue(undefined),
      onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
    };
    const { container } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={commentCaches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCreateIssueFromComment={onCreateIssueFromComment}
      />,
    );
    await waitFor(() => {
      expect(
        container.querySelector('.console-comment-create-workflow-issue'),
      ).not.toBeNull();
    });
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    await waitFor(() => {
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    });
    const bodyTextarea = document.body.querySelector(
      '[aria-label="Body"]',
    ) as HTMLTextAreaElement | null;
    expect(bodyTextarea).not.toBeNull();
    expect(bodyTextarea?.value).toContain(`> ${comment.body}`);
  });

  it('includes each line of multi-line comment body as its own blockquote line in the dialog body', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'First line\nSecond line\nThird line',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const commentCaches = buildCaches();
    commentCaches.comments = new ResourceCache(async () => [comment]);
    const onCreateIssueFromComment = {
      onSubmitProject: jest.fn().mockResolvedValue(undefined),
      onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
    };
    const { container } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={commentCaches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        onCreateIssueFromComment={onCreateIssueFromComment}
      />,
    );
    await waitFor(() => {
      expect(
        container.querySelector('.console-comment-create-workflow-issue'),
      ).not.toBeNull();
    });
    const btn = container.querySelector(
      '.console-comment-create-workflow-issue',
    );
    if (!btn) throw new Error('button not found');
    fireEvent.click(btn);
    await waitFor(() => {
      expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    });
    const bodyTextarea = document.body.querySelector(
      '[aria-label="Body"]',
    ) as HTMLTextAreaElement | null;
    expect(bodyTextarea).not.toBeNull();
    expect(bodyTextarea?.value).toBe(
      `${prItem.url}\n\n${prItem.title}\n\n\n\n\n\n> First line\n> Second line\n> Third line`,
    );
  });

  it.each<[string, Error]>([
    ['comment POST failing', new Error('comment post failed')],
    [
      'status POST failing after the comment already posted',
      new Error('status post failed after comment already posted'),
    ],
  ])(
    'invoking commit calls console.error and rejects the commit promise when addCommentAndMoveToAwaitingWorkspace fails from %s and onCommentError is not provided',
    async (_label, cause) => {
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const addCommentAndMoveToAwaitingWorkspace = jest.fn(async () => {
          throw cause;
        });
        const operations = buildOperationsWithAtomicAwaitingWorkspace(
          addCommentAndMoveToAwaitingWorkspace,
        );
        const onQueueAction = jest.fn();
        const { getByPlaceholderText, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches()}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );
        fireEvent.change(getByPlaceholderText('Leave a comment…'), {
          target: { value: 'test comment body' },
        });
        fireEvent.click(getByText('Comment & Awaiting Workspace'));

        expect(onQueueAction).toHaveBeenCalledTimes(1);
        const input = onQueueAction.mock.calls[0][0];

        await expect(input.commit()).rejects.toBe(cause);

        expect(consoleErrorSpy).toHaveBeenCalledWith(expect.any(String), cause);
        expect(onQueueAction).toHaveBeenCalledTimes(1);
        expect(operations.addComment).not.toHaveBeenCalled();
        expect(operations.setStatus).not.toHaveBeenCalled();
      } finally {
        consoleErrorSpy.mockRestore();
      }
    },
  );

  it('resolves the retry commit and calls console.error, without rejecting, when onAfterMoveToAwaitingWorkspace rejects after a successful status-set retry following a status-set phase failure and onCommentError is not provided', async () => {
    const consoleErrorSpy = jest
      .spyOn(console, 'error')
      .mockImplementation(() => undefined);
    try {
      const statusSetFailureAfterCommentPostedCause = new Error(
        'status post failed after comment already posted',
      );
      const onAfterMoveToAwaitingWorkspaceFailureCause = new Error(
        'onAfterMoveToAwaitingWorkspace failed after retry status-set succeeded',
      );
      const addCommentAndMoveToAwaitingWorkspace = jest
        .fn()
        .mockRejectedValueOnce(statusSetFailureAfterCommentPostedCause);
      const onAfterMoveToAwaitingWorkspace = jest.fn(async () => {
        throw onAfterMoveToAwaitingWorkspaceFailureCause;
      });
      const operations = {
        ...buildOperationsWithAtomicAwaitingWorkspace(
          addCommentAndMoveToAwaitingWorkspace,
        ),
        onAfterMoveToAwaitingWorkspace,
      };
      const onQueueAction = jest.fn();
      const { getByPlaceholderText, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches()}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'test comment body' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));

      const input = onQueueAction.mock.calls[0][0];
      await expect(input.commit()).rejects.toBe(
        statusSetFailureAfterCommentPostedCause,
      );
      consoleErrorSpy.mockClear();

      await expect(input.commit()).resolves.toBeUndefined();

      expect(operations.setStatus).toHaveBeenCalledTimes(1);
      expect(onAfterMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        expect.any(String),
        onAfterMoveToAwaitingWorkspaceFailureCause,
      );
    } finally {
      consoleErrorSpy.mockRestore();
    }
  });

  it("hides every one of the button area's button groups at the same time the comment composer's own close control is activated (FR-001, FR-002, FR-004, SC-001)", async () => {
    const onQueueAction = jest.fn();
    const { getByText, getByTitle, queryByText, queryByTitle } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={consoleAgentOptionsFixture}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    });
    expect(getByText('+1d')).toBeInTheDocument();
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();
    expect(getByTitle('Change agent or story')).toBeInTheDocument();
    expect(getByTitle('Rare actions')).toBeInTheDocument();
    expect(getByText('⚠')).toBeInTheDocument();
    expect(getByText('Close as not planned')).toBeInTheDocument();
    expect(getByText('Close')).toBeInTheDocument();
    expect(getByText('✕ Close')).toBeInTheDocument();

    fireEvent.click(getByText('✕ Close'));

    expect(getByText('💬 Add a comment')).toBeInTheDocument();
    expect(queryByText('Approve & Merge')).toBeNull();
    expect(queryByText('+1d')).toBeNull();
    expect(queryByText('Awaiting Workspace')).toBeNull();
    expect(queryByTitle('Change agent or story')).toBeNull();
    expect(queryByTitle('Rare actions')).toBeNull();
    expect(queryByText('⚠')).toBeNull();
    expect(queryByText('Close as not planned')).toBeNull();
    expect(queryByText('Close')).toBeNull();
  });

  it("shows every button group again, in the same relative order as before, once the comment composer's own open control is activated after closing (FR-005, SC-002)", async () => {
    const onQueueAction = jest.fn();
    const { getByText, getByTitle, container } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={consoleAgentOptionsFixture}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    });

    const precedes = (a: Element, b: Element): boolean =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

    const orderBeforeClose = [
      getByText('Approve & Merge'),
      getByText('+1d'),
      getByText('Awaiting Workspace'),
      getByTitle('Change agent or story'),
      getByTitle('Rare actions'),
      getByText('⚠'),
      getByText('Close'),
    ];
    for (let i = 0; i < orderBeforeClose.length - 1; i++) {
      expect(precedes(orderBeforeClose[i], orderBeforeClose[i + 1])).toBe(true);
    }

    fireEvent.click(getByText('✕ Close'));
    expect(container.querySelector('.console-op-group')).toBeNull();

    fireEvent.click(getByText('💬 Add a comment'));

    expect(getByText('✕ Close')).toBeInTheDocument();
    const orderAfterReopen = [
      getByText('Approve & Merge'),
      getByText('+1d'),
      getByText('Awaiting Workspace'),
      getByTitle('Change agent or story'),
      getByTitle('Rare actions'),
      getByText('⚠'),
      getByText('Close'),
    ];
    for (let i = 0; i < orderAfterReopen.length - 1; i++) {
      expect(precedes(orderAfterReopen[i], orderAfterReopen[i + 1])).toBe(true);
    }
  });

  it('never shows a caret-plus-Actions toggle control, whether the comment composer is open or closed (FR-003, SC-003)', async () => {
    const onQueueAction = jest.fn();
    const { container, getByText, queryByText } = render(
      <ConsoleItemDetailContainer
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={consoleStoryOptionsFixture}
        agentOptions={consoleAgentOptionsFixture}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    });
    expect(queryByText('Actions')).toBeNull();
    expect(container.querySelector('.console-actionbar-toggle')).toBeNull();
    expect(container.querySelector('.console-actionbar-caret')).toBeNull();

    fireEvent.click(getByText('✕ Close'));

    expect(queryByText('Actions')).toBeNull();
    expect(container.querySelector('.console-actionbar-toggle')).toBeNull();
    expect(container.querySelector('.console-actionbar-caret')).toBeNull();
  });

  it("leaves the displayed Status, Agent, and Story values unchanged immediately after the comment composer's own close control is activated (FR-007, SC-004)", () => {
    const itemWithAgent = { ...issueItem, agent: 'developer' };
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { container, getByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={itemWithAgent}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    const statusChipTextBeforeClose = container.querySelector(
      '.console-detail-status-chip',
    )?.textContent;
    const agentChipTextBeforeClose = container.querySelector(
      '.console-detail-agent-chip',
    )?.textContent;
    const storyTagTextBeforeClose =
      container.querySelector('.console-storytag')?.textContent;
    expect(statusChipTextBeforeClose).toBe('Todo by human');
    expect(agentChipTextBeforeClose).toBe('developer');
    expect(storyTagTextBeforeClose).toBe('TDPM Console port');
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();

    fireEvent.click(getByText('✕ Close'));

    expect(getByText('💬 Add a comment')).toBeInTheDocument();
    expect(
      container.querySelector('.console-detail-status-chip')?.textContent,
    ).toBe(statusChipTextBeforeClose);
    expect(
      container.querySelector('.console-detail-agent-chip')?.textContent,
    ).toBe(agentChipTextBeforeClose);
    expect(container.querySelector('.console-storytag')?.textContent).toBe(
      storyTagTextBeforeClose,
    );
    expect(operations.setStatus).not.toHaveBeenCalled();
    expect(operations.setStory).not.toHaveBeenCalled();
    expect(operations.setAgent).not.toHaveBeenCalled();
    expect(operations.setNextActionDate).not.toHaveBeenCalled();
    expect(onQueueAction).not.toHaveBeenCalled();
  });

  it('opens the comment composer and shows the button area for a newly opened task regardless of how the previously viewed task was left (FR-006, SC-005)', async () => {
    const onQueueAction = jest.fn();
    const { getByText, queryByText, rerender } = render(
      <ConsoleItemDetailContainer
        key={prItem.projectItemId}
        tab="prs"
        item={prItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('Approve & Merge')).toBeInTheDocument();
    });
    fireEvent.click(getByText('✕ Close'));
    expect(getByText('💬 Add a comment')).toBeInTheDocument();
    expect(queryByText('Approve & Merge')).toBeNull();

    rerender(
      <ConsoleItemDetailContainer
        key={issueItem.projectItemId}
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    expect(getByText('✕ Close')).toBeInTheDocument();
    expect(getByText('Awaiting Workspace')).toBeInTheDocument();
  });

  it('closes the comment composer and hides the button area even while a comment post is in progress, the same way the close control already closes the composer unconditionally today (FR-008, SC-006)', async () => {
    const operations = buildOperations();
    let resolveAddComment: (() => void) | undefined;
    operations.addComment = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveAddComment = () =>
            resolve({
              id: 9,
              author: 'HiromiShikata',
              body: 'in-flight comment',
              createdAt: '2026-06-19T11:58:00.000Z',
            });
        }),
    );
    const onQueueAction = jest.fn();
    const { getByText, getByPlaceholderText, queryByText } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={onQueueAction}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    await waitFor(() => {
      expect(getByText('⚠')).toBeInTheDocument();
    });

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'in-flight comment' },
    });
    fireEvent.click(getByText('Comment'));
    await waitFor(() => {
      expect(getByText('Posting…')).toBeInTheDocument();
    });

    fireEvent.click(getByText('✕ Close'));

    expect(getByText('💬 Add a comment')).toBeInTheDocument();
    expect(queryByText('⚠')).toBeNull();
    expect(queryByText('Close')).toBeNull();
    expect(queryByText('Awaiting Workspace')).toBeNull();

    await act(async () => {
      resolveAddComment?.();
    });
  });

  describe('task-list checkbox interactivity', () => {
    type OperationsWithCheckboxUpdates = ConsoleOperationsApi & {
      issueBodyUpdate: jest.Mock;
      issueCommentBodyUpdate: jest.Mock;
    };

    const buildOperationsWithCheckboxUpdates =
      (): OperationsWithCheckboxUpdates =>
        ({
          ...buildOperations(),
          issueBodyUpdate: jest.fn(async () => {}),
          issueCommentBodyUpdate: jest.fn(async () => {}),
        }) as unknown as OperationsWithCheckboxUpdates;

    it('calls operations.issueBodyUpdate with the item and the toggled body text when a checkbox in the Description panel is clicked', async () => {
      const operations = buildOperationsWithCheckboxUpdates();
      const onQueueAction = jest.fn();
      const { container, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches({
            body: '- [ ] Alpha\n- [x] Beta',
            comments: [],
          })}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );

      await waitFor(() => {
        expect(getByText('Alpha')).toBeInTheDocument();
      });

      const checkbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="0"]',
      );
      expect(checkbox).not.toBeNull();
      fireEvent.click(checkbox as HTMLInputElement);

      await waitFor(() => {
        expect(operations.issueBodyUpdate).toHaveBeenCalledWith(
          issueItem,
          '- [x] Alpha\n- [x] Beta',
        );
      });
    });

    it('composes the second toggle on top of the first, instead of overwriting it, when two Description panel checkboxes are clicked in sequence before either persistence call resolves or the cache refetches', async () => {
      const operations = buildOperationsWithCheckboxUpdates();
      const onQueueAction = jest.fn();
      const { container, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches({
            body: '- [ ] Alpha\n- [x] Beta',
            comments: [],
          })}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );

      await waitFor(() => {
        expect(getByText('Alpha')).toBeInTheDocument();
      });

      const firstCheckbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="0"]',
      );
      expect(firstCheckbox).not.toBeNull();
      fireEvent.click(firstCheckbox as HTMLInputElement);

      await waitFor(() => {
        expect(operations.issueBodyUpdate).toHaveBeenCalledWith(
          issueItem,
          '- [x] Alpha\n- [x] Beta',
        );
      });

      const secondCheckbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="1"]',
      );
      expect(secondCheckbox).not.toBeNull();
      fireEvent.click(secondCheckbox as HTMLInputElement);

      await waitFor(() => {
        expect(operations.issueBodyUpdate).toHaveBeenLastCalledWith(
          issueItem,
          '- [x] Alpha\n- [ ] Beta',
        );
      });
      expect(operations.issueBodyUpdate).toHaveBeenCalledTimes(2);
    });

    it('reverts the Description panel checkbox to its prior checked state when issueBodyUpdate rejects', async () => {
      const bodyUpdateFailure = new Error('issue body update failed');
      const operations = {
        ...buildOperations(),
        issueBodyUpdate: jest.fn(async () => {
          throw bodyUpdateFailure;
        }),
        issueCommentBodyUpdate: jest.fn(async () => {}),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({
              body: '- [ ] Alpha\n- [x] Beta',
              comments: [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Alpha')).toBeInTheDocument();
        });

        const checkbox = container.querySelector<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index="0"]',
        );
        expect(checkbox).not.toBeNull();
        fireEvent.click(checkbox as HTMLInputElement);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            bodyUpdateFailure,
          );
        });

        await waitFor(() => {
          const revertedCheckbox = container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
          expect(revertedCheckbox?.checked).toBe(false);
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('reverting an earlier failed toggle does not discard a later toggle that already succeeded while the earlier one was still pending', async () => {
      const firstToggleFailure = new Error('first toggle failed');
      let rejectFirstToggle!: (error: Error) => void;
      const issueBodyUpdate = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectFirstToggle = reject;
            }),
        )
        .mockImplementationOnce(async () => {});
      const operations = {
        ...buildOperations(),
        issueBodyUpdate,
        issueCommentBodyUpdate: jest.fn(async () => {}),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({
              body: '- [ ] Alpha\n- [ ] Beta',
              comments: [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Alpha')).toBeInTheDocument();
        });

        const firstCheckbox = container.querySelector<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index="0"]',
        );
        expect(firstCheckbox).not.toBeNull();
        fireEvent.click(firstCheckbox as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            1,
            issueItem,
            '- [x] Alpha\n- [ ] Beta',
          );
        });

        const secondCheckbox = container.querySelector<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index="1"]',
        );
        expect(secondCheckbox).not.toBeNull();
        fireEvent.click(secondCheckbox as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            2,
            issueItem,
            '- [x] Alpha\n- [x] Beta',
          );
        });

        rejectFirstToggle(firstToggleFailure);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            firstToggleFailure,
          );
        });

        await waitFor(() => {
          const alpha = container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
          const beta = container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="1"]',
          );
          expect(alpha?.checked).toBe(false);
          expect(beta?.checked).toBe(true);
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('toggles the Description panel checkbox the user actually clicked, not the index-colliding checkbox before it, when a Mermaid diagram sits between two checkboxes', async () => {
      const operations = buildOperationsWithCheckboxUpdates();
      const onQueueAction = jest.fn();
      const bodyWithCheckboxesAroundAMermaidDiagram =
        '- [ ] First\n```mermaid\ngraph TD; A-->B;\n```\n- [ ] Second';
      const { container, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches({
            body: bodyWithCheckboxesAroundAMermaidDiagram,
            comments: [],
          })}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );

      await waitFor(() => {
        expect(getByText('First')).toBeInTheDocument();
        expect(getByText('Second')).toBeInTheDocument();
      });

      const checkboxesInDocumentOrder = Array.from(
        container.querySelectorAll<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index]',
        ),
      );
      expect(checkboxesInDocumentOrder).toHaveLength(2);
      const checkboxAfterTheMermaidDiagram = checkboxesInDocumentOrder[1];

      fireEvent.click(checkboxAfterTheMermaidDiagram);

      await waitFor(() => {
        expect(operations.issueBodyUpdate).toHaveBeenCalled();
      });
      expect(operations.issueBodyUpdate).toHaveBeenCalledWith(
        issueItem,
        '- [ ] First\n```mermaid\ngraph TD; A-->B;\n```\n- [x] Second',
      );
    });

    it('does not apply a stale revert when the same checkbox is toggled again before the first toggle persistence call settles', async () => {
      const firstToggleFailure = new Error('first toggle failed');
      let rejectFirstToggle!: (error: Error) => void;
      const issueBodyUpdate = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectFirstToggle = reject;
            }),
        )
        .mockImplementationOnce(async () => {});
      const operations = {
        ...buildOperations(),
        issueBodyUpdate,
        issueCommentBodyUpdate: jest.fn(async () => {}),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({
              body: '- [ ] Alpha',
              comments: [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Alpha')).toBeInTheDocument();
        });

        const checkbox = () =>
          container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
        expect(checkbox()).not.toBeNull();

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            1,
            issueItem,
            '- [x] Alpha',
          );
        });

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            2,
            issueItem,
            '- [ ] Alpha',
          );
        });

        rejectFirstToggle(firstToggleFailure);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            firstToggleFailure,
          );
        });

        await waitFor(() => {
          expect(checkbox()?.checked).toBe(false);
        });
        expect(checkbox()?.checked).toBe(false);
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('reverts fully to the original state, not one flip short, when two toggles of the same checkbox both fail', async () => {
      const firstToggleFailure = new Error('first toggle failed');
      const secondToggleFailure = new Error('second toggle failed');
      let rejectFirstToggle!: (error: Error) => void;
      let rejectSecondToggle!: (error: Error) => void;
      const issueBodyUpdate = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectFirstToggle = reject;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectSecondToggle = reject;
            }),
        );
      const operations = {
        ...buildOperations(),
        issueBodyUpdate,
        issueCommentBodyUpdate: jest.fn(async () => {}),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({
              body: '- [ ] Alpha',
              comments: [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Alpha')).toBeInTheDocument();
        });

        const checkbox = () =>
          container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
        expect(checkbox()).not.toBeNull();

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            1,
            issueItem,
            '- [x] Alpha',
          );
        });

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            2,
            issueItem,
            '- [ ] Alpha',
          );
        });

        rejectSecondToggle(secondToggleFailure);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            secondToggleFailure,
          );
        });

        rejectFirstToggle(firstToggleFailure);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            firstToggleFailure,
          );
        });

        await waitFor(() => {
          expect(checkbox()?.checked).toBe(false);
        });
        expect(checkbox()?.checked).toBe(false);
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('reflects an earlier toggle that succeeds after a later toggle of the same checkbox already failed and settled the display', async () => {
      let resolveFirstToggle!: () => void;
      const secondToggleFailure = new Error('second toggle failed');
      let rejectSecondToggle!: (error: Error) => void;
      const issueBodyUpdate = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise<void>((resolve) => {
              resolveFirstToggle = resolve;
            }),
        )
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectSecondToggle = reject;
            }),
        );
      const operations = {
        ...buildOperations(),
        issueBodyUpdate,
        issueCommentBodyUpdate: jest.fn(async () => {}),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({
              body: '- [ ] Alpha',
              comments: [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Alpha')).toBeInTheDocument();
        });

        const checkbox = () =>
          container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
        expect(checkbox()).not.toBeNull();

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            1,
            issueItem,
            '- [x] Alpha',
          );
        });

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueBodyUpdate).toHaveBeenNthCalledWith(
            2,
            issueItem,
            '- [ ] Alpha',
          );
        });

        rejectSecondToggle(secondToggleFailure);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            secondToggleFailure,
          );
        });
        await waitFor(() => {
          expect(checkbox()?.checked).toBe(false);
        });

        resolveFirstToggle();

        await waitFor(() => {
          expect(checkbox()?.checked).toBe(true);
        });
        expect(checkbox()?.checked).toBe(true);
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('calls operations.issueCommentBodyUpdate with the item, the comment id and the toggled comment body text when a checkbox inside a comment is clicked', async () => {
      const operations = buildOperationsWithCheckboxUpdates();
      const onQueueAction = jest.fn();
      const commentWithCheckbox: ConsoleComment & { id: number } = {
        id: 4242,
        author: 'HiromiShikata',
        body: '- [ ] Review the diff',
        createdAt: '2026-06-19T11:58:00.000Z',
      };
      const { container, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches({ comments: [commentWithCheckbox] })}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );

      await waitFor(() => {
        expect(getByText('Review the diff')).toBeInTheDocument();
      });

      const checkbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="0"]',
      );
      expect(checkbox).not.toBeNull();
      fireEvent.click(checkbox as HTMLInputElement);

      await waitFor(() => {
        expect(operations.issueCommentBodyUpdate).toHaveBeenCalledWith(
          issueItem,
          4242,
          '- [x] Review the diff',
        );
      });
    });

    it('composes the second toggle on top of the first, instead of overwriting it, when two checkboxes inside the same comment are clicked in sequence', async () => {
      const operations = buildOperationsWithCheckboxUpdates();
      const onQueueAction = jest.fn();
      const commentWithCheckboxes: ConsoleComment & { id: number } = {
        id: 4242,
        author: 'HiromiShikata',
        body: '- [ ] Review the diff\n- [x] Approve the PR',
        createdAt: '2026-06-19T11:58:00.000Z',
      };
      const { container, getByText } = render(
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches({ comments: [commentWithCheckboxes] })}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={onQueueAction}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
        />,
      );

      await waitFor(() => {
        expect(getByText('Review the diff')).toBeInTheDocument();
      });

      const firstCheckbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="0"]',
      );
      expect(firstCheckbox).not.toBeNull();
      fireEvent.click(firstCheckbox as HTMLInputElement);

      await waitFor(() => {
        expect(operations.issueCommentBodyUpdate).toHaveBeenCalledWith(
          issueItem,
          4242,
          '- [x] Review the diff\n- [x] Approve the PR',
        );
      });

      const secondCheckbox = container.querySelector<HTMLInputElement>(
        'input[type="checkbox"][data-checkbox-index="1"]',
      );
      expect(secondCheckbox).not.toBeNull();
      fireEvent.click(secondCheckbox as HTMLInputElement);

      await waitFor(() => {
        expect(operations.issueCommentBodyUpdate).toHaveBeenLastCalledWith(
          issueItem,
          4242,
          '- [x] Review the diff\n- [ ] Approve the PR',
        );
      });
      expect(operations.issueCommentBodyUpdate).toHaveBeenCalledTimes(2);
    });

    it('reverts a comment checkbox to its prior checked state when issueCommentBodyUpdate rejects', async () => {
      const commentUpdateFailure = new Error(
        'issue comment body update failed',
      );
      const commentWithCheckbox: ConsoleComment & { id: number } = {
        id: 4242,
        author: 'HiromiShikata',
        body: '- [ ] Review the diff',
        createdAt: '2026-06-19T11:58:00.000Z',
      };
      const operations = {
        ...buildOperations(),
        issueBodyUpdate: jest.fn(async () => {}),
        issueCommentBodyUpdate: jest.fn(async () => {
          throw commentUpdateFailure;
        }),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({ comments: [commentWithCheckbox] })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Review the diff')).toBeInTheDocument();
        });

        const checkbox = container.querySelector<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index="0"]',
        );
        expect(checkbox).not.toBeNull();
        fireEvent.click(checkbox as HTMLInputElement);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist comment checkbox toggle',
            commentUpdateFailure,
          );
        });

        await waitFor(() => {
          const revertedCheckbox = container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
          expect(revertedCheckbox?.checked).toBe(false);
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('does not apply a stale revert when the same comment checkbox is toggled again before the first toggle persistence call settles', async () => {
      const firstToggleFailure = new Error('first comment toggle failed');
      let rejectFirstToggle!: (error: Error) => void;
      const issueCommentBodyUpdate = jest
        .fn()
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              rejectFirstToggle = reject;
            }),
        )
        .mockImplementationOnce(async () => {});
      const commentWithCheckbox: ConsoleComment & { id: number } = {
        id: 4242,
        author: 'HiromiShikata',
        body: '- [ ] Review the diff',
        createdAt: '2026-06-19T11:58:00.000Z',
      };
      const operations = {
        ...buildOperations(),
        issueBodyUpdate: jest.fn(async () => {}),
        issueCommentBodyUpdate,
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({ comments: [commentWithCheckbox] })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Review the diff')).toBeInTheDocument();
        });

        const checkbox = () =>
          container.querySelector<HTMLInputElement>(
            'input[type="checkbox"][data-checkbox-index="0"]',
          );
        expect(checkbox()).not.toBeNull();

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueCommentBodyUpdate).toHaveBeenNthCalledWith(
            1,
            issueItem,
            4242,
            '- [x] Review the diff',
          );
        });

        fireEvent.click(checkbox() as HTMLInputElement);

        await waitFor(() => {
          expect(issueCommentBodyUpdate).toHaveBeenNthCalledWith(
            2,
            issueItem,
            4242,
            '- [ ] Review the diff',
          );
        });

        rejectFirstToggle(firstToggleFailure);

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist comment checkbox toggle',
            firstToggleFailure,
          );
        });

        await waitFor(() => {
          expect(checkbox()?.checked).toBe(false);
        });
        expect(checkbox()?.checked).toBe(false);
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('calls console.error and does not throw when issueBodyUpdate rejects after a Description panel checkbox is clicked', async () => {
      const bodyUpdateFailure = new Error('issue body update failed');
      const operations = {
        ...buildOperations(),
        issueBodyUpdate: jest.fn(async () => {
          throw bodyUpdateFailure;
        }),
        issueCommentBodyUpdate: jest.fn(async () => {}),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({
              body: '- [ ] Alpha\n- [x] Beta',
              comments: [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Alpha')).toBeInTheDocument();
        });

        const checkbox = container.querySelector<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index="0"]',
        );
        expect(checkbox).not.toBeNull();
        expect(() =>
          fireEvent.click(checkbox as HTMLInputElement),
        ).not.toThrow();

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist description checkbox toggle',
            bodyUpdateFailure,
          );
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });

    it('calls console.error and does not throw when issueCommentBodyUpdate rejects after a comment checkbox is clicked', async () => {
      const commentUpdateFailure = new Error(
        'issue comment body update failed',
      );
      const commentWithCheckbox: ConsoleComment & { id: number } = {
        id: 4242,
        author: 'HiromiShikata',
        body: '- [ ] Review the diff',
        createdAt: '2026-06-19T11:58:00.000Z',
      };
      const operations = {
        ...buildOperations(),
        issueBodyUpdate: jest.fn(async () => {}),
        issueCommentBodyUpdate: jest.fn(async () => {
          throw commentUpdateFailure;
        }),
      } as unknown as OperationsWithCheckboxUpdates;
      const consoleErrorSpy = jest
        .spyOn(console, 'error')
        .mockImplementation(() => undefined);
      try {
        const onQueueAction = jest.fn();
        const { container, getByText } = render(
          <ConsoleItemDetailContainer
            tab="todo-by-human"
            item={issueItem}
            caches={buildCaches({ comments: [commentWithCheckbox] })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={[]}
            agentOptions={[]}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={onQueueAction}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={jest.fn()}
          />,
        );

        await waitFor(() => {
          expect(getByText('Review the diff')).toBeInTheDocument();
        });

        const checkbox = container.querySelector<HTMLInputElement>(
          'input[type="checkbox"][data-checkbox-index="0"]',
        );
        expect(checkbox).not.toBeNull();
        expect(() =>
          fireEvent.click(checkbox as HTMLInputElement),
        ).not.toThrow();

        await waitFor(() => {
          expect(consoleErrorSpy).toHaveBeenCalledWith(
            'Failed to persist comment checkbox toggle',
            commentUpdateFailure,
          );
        });
      } finally {
        consoleErrorSpy.mockRestore();
      }
    });
  });
});

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

describe('ConsoleItemDetailContainer copy-feedback persistence across a background-refresh-style item reference change (issue #3264)', () => {
  const buildCommentWithInlineCode = (): ConsoleComment & { id: number } => ({
    id: 9101,
    author: 'agent',
    body: 'See `npm test` for details.',
    createdAt: '2026-06-19T11:58:00.000Z',
  });

  const buildCommentWithFencedCodeBlock = (): ConsoleComment & {
    id: number;
  } => ({
    id: 9102,
    author: 'agent',
    body: '```ts\nconst first = 1;\n```',
    createdAt: '2026-06-19T11:58:00.000Z',
  });

  it('keeps the inline code "Copied" feedback visible through a mid-window item-reference change that leaves the item content unchanged, clearing it only after the full 1500ms elapses (SC-004)', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const comment = buildCommentWithInlineCode();
    const caches = buildCaches({ comments: [comment] });
    const operations = buildOperations();
    const renderTimestamp = Date.parse('2026-06-19T12:00:00.000Z');
    const { findByRole, getByText, queryByText, rerender } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={caches}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={renderTimestamp}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    const trigger = await findByRole(
      'button',
      { name: 'npm test' },
      { timeout: 5000 },
    );
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      await sleep(700);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    rerender(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={{ ...issueItem }}
        caches={caches}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={renderTimestamp}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      await sleep(650);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      await sleep(300);
    });
    expect(queryByText('Copied')).toBeNull();
  });

  it('keeps the fenced code block "Copied" feedback visible through a mid-window item-reference change that leaves the item content unchanged, clearing it only after the full 1500ms elapses (SC-009)', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    const comment = buildCommentWithFencedCodeBlock();
    const caches = buildCaches({ comments: [comment] });
    const operations = buildOperations();
    const renderTimestamp = Date.parse('2026-06-19T12:00:00.000Z');
    const { findByRole, getByText, queryByText, rerender } = render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={caches}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={renderTimestamp}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );

    const trigger = await findByRole(
      'button',
      { name: 'Copy code' },
      { timeout: 5000 },
    );
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      await sleep(700);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    rerender(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={{ ...issueItem }}
        caches={caches}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={renderTimestamp}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
      />,
    );
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      await sleep(650);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      await sleep(300);
    });
    expect(queryByText('Copied')).toBeNull();
  });
});

describe('ConsoleItemDetailContainer composer comment delivery', () => {
  const renderIssueDetailForCommentDelivery = (
    overrides: Partial<ConsoleItemDetailContainerProps> = {},
  ) =>
    render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
        {...overrides}
      />,
    );

  const renderIssueDetailWithNetworkOperations = () => {
    const NetworkOperationsDetail = () => {
      useConsoleOverlay('acme');
      const operations = useConsoleOperations('acme');
      return (
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={issueItem}
          caches={buildCaches()}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={jest.fn()}
          isAirplaneModeOn={false}
          onOfflineActionsCreate={jest.fn()}
          pjcode="acme"
        />
      );
    };
    return render(<NetworkOperationsDetail />);
  };

  it('posts a composer comment once through operations.addComment with the item and the draft, without queuing an action', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } =
      renderIssueDetailForCommentDelivery({ operations, onQueueAction });

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Reviewed on the train.' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      expect(operations.addComment).toHaveBeenCalledTimes(1);
    });
    expect(operations.addComment).toHaveBeenCalledWith(
      issueItem,
      'Reviewed on the train.',
      expect.any(String),
      expect.any(Number),
      { action: 'comment' },
    );
    expect(onQueueAction).not.toHaveBeenCalled();
  });

  it('shows a host rejection from operations.addComment as a composer failure and keeps the draft', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async () => {
      throw new Error('HTTP 500.');
    });
    const { container, getByPlaceholderText, getByText, findByRole } =
      renderIssueDetailForCommentDelivery({ operations });

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Rejected by the host.' },
    });
    fireEvent.click(getByText('Comment'));

    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('Failed: HTTP 500.');
    expect(
      (
        container.querySelector(
          '.console-composer-input',
        ) as HTMLTextAreaElement
      ).value,
    ).toBe('Rejected by the host.');
  });

  it.each([
    {
      result: 'success',
      response: {
        ok: true,
        status: 200,
        json: async () => ({
          ok: true,
          comment: {
            id: 91,
            author: 'HiromiShikata',
            body: 'Persist before posting.',
            createdAt: '2026-06-19T12:00:00.000Z',
          },
        }),
      },
    },
    {
      result: 'failure',
      response: {
        ok: false,
        status: 400,
        json: async () => ({ ok: false, error: 'HTTP 400.' }),
      },
    },
  ])(
    'persists the plain add-comment descriptor before the network resolves and keeps it only on $result',
    async ({ result, response }) => {
      localStorage.clear();
      let releaseRequest!: () => void;
      const requestReleased = new Promise<void>((resolve) => {
        releaseRequest = resolve;
      });
      let storageAtFetch: string | null = null;
      const fetchMock = jest.fn(async () => {
        storageAtFetch = localStorage.getItem(
          CONSOLE_ACTION_DELIVERY_STORAGE_KEY,
        );
        await requestReleased;
        return response;
      });
      const originalFetch = global.fetch;
      global.fetch = fetchMock as unknown as typeof fetch;
      try {
        const { getByPlaceholderText, getByText, findByRole } =
          renderIssueDetailWithNetworkOperations();
        fireEvent.change(getByPlaceholderText('Leave a comment…'), {
          target: { value: 'Persist before posting.' },
        });
        fireEvent.click(getByText('Comment'));

        await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
        const persisted = JSON.parse(storageAtFetch ?? 'null') as Array<{
          id?: unknown;
        }> | null;
        expect(persisted).toHaveLength(1);
        expect(typeof persisted?.[0]?.id).toBe('string');

        releaseRequest();
        if (result === 'failure') {
          const alert = await findByRole('alert');
          expect(alert.textContent).toContain('Failed: HTTP 400.');
          expect(
            JSON.parse(
              localStorage.getItem(CONSOLE_ACTION_DELIVERY_STORAGE_KEY) ??
                'null',
            ),
          ).toHaveLength(1);
        } else {
          await waitFor(() => {
            expect(
              JSON.parse(
                localStorage.getItem(CONSOLE_ACTION_DELIVERY_STORAGE_KEY) ??
                  'null',
              ),
            ).toHaveLength(0);
          });
        }
      } finally {
        global.fetch = originalFetch;
      }
    },
  );

  const offlinePayloadBaseFor = (item: ConsoleListItem) => ({
    itemUrl: item.url,
    projectItemId: item.projectItemId,
    itemNumber: item.number,
    repo: item.repo,
    nameWithOwner: item.nameWithOwner,
    isPr: item.isPr,
  });

  const commentOfflinePayloadFor = (
    item: ConsoleListItem,
    body: string,
    includeActionId = false,
  ): ConsoleOfflinePayload => ({
    ...offlinePayloadBaseFor(item),
    apiPath: COMMENT_OPERATION_PATH,
    requestBody: includeActionId
      ? expect.objectContaining({
          pjcode: 'acme',
          url: item.url,
          body,
          actionId: expect.any(String),
        })
      : { pjcode: 'acme', url: item.url, body },
  });

  const triageOfflinePayloadFor = (
    item: ConsoleListItem,
    action: 'close' | 'set_status',
    extra?: { statusName: string; commentBody?: string },
    includeActionId = false,
    timing?: {
      openedToActionMs: number;
      elapsedAction: string;
      elapsedValue?: string;
    },
  ): ConsoleOfflinePayload => ({
    ...offlinePayloadBaseFor(item),
    apiPath: TRIAGE_OPERATION_PATH,
    requestBody: includeActionId
      ? expect.objectContaining({
          ...buildTriageRequest('acme', item, action, extra),
          ...timing,
          actionId: expect.any(String),
        })
      : {
          ...buildTriageRequest('acme', item, action, extra),
          ...timing,
        },
  });

  const commentBodyWrittenOffline = 'Checked during the flight.';

  it.each([
    {
      condition: 'airplane mode is on',
      isAirplaneModeOn: true,
      addCommentResult: 'posted' as const,
      expectedAddCommentCalls: [],
      expectedHeldPayloadsPerCall: [
        [
          {
            ...commentOfflinePayloadFor(
              issueItem,
              commentBodyWrittenOffline,
              true,
            ),
            composerDraftBody: commentBodyWrittenOffline,
          },
        ],
      ],
    },
    {
      condition: 'the comment request fails because the network is unavailable',
      isAirplaneModeOn: false,
      addCommentResult: 'network failure' as const,
      expectedAddCommentCalls: [
        [
          issueItem,
          commentBodyWrittenOffline,
          expect.any(String),
          expect.any(Number),
          { action: 'comment' },
        ],
      ],
      expectedHeldPayloadsPerCall: [
        [
          {
            ...commentOfflinePayloadFor(
              issueItem,
              commentBodyWrittenOffline,
              true,
            ),
            composerDraftBody: commentBodyWrittenOffline,
          },
        ],
      ],
    },
    {
      condition: 'airplane mode is off and the network is available',
      isAirplaneModeOn: false,
      addCommentResult: 'posted' as const,
      expectedAddCommentCalls: [
        [
          issueItem,
          commentBodyWrittenOffline,
          expect.any(String),
          expect.any(Number),
          { action: 'comment' },
        ],
      ],
      expectedHeldPayloadsPerCall: [],
    },
  ])(
    'delivers the composer comment through the expected comment requests and offline holds when $condition',
    async ({
      isAirplaneModeOn,
      addCommentResult,
      expectedAddCommentCalls,
      expectedHeldPayloadsPerCall,
    }) => {
      const originalFetch = global.fetch;
      const fetchMock = jest.fn();
      global.fetch = fetchMock;
      try {
        const operations = buildOperations();
        if (addCommentResult === 'network failure') {
          operations.addComment = jest.fn(async () => {
            throw new TypeError('Failed to fetch');
          });
        }
        const onOfflineActionsCreate = jest.fn();
        const onQueueAction = jest.fn();
        const { getByPlaceholderText, getByText } =
          renderIssueDetailForCommentDelivery({
            operations,
            onQueueAction,
            isAirplaneModeOn,
            onOfflineActionsCreate,
          });

        fireEvent.change(getByPlaceholderText('Leave a comment…'), {
          target: { value: commentBodyWrittenOffline },
        });
        fireEvent.click(getByText('Comment'));

        await waitFor(() => {
          expect(
            (operations.addComment as jest.Mock).mock.calls.length +
              onOfflineActionsCreate.mock.calls.length,
          ).toBeGreaterThan(0);
        });
        await waitFor(() => {
          expect(
            onOfflineActionsCreate.mock.calls.map(([input]) => input.payloads),
          ).toEqual(expectedHeldPayloadsPerCall);
        });
        expect((operations.addComment as jest.Mock).mock.calls).toEqual(
          expectedAddCommentCalls,
        );
        expect(onQueueAction).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
      } finally {
        global.fetch = originalFetch;
      }
    },
  );

  it('shows a host rejection of the composer comment and holds nothing in the offline queue', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async () => {
      throw new Error('HTTP 500.');
    });
    const onOfflineActionsCreate = jest.fn();
    const { getByPlaceholderText, getByText, findByRole } =
      renderIssueDetailForCommentDelivery({
        operations,
        onOfflineActionsCreate,
      });

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Rejected by the host.' },
    });
    fireEvent.click(getByText('Comment'));

    const alert = await findByRole('alert');
    expect(alert.textContent).toContain('Failed: HTTP 500.');
    expect(operations.addComment).toHaveBeenCalledTimes(1);
    expect(onOfflineActionsCreate).not.toHaveBeenCalled();
  });

  const draftWrittenBeforeClosing = 'Handled after landing.';

  it.each([
    {
      buttonLabel: 'OK & Close',
      expectedOffline: [
        commentOfflinePayloadFor(issueItem, 'ok', true),
        triageOfflinePayloadFor(issueItem, 'close', undefined, true),
      ],
    },
    {
      buttonLabel: 'ok & Awaiting Workspace',
      expectedOffline: [
        triageOfflinePayloadFor(
          issueItem,
          'set_status',
          {
            statusName: AWAITING_WORKSPACE_NAME,
            commentBody: 'ok',
          },
          false,
          {
            openedToActionMs: 2500,
            elapsedAction: 'ok_and_awaiting_workspace',
            elapsedValue: 'Awaiting Workspace',
          },
        ),
      ],
    },
    {
      buttonLabel: 'Comment & Close',
      expectedOffline: [
        {
          ...commentOfflinePayloadFor(
            issueItem,
            draftWrittenBeforeClosing,
            true,
          ),
          composerDraftBody: draftWrittenBeforeClosing,
        },
        triageOfflinePayloadFor(issueItem, 'close', undefined, true),
      ],
    },
    {
      buttonLabel: 'Comment & Awaiting Workspace',
      expectedOffline: [
        {
          ...triageOfflinePayloadFor(
            issueItem,
            'set_status',
            {
              statusName: AWAITING_WORKSPACE_NAME,
              commentBody: draftWrittenBeforeClosing,
            },
            false,
            {
              openedToActionMs: 2500,
              elapsedAction: 'comment_and_awaiting_workspace',
              elapsedValue: 'Awaiting Workspace',
            },
          ),
          composerDraftBody: draftWrittenBeforeClosing,
        },
      ],
    },
  ])(
    'queues $buttonLabel with an offline payload holding the comment before the status change',
    async ({ buttonLabel, expectedOffline }) => {
      const now = jest
        .spyOn(Date, 'now')
        .mockReturnValueOnce(1000)
        .mockReturnValueOnce(3500);
      const onQueueAction = jest.fn();
      const { getByPlaceholderText, getByText } =
        renderIssueDetailForCommentDelivery({ onQueueAction });

      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: draftWrittenBeforeClosing },
      });
      fireEvent.click(getByText(buttonLabel));

      await waitFor(() => {
        expect(onQueueAction).toHaveBeenCalledWith(
          expect.objectContaining({ offline: expectedOffline }),
        );
      });
      now.mockRestore();
    },
  );

  const commentThenCloseActions = [
    { buttonLabel: 'OK & Close', expectedCommentBody: 'ok' },
    {
      buttonLabel: 'Comment & Close',
      expectedCommentBody: draftWrittenBeforeClosing,
    },
  ];

  const queuedCommitFor = async (
    buttonLabel: string,
    operations: ConsoleOperationsApi,
    overrides: Partial<ConsoleItemDetailContainerProps> = {},
  ): Promise<() => Promise<void>> => {
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } =
      renderIssueDetailForCommentDelivery({
        operations,
        onQueueAction,
        ...overrides,
      });
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: draftWrittenBeforeClosing },
    });
    fireEvent.click(getByText(buttonLabel));
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    return onQueueAction.mock.calls[0][0].commit;
  };

  it('queues Comment & Close with the composer text so a failed delivery hands it back', async () => {
    const onQueueAction = jest.fn();
    const { getByPlaceholderText, getByText } =
      renderIssueDetailForCommentDelivery({ onQueueAction });
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: draftWrittenBeforeClosing },
    });
    fireEvent.click(getByText('Comment & Close'));

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    expect(onQueueAction.mock.calls[0][0].composerDraft).toEqual({
      projectItemId: issueItem.projectItemId,
      body: draftWrittenBeforeClosing,
    });
  });

  it.each(commentThenCloseActions)(
    'commits $buttonLabel by posting the comment once and then closing the item once when both requests succeed',
    async ({ buttonLabel, expectedCommentBody }) => {
      const operations = buildOperations();
      const commit = await queuedCommitFor(buttonLabel, operations);

      await expect(commit()).resolves.toBeUndefined();

      expect((operations.addComment as jest.Mock).mock.calls).toEqual([
        [
          issueItem,
          expectedCommentBody,
          expect.any(String),
          expect.any(Number),
          buttonLabel === 'OK & Close'
            ? { action: 'ok_and_close' }
            : { action: 'comment_and_close' },
        ],
      ]);
      expect((operations.closeIssue as jest.Mock).mock.calls).toEqual([
        [issueItem, 'close', expect.any(String), undefined, undefined],
      ]);
    },
  );

  it.each(commentThenCloseActions)(
    'rejects the $buttonLabel commit with the unchanged network error and never closes the item when the comment request fails because the network is unavailable',
    async ({ buttonLabel }) => {
      const networkFailure = new TypeError('Failed to fetch');
      const operations = buildOperations();
      operations.addComment = jest.fn(async () => {
        throw networkFailure;
      });
      const commit = await queuedCommitFor(buttonLabel, operations);

      await expect(commit()).rejects.toBe(networkFailure);

      expect(operations.addComment).toHaveBeenCalledTimes(1);
      expect(operations.closeIssue).not.toHaveBeenCalled();
    },
  );

  const closeFailures = [
    {
      closeFailureKind: 'fails because the network is unavailable',
      buildCloseFailure: (): Error => new TypeError('Failed to fetch'),
    },
    {
      closeFailureKind: 'is rejected by the host',
      buildCloseFailure: (): Error => new Error('HTTP 500 close refused'),
    },
  ];

  it.each(
    commentThenCloseActions.flatMap((commentThenCloseAction) =>
      closeFailures.map((closeFailure) => ({
        ...commentThenCloseAction,
        ...closeFailure,
      })),
    ),
  )(
    'rejects the $buttonLabel commit with a partially sent error counting the posted comment when the comment is posted and the close $closeFailureKind',
    async ({ buttonLabel, expectedCommentBody, buildCloseFailure }) => {
      const closeFailure = buildCloseFailure();
      const operations = buildOperations();
      operations.closeIssue = jest.fn(async () => {
        throw closeFailure;
      });
      const commit = await queuedCommitFor(buttonLabel, operations);

      const rejection = await commit().then(
        () => null,
        (error: unknown) => error,
      );

      expect(rejection).toBeInstanceOf(ConsoleActionPartiallySentError);
      expect(rejection).toMatchObject({ sentStepCount: 1 });
      expect((rejection as ConsoleActionPartiallySentError).cause).toBe(
        closeFailure,
      );
      expect((operations.addComment as jest.Mock).mock.calls).toEqual([
        [
          issueItem,
          expectedCommentBody,
          expect.any(String),
          expect.any(Number),
          buttonLabel === 'OK & Close'
            ? { action: 'ok_and_close' }
            : { action: 'comment_and_close' },
        ],
      ]);
      expect((operations.closeIssue as jest.Mock).mock.calls).toEqual([
        [issueItem, 'close', expect.any(String), undefined, undefined],
      ]);
    },
  );

  const queuedCommitResumingFromSentStepCountFor = async (
    buttonLabel: string,
    operations: ConsoleOperationsApi,
  ): Promise<(sentStepCount: number) => Promise<void>> =>
    queuedCommitFor(buttonLabel, operations);

  it.each(commentThenCloseActions)(
    'commits $buttonLabel told that no step was sent by posting the comment once and then closing the item once',
    async ({ buttonLabel, expectedCommentBody }) => {
      const operations = buildOperations();
      const commit = await queuedCommitResumingFromSentStepCountFor(
        buttonLabel,
        operations,
      );

      await expect(commit(0)).resolves.toBeUndefined();

      const addCommentMock = operations.addComment as jest.Mock;
      const closeIssueMock = operations.closeIssue as jest.Mock;
      expect(addCommentMock.mock.calls).toEqual([
        [
          issueItem,
          expectedCommentBody,
          expect.any(String),
          expect.any(Number),
          buttonLabel === 'OK & Close'
            ? { action: 'ok_and_close' }
            : { action: 'comment_and_close' },
        ],
      ]);
      expect(closeIssueMock.mock.calls).toEqual([
        [issueItem, 'close', expect.any(String), undefined, undefined],
      ]);
      expect(addCommentMock.mock.invocationCallOrder[0]).toBeLessThan(
        closeIssueMock.mock.invocationCallOrder[0],
      );
    },
  );

  it.each(commentThenCloseActions)(
    'commits $buttonLabel told that the comment step was sent by closing the item once without posting the comment again',
    async ({ buttonLabel }) => {
      const operations = buildOperations();
      const commit = await queuedCommitResumingFromSentStepCountFor(
        buttonLabel,
        operations,
      );

      await expect(commit(1)).resolves.toBeUndefined();

      expect(operations.addComment).not.toHaveBeenCalled();
      expect((operations.closeIssue as jest.Mock).mock.calls).toEqual([
        [issueItem, 'close', expect.any(String), undefined, undefined],
      ]);
    },
  );

  it.each(commentThenCloseActions)(
    'does not resend elapsed timing when retrying $buttonLabel after the comment was posted',
    async ({ buttonLabel }) => {
      const closeFailure = new Error('close failed once');
      const operations = buildOperations();
      operations.closeIssue = jest
        .fn()
        .mockRejectedValueOnce(closeFailure)
        .mockResolvedValueOnce(undefined);
      const commit = await queuedCommitResumingFromSentStepCountFor(
        buttonLabel,
        operations,
      );
      await expect(commit(0)).rejects.toBeInstanceOf(
        ConsoleActionPartiallySentError,
      );
      await expect(commit(1)).resolves.toBeUndefined();
      expect(operations.addComment).toHaveBeenCalledTimes(1);
      expect((operations.closeIssue as jest.Mock).mock.calls[1]).toEqual([
        issueItem,
        'close',
        expect.any(String),
        undefined,
        undefined,
      ]);
    },
  );

  it.each(
    commentThenCloseActions.flatMap((commentThenCloseAction) =>
      closeFailures.map((closeFailure) => ({
        ...commentThenCloseAction,
        ...closeFailure,
      })),
    ),
  )(
    'rejects the $buttonLabel commit told that the comment step was sent with a partially sent error counting the comment, without posting the comment again, when the close $closeFailureKind',
    async ({ buttonLabel, buildCloseFailure }) => {
      const closeFailure = buildCloseFailure();
      const operations = buildOperations();
      operations.closeIssue = jest.fn(async () => {
        throw closeFailure;
      });
      const commit = await queuedCommitResumingFromSentStepCountFor(
        buttonLabel,
        operations,
      );

      const rejection = await commit(1).then(
        () => null,
        (error: unknown) => error,
      );

      expect(rejection).toBeInstanceOf(ConsoleActionPartiallySentError);
      expect(rejection).toMatchObject({ sentStepCount: 1 });
      expect((rejection as ConsoleActionPartiallySentError).cause).toBe(
        closeFailure,
      );
      expect(operations.addComment).not.toHaveBeenCalled();
      expect((operations.closeIssue as jest.Mock).mock.calls).toEqual([
        [issueItem, 'close', expect.any(String), undefined, undefined],
      ]);
    },
  );

  it('rejects the Comment & Awaiting Workspace commit with the partially sent error without reporting a comment error when the comment was posted and the move to Awaiting Workspace fails because the network is unavailable', async () => {
    const partiallySentError = new ConsoleActionPartiallySentError(
      1,
      new TypeError('Failed to fetch'),
    );
    const addCommentAndMoveToAwaitingWorkspace = jest.fn(async () => {
      throw partiallySentError;
    });
    const onCommentError = jest.fn();
    const commit = await queuedCommitFor(
      'Comment & Awaiting Workspace',
      buildOperationsWithAtomicAwaitingWorkspace(
        addCommentAndMoveToAwaitingWorkspace,
      ),
      { onCommentError },
    );

    await expect(commit()).rejects.toBe(partiallySentError);

    expect(addCommentAndMoveToAwaitingWorkspace).toHaveBeenCalledTimes(1);
    expect(onCommentError).not.toHaveBeenCalled();
  });

  it.each([
    {
      name: 'standalone composer comment add-comment submit',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.change(view.getByPlaceholderText('Leave a comment…'), {
          target: { value: 'Persisted action comment.' },
        });
        fireEvent.click(view.getByText('Comment'));
      },
    },
    {
      name: 'set story',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: consoleStoryOptionsFixture,
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByTitle('Change agent or story'));
        fireEvent.change(view.getByRole('combobox', { name: 'Set story' }), {
          target: { value: consoleStoryOptionsFixture[0].id },
        });
      },
    },
    {
      name: 'set agent',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: consoleAgentOptionsFixture,
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByTitle('Change agent or story'));
        fireEvent.change(view.getByRole('combobox', { name: 'Set agent' }), {
          target: { value: consoleAgentOptionsFixture[0].id },
        });
      },
    },
    {
      name: 'set next action date',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('+1d'));
      },
    },
    {
      name: 'set next action date from the +3h snooze button',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('+3h'));
      },
    },
    {
      name: 'set in-tmux-by-human',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('In Tmux by human'));
      },
    },
    {
      name: 'plain close',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('Close', { exact: true }));
      },
    },
    {
      name: 'close not planned',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('Close as not planned'));
      },
    },
    {
      name: 'review approve and merge',
      tab: 'prs' as const,
      item: prItem,
      storyOptions: [],
      agentOptions: [],
      perform: async (view: ReturnType<typeof render>) => {
        await view.findByText('Approve & Merge');
        fireEvent.click(view.getByText('Approve & Merge'));
      },
    },
    {
      name: 'review mark unnecessary',
      tab: 'prs' as const,
      item: prItem,
      storyOptions: [],
      agentOptions: [],
      perform: async (view: ReturnType<typeof render>) => {
        await view.findByText('Unnecessary');
        fireEvent.click(view.getByText('Unnecessary'));
      },
    },
    {
      name: 'review mark totally wrong',
      tab: 'prs' as const,
      item: prItem,
      storyOptions: [],
      agentOptions: [],
      perform: async (view: ReturnType<typeof render>) => {
        await view.findByText('Totally wrong');
        fireEvent.click(view.getByText('Totally wrong'));
      },
    },
    {
      name: 'review request changes',
      tab: 'prs' as const,
      item: prItem,
      storyOptions: [],
      agentOptions: [],
      perform: async (view: ReturnType<typeof render>) => {
        const fileRow = await view.findByRole('button', {
          name: new RegExp(
            consoleChangedFilesFixture[0].path.split('/').at(-1) ?? '',
          ),
        });
        fireEvent.click(fileRow);
        fireEvent.click(
          view.getAllByRole('button', { name: /^Comment on line/ })[0],
        );
        fireEvent.change(
          view.getByPlaceholderText('Leave a review comment on this line…'),
          { target: { value: 'Please address this.' } },
        );
        fireEvent.click(
          view.container.querySelector(
            '.console-diff-composer-submit',
          ) as Element,
        );
        await waitFor(() =>
          expect(view.getByText('Reject')).not.toBeDisabled(),
        );
        fireEvent.click(view.getByText('Reject'));
      },
    },
    {
      name: 'delete all comments',
      tab: 'todo-by-human' as const,
      item: issueItem,
      storyOptions: [],
      agentOptions: [],
      perform: (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('⚠'));
        fireEvent.click(view.getByText('Delete All Comments'));
      },
    },
  ])(
    'requires the live request to carry the persisted actionId for $name',
    async ({ name: _name, tab, item, storyOptions, agentOptions, perform }) => {
      jest.useFakeTimers();
      localStorage.clear();
      const originalFetch = global.fetch;
      let descriptorAtFetch: string | null = null;
      const fetchMock = jest.fn(async () => {
        descriptorAtFetch = localStorage.getItem(
          CONSOLE_ACTION_DELIVERY_STORAGE_KEY,
        );
        return {
          ok: true,
          status: 200,
          json: async () => ({
            ok: true,
            comment: {
              id: 91,
              author: 'HiromiShikata',
              body: 'Persisted action comment.',
              createdAt: '2026-06-19T12:00:00.000Z',
            },
          }),
        };
      });
      global.fetch = fetchMock as unknown as typeof fetch;
      const QueueHarness = () => {
        const actionQueue = useConsoleActionQueue({
          isAirplaneModeOn: false,
          projectCode: 'acme',
        });
        const operations = useConsoleOperations('acme');
        return (
          <ConsoleItemDetailContainer
            tab={tab}
            item={item}
            caches={buildCaches({
              prFiles: tab === 'prs' ? consoleChangedFilesFixture : [],
            })}
            operations={operations}
            statusOptions={consoleStatusOptionsFixture}
            storyOptions={storyOptions}
            agentOptions={agentOptions}
            storyColors={consoleStoryColorsFixture}
            storyName="TDPM Console port"
            overlayStatus={null}
            now={Date.parse('2026-06-19T12:00:00.000Z')}
            onQueueAction={(input) => {
              actionQueue.enqueue({
                message: 'test action',
                color: 'blue',
                commit: input.commit,
                commitWithActionId: input.commitWithActionId,
                offline: input.offline,
                advance: () => {},
              });
            }}
            isAirplaneModeOn={false}
            onOfflineActionsCreate={actionQueue.offlineActionsCreate}
            pjcode="acme"
          />
        );
      };
      try {
        const view = render(<QueueHarness />);
        await perform(view);
        await waitFor(() => {
          expect(
            JSON.parse(
              localStorage.getItem(CONSOLE_ACTION_DELIVERY_STORAGE_KEY) ??
                'null',
            ),
          ).not.toHaveLength(0);
        });
        await act(async () => {
          jest.advanceTimersByTime(5000);
          await Promise.resolve();
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        const descriptor = JSON.parse(descriptorAtFetch ?? 'null')[0] as {
          requestBody: { actionId?: unknown };
        };
        const firstRequest = fetchMock.mock.calls[0] as unknown as [
          string,
          RequestInit,
        ];
        const requestBody = JSON.parse(firstRequest[1].body as string) as {
          actionId?: unknown;
        };
        expect(typeof descriptor.requestBody.actionId).toBe('string');
        expect(descriptor.requestBody.actionId).toBe(requestBody.actionId);
      } finally {
        global.fetch = originalFetch;
        jest.useRealTimers();
        localStorage.clear();
      }
    },
  );
});

describe('ConsoleItemDetailContainer onSetDependedIssueUrl bundling with Awaiting Workspace status', () => {
  const renderIssueDetailForDependedIssueUrl = (
    overrides: Partial<ConsoleItemDetailContainerProps> = {},
  ) =>
    render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={issueItem}
        caches={buildCaches()}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
        {...overrides}
      />,
    );

  const findAwaitingWorkspaceOption = () => {
    const option = consoleStatusOptionsFixture.find(
      (o) => o.name === AWAITING_WORKSPACE_NAME,
    );
    if (option === undefined) {
      throw new Error(
        'consoleStatusOptionsFixture is missing an Awaiting Workspace option',
      );
    }
    return option;
  };
  const awaitingWorkspaceOption = findAwaitingWorkspaceOption();

  const dependedIssueUrlToSubmit = 'https://github.com/owner/repo/issues/99';

  const submitDependedIssueUrl = (
    getByTitle: (text: string) => HTMLElement,
    getByPlaceholderText: (text: string) => HTMLElement,
    getByText: (text: string) => HTMLElement,
    url: string = dependedIssueUrlToSubmit,
  ): void => {
    fireEvent.click(getByTitle('Rare actions'));
    fireEvent.change(getByPlaceholderText('Depended issue URL'), {
      target: { value: url },
    });
    fireEvent.click(getByText('Set Depended Issue'));
  };

  it('queues exactly one set_status action for Awaiting Workspace, with the overlayPatch matching the Status badge, when submitting a Depended Issue URL', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];
    expect(input.kind).toEqual({
      type: 'set_status',
      optionName: AWAITING_WORKSPACE_NAME,
    });
    expect(input.item).toBe(issueItem);
    expect(input.overlayPatch).toEqual({
      done: true,
      status: { name: 'Awaiting Workspace', color: 'BLUE' },
    });
  });

  it('bundles the same Awaiting Workspace transition again on a second submission after the panel reopens with an empty field', async () => {
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(3500)
      .mockReturnValueOnce(5000);
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const {
      getByTitle,
      getByPlaceholderText,
      getByText,
      queryByPlaceholderText,
    } = renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(
      getByTitle,
      getByPlaceholderText,
      getByText,
      'https://github.com/owner/repo/issues/99',
    );
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await onQueueAction.mock.calls[0][0].commit(0);
    });
    await waitFor(() => {
      expect(queryByPlaceholderText('Depended issue URL')).toBeNull();
    });

    submitDependedIssueUrl(
      getByTitle,
      getByPlaceholderText,
      getByText,
      'https://github.com/owner/repo/issues/100',
    );
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(2);
    });

    for (const call of onQueueAction.mock.calls) {
      expect(call[0].kind).toEqual({
        type: 'set_status',
        optionName: AWAITING_WORKSPACE_NAME,
      });
    }
    expect(onQueueAction.mock.calls[1][0].offline[0].requestBody).toEqual({
      pjcode: 'acme',
      issueUrl: issueItem.url,
      dependedIssueUrl: 'https://github.com/owner/repo/issues/100',
      projectItemId: issueItem.projectItemId,
      replaceExisting: true,
      openedToActionMs: 4000,
      elapsedAction: 'set_depended_issue_url',
      elapsedValue: 'https://github.com/owner/repo/issues/100',
    });
    expect(onQueueAction.mock.calls[1][0].offline[1].requestBody).toEqual(
      buildTriageRequest('acme', issueItem, 'set_status', {
        statusName: AWAITING_WORKSPACE_NAME,
      }),
    );
    now.mockRestore();
  });

  it('runs the bundled commit by writing the depended issue URL and then the Awaiting Workspace status, in that order, without ever calling operations.addComment', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];
    expect(operations.replaceDependedIssueUrl).not.toHaveBeenCalled();
    expect(operations.setStatus).not.toHaveBeenCalled();

    await input.commit(0);

    const replaceDependedIssueUrlMock =
      operations.replaceDependedIssueUrl as jest.Mock;
    const setStatusMock = operations.setStatus as jest.Mock;
    expect(replaceDependedIssueUrlMock.mock.calls).toEqual([
      [
        issueItem,
        dependedIssueUrlToSubmit,
        expect.any(Number),
        { action: 'set_depended_issue_url', value: dependedIssueUrlToSubmit },
      ],
    ]);
    expect(setStatusMock.mock.calls).toEqual([
      [issueItem, awaitingWorkspaceOption, undefined, undefined, undefined],
    ]);
    expect(
      replaceDependedIssueUrlMock.mock.invocationCallOrder[0],
    ).toBeLessThan(setStatusMock.mock.invocationCallOrder[0]);
    expect(operations.addComment).not.toHaveBeenCalled();
  });

  it.each([
    {
      sentStepCount: 0,
      expectedSetDependedIssueUrlCalls: [
        [
          issueItem,
          dependedIssueUrlToSubmit,
          expect.any(Number),
          { action: 'set_depended_issue_url', value: dependedIssueUrlToSubmit },
        ],
      ],
      expectedSetStatusCalls: [
        [issueItem, awaitingWorkspaceOption, undefined, undefined, undefined],
      ],
    },
    {
      sentStepCount: 1,
      expectedSetDependedIssueUrlCalls: [],
      expectedSetStatusCalls: [
        [issueItem, awaitingWorkspaceOption, undefined, undefined, undefined],
      ],
    },
  ])(
    'commit told sentStepCount $sentStepCount re-runs only the steps not yet sent',
    async ({
      sentStepCount,
      expectedSetDependedIssueUrlCalls,
      expectedSetStatusCalls,
    }) => {
      const operations = buildOperations();
      const onQueueAction = jest.fn();
      const { getByTitle, getByPlaceholderText, getByText } =
        renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });
      submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);
      await waitFor(() => {
        expect(onQueueAction).toHaveBeenCalledTimes(1);
      });
      const input = onQueueAction.mock.calls[0][0];

      await input.commit(sentStepCount);

      expect(
        (operations.replaceDependedIssueUrl as jest.Mock).mock.calls,
      ).toEqual(expectedSetDependedIssueUrlCalls);
      expect((operations.setStatus as jest.Mock).mock.calls).toEqual(
        expectedSetStatusCalls,
      );
    },
  );

  it('rejects the commit with a partially sent error counting the depended issue URL write when the status write fails', async () => {
    const operations = buildOperations();
    const statusFailure = new Error('status write failed');
    operations.setStatus = jest.fn(async () => {
      throw statusFailure;
    });
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });
    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];

    const rejection = await input.commit(0).then(
      () => null,
      (error: unknown) => error,
    );

    expect(rejection).toBeInstanceOf(ConsoleActionPartiallySentError);
    expect(rejection).toMatchObject({ sentStepCount: 1 });
    expect((rejection as ConsoleActionPartiallySentError).cause).toBe(
      statusFailure,
    );
    expect(operations.replaceDependedIssueUrl).toHaveBeenCalledWith(
      issueItem,
      dependedIssueUrlToSubmit,
      expect.any(Number),
      {
        action: 'set_depended_issue_url',
        value: 'https://github.com/owner/repo/issues/99',
      },
    );
  });

  it('keeps the Rare actions panel open with the typed URL while the queued write is still pending', async () => {
    const operations = buildOperations();
    operations.replaceDependedIssueUrl = jest.fn(() => new Promise(() => {}));
    const onQueueAction = jest.fn(
      (input: { commit: (sentStepCount: number) => Promise<void> }) => {
        void input.commit(0);
      },
    );
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(getByPlaceholderText('Depended issue URL')).toHaveValue(
      dependedIssueUrlToSubmit,
    );
  });

  it('shows the error of a failed queued depended issue URL write and keeps the typed URL in the Rare actions field', async () => {
    const operations = buildOperations();
    operations.replaceDependedIssueUrl = jest.fn(async () => {
      throw new Error('replace failed');
    });
    const onQueueAction = jest.fn(
      (input: { commit: (sentStepCount: number) => Promise<void> }) => {
        input.commit(0).catch(() => undefined);
      },
    );
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(getByText(/replace failed/)).toBeInTheDocument();
    });
    expect(getByPlaceholderText('Depended issue URL')).toHaveValue(
      dependedIssueUrlToSubmit,
    );
  });

  it('builds a two-entry offline payload array for the depended issue URL write and then the Awaiting Workspace status write', async () => {
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(3500);
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ onQueueAction });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];
    const expectedBase = {
      itemUrl: issueItem.url,
      projectItemId: issueItem.projectItemId,
      itemNumber: issueItem.number,
      repo: issueItem.repo,
      nameWithOwner: issueItem.nameWithOwner,
      isPr: issueItem.isPr,
    };

    expect(input.offline).toEqual([
      {
        ...expectedBase,
        apiPath: SET_DEPENDED_ISSUE_URL_OPERATION_PATH,
        requestBody: {
          pjcode: 'acme',
          issueUrl: issueItem.url,
          dependedIssueUrl: dependedIssueUrlToSubmit,
          projectItemId: issueItem.projectItemId,
          replaceExisting: true,
          openedToActionMs: 2500,
          elapsedAction: 'set_depended_issue_url',
          elapsedValue: 'https://github.com/owner/repo/issues/99',
        },
      },
      {
        ...expectedBase,
        apiPath: TRIAGE_OPERATION_PATH,
        requestBody: {
          ...buildTriageRequest('acme', issueItem, 'set_status', {
            statusName: AWAITING_WORKSPACE_NAME,
          }),
        },
      },
    ]);
    now.mockRestore();
  });

  it('never produces a comment offline payload or calls operations.addComment for the bundled Set Depended Issue action', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];

    expect(
      (input.offline ?? []).some(
        (payload: ConsoleOfflinePayload) =>
          payload.apiPath === COMMENT_OPERATION_PATH,
      ),
    ).toBe(false);

    await input.commit(0);
    expect(operations.addComment).not.toHaveBeenCalled();
  });

  it('calls only operations.replaceDependedIssueUrl, with no onQueueAction call and no Status write, when no status option named Awaiting Workspace exists', async () => {
    const statusOptionsWithoutAwaitingWorkspace =
      consoleStatusOptionsFixture.filter(
        (o) => o.name !== AWAITING_WORKSPACE_NAME,
      );
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({
        operations,
        onQueueAction,
        statusOptions: statusOptionsWithoutAwaitingWorkspace,
      });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText);

    await waitFor(() => {
      expect(operations.replaceDependedIssueUrl).toHaveBeenCalledWith(
        issueItem,
        dependedIssueUrlToSubmit,
        expect.any(Number),
        {
          action: 'set_depended_issue_url',
          value: 'https://github.com/owner/repo/issues/99',
        },
      );
    });
    expect(onQueueAction).not.toHaveBeenCalled();
    expect(operations.setStatus).not.toHaveBeenCalled();
  });

  it('prefills the Rare actions field with the item current depended issue URLs, one per line', () => {
    const itemWithDependedIssueUrls = {
      ...issueItem,
      dependedIssueUrls: [
        'https://github.com/owner/repo/issues/10',
        'https://github.com/owner/repo/pull/11',
      ],
    };
    const { getByTitle, getByPlaceholderText } =
      renderIssueDetailForDependedIssueUrl({
        item: itemWithDependedIssueUrls,
      });

    fireEvent.click(getByTitle('Rare actions'));

    expect(getByPlaceholderText('Depended issue URL')).toHaveValue(
      'https://github.com/owner/repo/issues/10\nhttps://github.com/owner/repo/pull/11',
    );
  });

  it('saves several URLs as one comma-joined replace payload and queues the Awaiting Workspace move', async () => {
    const now = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(1000)
      .mockReturnValueOnce(3500);
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({ operations, onQueueAction });

    submitDependedIssueUrl(
      getByTitle,
      getByPlaceholderText,
      getByText,
      'https://github.com/owner/repo/issues/1\nhttps://github.com/owner/repo/pull/2',
    );

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];
    expect(input.offline[0].requestBody).toEqual({
      pjcode: 'acme',
      issueUrl: issueItem.url,
      dependedIssueUrl:
        'https://github.com/owner/repo/issues/1,https://github.com/owner/repo/pull/2',
      projectItemId: issueItem.projectItemId,
      replaceExisting: true,
      openedToActionMs: 2500,
      elapsedAction: 'set_depended_issue_url',
      elapsedValue:
        'https://github.com/owner/repo/issues/1,https://github.com/owner/repo/pull/2',
    });
    expect(input.offline[1].requestBody).toEqual(
      buildTriageRequest('acme', issueItem, 'set_status', {
        statusName: AWAITING_WORKSPACE_NAME,
      }),
    );

    await input.commit(0);

    expect(operations.replaceDependedIssueUrl).toHaveBeenCalledWith(
      issueItem,
      'https://github.com/owner/repo/issues/1,https://github.com/owner/repo/pull/2',
      expect.any(Number),
      {
        action: 'set_depended_issue_url',
        value:
          'https://github.com/owner/repo/issues/1,https://github.com/owner/repo/pull/2',
      },
    );
    expect(operations.setStatus).toHaveBeenCalledWith(
      issueItem,
      awaitingWorkspaceOption,
      undefined,
      undefined,
      undefined,
    );
    now.mockRestore();
  });

  it('saves a line deletion as a replace of the remaining URL only, and still queues the Awaiting Workspace move', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const itemWithTwoDependedIssueUrls = {
      ...issueItem,
      dependedIssueUrls: [
        'https://github.com/owner/repo/issues/10',
        'https://github.com/owner/repo/issues/11',
      ],
    };
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({
        item: itemWithTwoDependedIssueUrls,
        operations,
        onQueueAction,
      });

    submitDependedIssueUrl(
      getByTitle,
      getByPlaceholderText,
      getByText,
      'https://github.com/owner/repo/issues/10',
    );

    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledTimes(1);
    });
    const input = onQueueAction.mock.calls[0][0];
    expect(input.offline[0].requestBody.dependedIssueUrl).toBe(
      'https://github.com/owner/repo/issues/10',
    );
    expect(input.kind).toEqual({
      type: 'set_status',
      optionName: AWAITING_WORKSPACE_NAME,
    });
  });

  it('clearing the field replaces with an empty value immediately, without queuing a status move', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const itemWithDependedIssueUrl = {
      ...issueItem,
      dependedIssueUrls: ['https://github.com/owner/repo/issues/10'],
    };
    const { getByTitle, getByPlaceholderText, getByText } =
      renderIssueDetailForDependedIssueUrl({
        item: itemWithDependedIssueUrl,
        operations,
        onQueueAction,
      });

    submitDependedIssueUrl(getByTitle, getByPlaceholderText, getByText, '');

    await waitFor(() => {
      expect(operations.replaceDependedIssueUrl).toHaveBeenCalledWith(
        itemWithDependedIssueUrl,
        '',
        expect.any(Number),
        { action: 'set_depended_issue_url', value: '' },
      );
    });
    expect(onQueueAction).not.toHaveBeenCalled();
    expect(operations.setStatus).not.toHaveBeenCalled();
  });
});

describe('ConsoleItemDetailContainer depended issue save outcomes and reopened prefill', () => {
  const OFFLINE_QUEUE_KEY = 'console-offline-action-queue';
  const urlA = 'https://github.com/owner/repo/issues/1';
  const urlB = 'https://github.com/owner/repo/issues/2';
  const itemWithDependedIssues = {
    ...issueItem,
    dependedIssueUrls: [urlA, urlB],
  };
  const statusOptionsWithoutAwaitingWorkspace =
    consoleStatusOptionsFixture.filter(
      (o) => o.name !== AWAITING_WORKSPACE_NAME,
    );

  const readStoredOfflineQueue = (): unknown[] =>
    JSON.parse(localStorage.getItem(OFFLINE_QUEUE_KEY) ?? '[]');

  const openRareActionsAndSubmit = (
    view: ReturnType<typeof render>,
    urlsText: string,
  ): void => {
    fireEvent.click(view.getByTitle('Rare actions'));
    fireEvent.change(view.getByPlaceholderText('Depended issue URL'), {
      target: { value: urlsText },
    });
    fireEvent.click(view.getByText('Set Depended Issue'));
  };

  const readRareActionsTextareaValue = (view: ReturnType<typeof render>) =>
    (view.getByPlaceholderText('Depended issue URL') as HTMLTextAreaElement)
      .value;

  const renderDirect = (
    operations: ConsoleOperationsApi,
    statusOptions = consoleStatusOptionsFixture,
  ) =>
    render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={itemWithDependedIssues}
        caches={buildCaches()}
        operations={operations}
        statusOptions={statusOptions}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
      />,
    );

  const renderWithRealQueue = (
    operations: ConsoleOperationsApi,
    isAirplaneModeOn: boolean,
  ) => {
    const queueHandles = {
      undoFirstPending: (): void => {
        throw new Error('The queue harness has not rendered yet');
      },
    };
    const QueueHarness = () => {
      const actionQueue = useConsoleActionQueue({
        isAirplaneModeOn,
        projectCode: 'acme',
      });
      queueHandles.undoFirstPending = () => {
        actionQueue.undo(actionQueue.pending[0].id);
      };
      return (
        <ConsoleItemDetailContainer
          tab="todo-by-human"
          item={itemWithDependedIssues}
          caches={buildCaches()}
          operations={operations}
          statusOptions={consoleStatusOptionsFixture}
          storyOptions={[]}
          agentOptions={[]}
          storyColors={consoleStoryColorsFixture}
          storyName="TDPM Console port"
          overlayStatus={null}
          now={Date.parse('2026-06-19T12:00:00.000Z')}
          onQueueAction={(input) => {
            actionQueue.enqueue({
              message: 'Set depended issue URL',
              color: 'blue',
              commit: input.commit,
              onUncommitted: input.onUncommitted,
              offline: input.offline,
              advance: () => {},
              revertAdvance: input.revertAdvance,
            });
          }}
          isAirplaneModeOn={isAirplaneModeOn}
          onOfflineActionsCreate={actionQueue.offlineActionsCreate}
          pjcode="acme"
        />
      );
    };
    const view = render(<QueueHarness />);
    return { view, queueHandles };
  };

  const runFakeWindow = async (): Promise<void> => {
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });
  };

  it('collapses the panel with no error when a queued save fails with a network error and its payloads are held offline', async () => {
    jest.useFakeTimers();
    localStorage.clear();
    try {
      const operations = buildOperations();
      (operations.replaceDependedIssueUrl as jest.Mock).mockRejectedValue(
        new TypeError('Failed to fetch'),
      );
      const { view } = renderWithRealQueue(operations, false);

      openRareActionsAndSubmit(view, urlB);
      await runFakeWindow();

      await waitFor(() => {
        expect(readStoredOfflineQueue()).toHaveLength(2);
      });
      await waitFor(() => {
        expect(view.queryByPlaceholderText('Depended issue URL')).toBeNull();
      });
      expect(
        view.container.querySelector('.console-settings-modal-error'),
      ).toBeNull();
    } finally {
      jest.useRealTimers();
      localStorage.clear();
    }
  });

  it('keeps the typed URL and shows the undo outcome as an error when the user undoes the queued save before it runs', async () => {
    jest.useFakeTimers();
    localStorage.clear();
    try {
      const operations = buildOperations();
      const { view, queueHandles } = renderWithRealQueue(operations, false);

      openRareActionsAndSubmit(view, urlB);
      await act(async () => {
        queueHandles.undoFirstPending();
        jest.advanceTimersByTime(6000);
        await Promise.resolve();
      });

      await waitFor(() => {
        expect(
          view.getByText(
            'The depended issue URL change was undone and not saved.',
          ),
        ).toBeTruthy();
      });
      expect(readRareActionsTextareaValue(view)).toBe(urlB);
      expect(operations.replaceDependedIssueUrl).not.toHaveBeenCalled();
      expect(operations.setStatus).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      localStorage.clear();
    }
  });

  it('collapses the panel with no error when airplane mode holds the queued save offline', async () => {
    jest.useFakeTimers();
    localStorage.clear();
    try {
      const operations = buildOperations();
      const { view } = renderWithRealQueue(operations, true);

      openRareActionsAndSubmit(view, urlB);
      await runFakeWindow();

      await waitFor(() => {
        expect(readStoredOfflineQueue()).toHaveLength(2);
      });
      await waitFor(() => {
        expect(view.queryByPlaceholderText('Depended issue URL')).toBeNull();
      });
      expect(
        view.container.querySelector('.console-settings-modal-error'),
      ).toBeNull();
      expect(operations.replaceDependedIssueUrl).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
      localStorage.clear();
    }
  });

  it.each([
    {
      outcomeCase:
        'the list is emptied while an Awaiting Workspace option exists',
      statusOptions: consoleStatusOptionsFixture,
      submittedText: '',
      expectedReopenedText: '',
    },
    {
      outcomeCase:
        'the list is changed while no Awaiting Workspace option exists',
      statusOptions: statusOptionsWithoutAwaitingWorkspace,
      submittedText: urlB,
      expectedReopenedText: urlB,
    },
  ])(
    'reopens the panel with the saved list, not the previous list, on the direct path when $outcomeCase',
    async ({ statusOptions, submittedText, expectedReopenedText }) => {
      const operations = buildOperations();
      const view = renderDirect(operations, statusOptions);

      openRareActionsAndSubmit(view, submittedText);
      await waitFor(() => {
        expect(view.queryByPlaceholderText('Depended issue URL')).toBeNull();
      });
      expect(operations.replaceDependedIssueUrl).toHaveBeenCalledTimes(1);

      fireEvent.click(view.getByTitle('Rare actions'));
      expect(readRareActionsTextareaValue(view)).toBe(expectedReopenedText);
    },
  );

  it('reopens the panel with the saved list, not the previous list, on the queued path when the list is changed and an Awaiting Workspace option exists', async () => {
    jest.useFakeTimers();
    localStorage.clear();
    try {
      const operations = buildOperations();
      const { view } = renderWithRealQueue(operations, false);

      fireEvent.click(view.getByTitle('Rare actions'));
      expect(readRareActionsTextareaValue(view)).toBe(`${urlA}\n${urlB}`);
      fireEvent.change(view.getByPlaceholderText('Depended issue URL'), {
        target: { value: urlB },
      });
      fireEvent.click(view.getByText('Set Depended Issue'));
      await runFakeWindow();
      await waitFor(() => {
        expect(view.queryByPlaceholderText('Depended issue URL')).toBeNull();
      });

      fireEvent.click(view.getByTitle('Rare actions'));
      expect(readRareActionsTextareaValue(view)).toBe(urlB);
    } finally {
      jest.useRealTimers();
      localStorage.clear();
    }
  });

  it('reopens the panel with the item prop list, not the saved list, after the item prop changed to a different list and returned to the base list on the direct path', async () => {
    const operations = buildOperations();
    const renderItemWithDependedIssueUrls = (dependedIssueUrls: string[]) => (
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={{ ...issueItem, dependedIssueUrls }}
        caches={buildCaches()}
        operations={operations}
        statusOptions={statusOptionsWithoutAwaitingWorkspace}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
      />
    );
    const view = render(renderItemWithDependedIssueUrls([urlA, urlB]));

    openRareActionsAndSubmit(view, urlB);
    await waitFor(() => {
      expect(view.queryByPlaceholderText('Depended issue URL')).toBeNull();
    });
    expect(operations.replaceDependedIssueUrl).toHaveBeenCalledTimes(1);

    view.rerender(renderItemWithDependedIssueUrls([urlB]));
    view.rerender(renderItemWithDependedIssueUrls([urlA, urlB]));

    fireEvent.click(view.getByTitle('Rare actions'));
    expect(readRareActionsTextareaValue(view)).toBe(`${urlA}\n${urlB}`);
  });

  it('reopens the panel with the item prop list when the item changed while a depended issue save was in flight and later returned to the save base list', async () => {
    const operations = buildOperations();
    let resolvePendingReplace: () => void = () => {};
    operations.replaceDependedIssueUrl = jest.fn(
      () =>
        new Promise<void>((resolve) => {
          resolvePendingReplace = resolve;
        }),
    );
    const urlC = 'https://github.com/o/r/issues/3';
    const renderItemWithDependedIssueUrls = (dependedIssueUrls: string[]) => (
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={{ ...issueItem, dependedIssueUrls }}
        caches={buildCaches()}
        operations={operations}
        statusOptions={statusOptionsWithoutAwaitingWorkspace}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        isAirplaneModeOn={false}
        onOfflineActionsCreate={jest.fn()}
        pjcode="acme"
      />
    );
    const view = render(renderItemWithDependedIssueUrls([urlA, urlB]));

    openRareActionsAndSubmit(view, urlB);
    await waitFor(() => {
      expect(operations.replaceDependedIssueUrl).toHaveBeenCalledTimes(1);
    });

    view.rerender(renderItemWithDependedIssueUrls([urlB, urlC]));

    await act(async () => {
      resolvePendingReplace();
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(view.queryByPlaceholderText('Depended issue URL')).toBeNull();
    });

    view.rerender(renderItemWithDependedIssueUrls([urlA, urlB]));

    fireEvent.click(view.getByTitle('Rare actions'));
    expect(readRareActionsTextareaValue(view)).toBe(`${urlA}\n${urlB}`);
  });

  it('reopens the panel with the saved list on the queued path when the replace write succeeds and the status write fails with a non-network error', async () => {
    jest.useFakeTimers();
    localStorage.clear();
    try {
      const operations = buildOperations();
      operations.setStatus = jest.fn(async () => {
        throw new Error('status write failed');
      });
      const { view } = renderWithRealQueue(operations, false);

      openRareActionsAndSubmit(view, urlB);
      await runFakeWindow();
      await waitFor(() => {
        expect(view.getByText(/status write failed/)).toBeTruthy();
      });
      expect(operations.replaceDependedIssueUrl).toHaveBeenCalledTimes(1);

      fireEvent.click(view.getByTitle('Rare actions'));
      fireEvent.click(view.getByTitle('Rare actions'));
      expect(readRareActionsTextareaValue(view)).toBe(urlB);
    } finally {
      jest.useRealTimers();
      localStorage.clear();
    }
  });
});
