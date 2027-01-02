import { act, fireEvent, render, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import {
  flushPersistedConsoleActions,
  replacePersistedConsoleActionsForStory,
  setPersistedConsoleActionsForStory,
  whenPersistedWritesSettled,
} from '../hooks/consoleActionDelivery';
import { ACTION_TOAST_DELAY_MS } from '../logic/actionToast';

const readDurableSubmits = async (): Promise<
  Array<Record<string, unknown>>
> => {
  await whenPersistedWritesSettled();
  return durableSubmitQueueStore.listActions();
};

import {
  ConsoleActionPartiallySentError,
  type ConsoleOfflinePayload,
  type ConsoleOfflineQueuedAction,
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
import { COMMENT_OPERATION_PATH, ConsoleNetworkError } from '../lib/consoleApi';
import { CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID } from '../lib/consoleOpenedItemMediaPreview';
import { durableSubmitQueueStore } from '../lib/durableSubmitQueueStore';
import { registerPendingUploadBatch } from '../lib/pendingUploads';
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

jest.mock(
  '../logic/unsentCommentSendStorage',
  () => ({
    recordUnsentCommentSend: jest.fn(() => 'unsent-send-id'),
    restoreUnsentCommentSend: jest.fn(),
    settleUnsentCommentSend: jest.fn(),
    updateUnsentCommentSendBody: jest.fn(),
  }),
  { virtual: true },
);

const unsentCommentSendStorage = jest.requireMock(
  '../logic/unsentCommentSendStorage',
) as {
  recordUnsentCommentSend: jest.Mock;
  restoreUnsentCommentSend: jest.Mock;
  settleUnsentCommentSend: jest.Mock;
  updateUnsentCommentSendBody: jest.Mock;
};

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
    fetchCrossReferences: async () => [],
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
    crossReferences: new ResourceCache(client.fetchCrossReferences),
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

type ItemDetailProps = ComponentProps<typeof ConsoleItemDetailContainer>;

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
      pjcode="acme"
    />
  );
};

const DurableSubmitQueueHarness = ({
  tab,
  item,
  storyOptions,
  agentOptions,
}: Pick<ItemDetailProps, 'tab' | 'item' | 'storyOptions' | 'agentOptions'>) => {
  const actionQueue = useConsoleActionQueue({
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
          onUncommitted: input.onUncommitted,
          offline: input.offline,
          advance: () => {},
        });
      }}
      pjcode="acme"
    />
  );
};

const storedClientDiagnosticsRaw = (): string =>
  JSON.stringify(
    Object.keys(globalThis.localStorage)
      .filter((key) => key.startsWith('console-client-diagnostics:'))
      .flatMap(
        (key) =>
          JSON.parse(globalThis.localStorage.getItem(key) ?? '[]') as unknown[],
      ),
  );

describe('ConsoleItemDetailContainer', () => {
  it('keeps the cached media preview until both the body and comments have loaded', async () => {
    let resolveBody: (value: string) => void = () => {};
    let resolveComments: (
      value: (ConsoleComment & { id: number })[],
    ) => void = () => {};
    const body = new Promise<string>((resolve) => {
      resolveBody = resolve;
    });
    const comments = new Promise<(ConsoleComment & { id: number })[]>(
      (resolve) => {
        resolveComments = resolve;
      },
    );
    const caches = buildCaches();
    caches.body = new ResourceCache(async () => body);
    caches.comments = new ResourceCache(async () => comments);
    document.body.insertAdjacentHTML(
      'beforeend',
      `<div id="${CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID}"><img src="/api/img?url=detail"></div>`,
    );

    const view = render(
      <ConsoleItemDetailContainer
        pjcode="acme"
        tab="todo-by-human"
        item={issueItem}
        caches={caches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
      />,
    );

    await view.findByText('Loading description...');
    await view.findByText('Loading comments...');
    expect(
      document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
    ).not.toBeNull();

    resolveBody('# loaded body');
    await waitFor(() => {
      expect(view.queryByText('Loading description...')).toBeNull();
    });
    expect(
      document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
    ).not.toBeNull();

    resolveComments([]);
    await waitFor(() => {
      expect(
        document.getElementById(CONSOLE_OPENED_ITEM_MEDIA_PREVIEW_ID),
      ).toBeNull();
    });
  });

  it('records a pending-upload Comment before claim or draft clearing can fail', () => {
    unsentCommentSendStorage.recordUnsentCommentSend.mockClear();
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        pjcode="acme"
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
      />,
    );

    const body = 'Keep this text\n\n![uploading screenshot.png]()';
    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: body },
    });
    fireEvent.click(getByText('Comment'));

    expect(
      unsentCommentSendStorage.recordUnsentCommentSend,
    ).toHaveBeenCalledWith(issueItem.projectItemId, body);
  });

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
      'Confirmed & Close',
      (view: ReturnType<typeof render>) => {
        fireEvent.click(view.getByText('Confirmed & Close'));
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
        />,
      );
      press(view);

      const payloads = onQueueAction.mock.calls[0]?.[0].offline;
      expect(payloads).toHaveLength(expectedPayloadCount);
      expect(payloads?.[0]?.itemTitle).toBe(issueItem.title);
      expect(payloads?.[0]?.requestBody).toEqual(
        expect.objectContaining({
          openedToActionMs: pressedAtMs - openedAtMs,
          elapsedAction:
            _name === 'Confirmed & Close'
              ? 'confirmed_and_close'
              : 'comment_and_close',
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
      />,
    );
    clearConsoleItemOpenTimesForTest();
    fireEvent.click(view.getByText('+1h'));
    expect(onQueueAction.mock.calls[0]?.[0].offline[0]?.itemTitle).toBe(
      issueItem.title,
    );
    expect(onQueueAction.mock.calls[0]?.[0].offline[0].requestBody).not.toEqual(
      expect.objectContaining({
        openedToActionMs: expect.anything(),
        elapsedAction: expect.anything(),
      }),
    );
    now.mockRestore();
  });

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
          pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
          pjcode="acme"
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
          pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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

  it('clicking Confirmed & Close calls onQueueAction immediately even when addComment never resolves, and commit calls addComment then closeIssue', async () => {
    const operations = buildOperations();
    let resolveAddComment: (() => void) | undefined;
    operations.addComment = jest.fn(
      () =>
        new Promise((resolve) => {
          resolveAddComment = () =>
            resolve({
              id: 5,
              author: 'HiromiShikata',
              body: 'confirmed',
              createdAt: '2026-06-19T11:58:00.000Z',
            });
        }),
    );
    const onQueueAction = jest.fn();
    const { getByText } = render(
      <ConsoleItemDetailContainer
        pjcode="acme"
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
      />,
    );
    fireEvent.click(getByText('Confirmed & Close'));
    await waitFor(() => {
      expect(onQueueAction).toHaveBeenCalledWith(
        expect.objectContaining({
          kind: { type: 'confirmed_and_close' },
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
        'confirmed',
        expect.any(String),
        expect.any(Number),
        { action: 'confirmed_and_close' },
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

  it('queues the issue rename as a background action and closes the title editor without waiting for GitHub', async () => {
    const operations = buildOperations();
    (operations.issueRename as jest.Mock).mockReturnValue(
      new Promise<void>(() => {}),
    );
    const onQueueAction = jest.fn();
    const { getByRole, queryByRole } = render(
      <ConsoleItemDetailContainer
        pjcode="acme"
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
      />,
    );

    fireEvent.click(getByRole('button', { name: 'Edit title' }));
    fireEvent.change(getByRole('textbox', { name: 'Edit title' }), {
      target: { value: 'Renamed issue title' },
    });
    fireEvent.click(getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(queryByRole('textbox', { name: 'Edit title' })).toBeNull(),
    );
    expect(onQueueAction).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: { type: 'issue_rename' },
        item: issueItem,
      }),
    );
    expect(operations.issueRename).not.toHaveBeenCalled();
    const queued = onQueueAction.mock.calls[0][0];
    const persistedActionId = String(queued.offline[0]?.requestBody.actionId);
    void queued.commit(0, persistedActionId);
    expect(operations.issueRename).toHaveBeenCalledWith(
      issueItem,
      'Renamed issue title',
      persistedActionId,
    );
  });

  it('holds and replays an issue rename with the live request contract while offline', async () => {
    localStorage.clear();
    jest.useFakeTimers();
    let view: ReturnType<typeof render> | undefined;
    try {
      const offlineFetch = jest.fn<Promise<never>, [string, RequestInit?]>(
        async () => {
          throw new TypeError('offline');
        },
      );
      global.fetch = offlineFetch as unknown as typeof fetch;
      view = render(
        <DurableSubmitQueueHarness
          tab="todo-by-human"
          item={issueItem}
          storyOptions={[]}
          agentOptions={[]}
        />,
      );
      fireEvent.click(view.getByRole('button', { name: 'Edit title' }));
      fireEvent.change(view.getByRole('textbox', { name: 'Edit title' }), {
        target: { value: 'Offline renamed issue title' },
      });
      fireEvent.click(view.getByRole('button', { name: 'Save' }));

      await act(async () => {
        await whenPersistedWritesSettled();
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(
          offlineFetch.mock.calls.filter(([url]) => url === '/api/renameissue'),
        ).toHaveLength(2),
      );
      const held = (await readDurableSubmits())[0];
      expect(held).toEqual(
        expect.objectContaining({
          apiPath: '/api/renameissue',
          requestBody: expect.objectContaining({
            issueUrl: issueItem.url,
            newTitle: 'Offline renamed issue title',
          }),
          message: expect.any(String),
          color: expect.any(String),
          enqueuedAt: expect.any(Number),
          actionId: expect.any(String),
        }),
      );

      const replayFetch = jest.fn<Promise<Response>, [string, RequestInit?]>(
        async () =>
          ({
            ok: true,
            status: 200,
            json: async () => ({}),
          }) as Response,
      );
      global.fetch = replayFetch as unknown as typeof fetch;
      await flushPersistedConsoleActions();
      expect(await readDurableSubmits()).toHaveLength(0);
      expect(replayFetch).toHaveBeenCalledWith(
        '/api/renameissue',
        expect.objectContaining({
          method: 'POST',
          body: expect.any(String),
        }),
      );
      const replayRequest = replayFetch.mock.calls.find(
        ([url]) => url === '/api/renameissue',
      )?.[1] as RequestInit;
      expect(JSON.parse(String(replayRequest.body))).toEqual(
        expect.objectContaining(held.requestBody as object),
      );
    } finally {
      view?.unmount();
      await replacePersistedConsoleActionsForStory([]);
      localStorage.clear();
      jest.useRealTimers();
    }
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
        pjcode="acme"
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

  it('passes the create-task bridge through to the comment create-workflow-issue dialog so it opens and closes the bridge', async () => {
    const comment = {
      id: 1,
      author: 'HiromiShikata',
      body: 'Please split the token validation into its own tested function.',
      createdAt: '2026-06-17T06:12:40.000Z',
    };
    const bridgeCaches = buildCaches();
    bridgeCaches.comments = new ResourceCache(async () => [comment]);
    const openDialog = jest.fn();
    const closeDialog = jest.fn();
    const { container, unmount } = render(
      <ConsoleItemDetailContainer
        pjcode="acme"
        tab="prs"
        item={prItem}
        caches={bridgeCaches}
        operations={buildOperations()}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-06-19T12:00:00.000Z')}
        onQueueAction={jest.fn()}
        onCreateIssueFromComment={{
          onSubmitProject: jest.fn().mockResolvedValue(undefined),
          onSubmitWorkflow: jest.fn().mockResolvedValue(undefined),
        }}
        createTaskBridge={{
          openDialog,
          closeDialog,
          getSnapshot: () => null,
          isDisplayedProject: () => true,
        }}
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
    expect(openDialog).toHaveBeenCalledTimes(1);
    unmount();
    expect(closeDialog).toHaveBeenCalled();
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
        pjcode="acme"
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
        pjcode="acme"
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
            pjcode="acme"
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
          pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
        pjcode="acme"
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
          pjcode="acme"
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
          pjcode="acme"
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
            pjcode="acme"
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
            pjcode="acme"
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
          pjcode="acme"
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
            pjcode="acme"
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
            pjcode="acme"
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
            pjcode="acme"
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
          pjcode="acme"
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
          pjcode="acme"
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
            pjcode="acme"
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
            pjcode="acme"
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
            pjcode="acme"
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
            pjcode="acme"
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

describe('ConsoleItemDetailContainer copy-feedback persistence across a background-refresh-style item reference change (issue #3264)', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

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
        pjcode="acme"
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
      />,
    );

    const trigger = await findByRole(
      'button',
      { name: 'npm test' },
      { timeout: 5000 },
    );
    jest.useFakeTimers();
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(700);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    rerender(
      <ConsoleItemDetailContainer
        pjcode="acme"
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
      />,
    );
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(650);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(300);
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
        pjcode="acme"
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
      />,
    );

    const trigger = await findByRole(
      'button',
      { name: 'Copy code' },
      { timeout: 5000 },
    );
    jest.useFakeTimers();
    await act(async () => {
      fireEvent.click(trigger);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(700);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    rerender(
      <ConsoleItemDetailContainer
        pjcode="acme"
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
      />,
    );
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(650);
    });
    expect(getByText('Copied')).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(300);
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
        pjcode="acme"
        {...overrides}
      />,
    );

  const renderIssueDetailWithNetworkOperations = () => {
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

  it.each(['Comment', 'Comment & Awaiting Workspace', 'Comment & Close'])(
    'does not hand off %s while its upload is unresolved',
    async (buttonLabel) => {
      let resolveUpload!: (result: string) => void;
      const upload = new Promise<string>((resolve) => {
        resolveUpload = resolve;
      });
      const releasePendingUpload = registerPendingUploadBatch(
        issueItem.projectItemId,
        ['screenshot.png'],
        upload,
      );
      const operations = buildOperations();
      const onQueueAction = jest.fn();
      try {
        const { getByPlaceholderText, getByText } =
          renderIssueDetailForCommentDelivery({ operations, onQueueAction });
        fireEvent.change(getByPlaceholderText('Leave a comment…'), {
          target: {
            value: 'Keep this text\n\n![uploading screenshot.png]()',
          },
        });
        fireEvent.click(getByText(buttonLabel));

        await act(async () => {
          await Promise.resolve();
        });
        expect(onQueueAction).not.toHaveBeenCalled();
        expect(await readDurableSubmits()).toEqual([]);
        expect(operations.addComment).not.toHaveBeenCalled();
        expect(
          (
            document.querySelector(
              '.console-composer-input',
            ) as HTMLTextAreaElement
          ).value,
        ).toBe('');
        expect(
          unsentCommentSendStorage.recordUnsentCommentSend,
        ).toHaveBeenCalledWith(
          issueItem.projectItemId,
          'Keep this text\n\n![uploading screenshot.png]()',
        );
      } finally {
        releasePendingUpload();
        resolveUpload('![screenshot.png](https://example.com/screenshot.png)');
      }
    },
  );

  it('hands a resolved pending-upload Comment & Close to the normal queue payload', async () => {
    let resolveUpload!: (result: string) => void;
    const upload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const releasePendingUpload = registerPendingUploadBatch(
      issueItem.projectItemId,
      ['screenshot.png'],
      upload,
    );
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    try {
      const { getByPlaceholderText, getByText } =
        renderIssueDetailForCommentDelivery({ operations, onQueueAction });
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'Keep this text\n\n![uploading screenshot.png]()' },
      });
      fireEvent.click(getByText('Comment & Awaiting Workspace'));

      resolveUpload('![screenshot.png](https://example.com/screenshot.png)');
      releasePendingUpload();
      await waitFor(() => expect(onQueueAction).toHaveBeenCalledTimes(1));
      const queuedAction = onQueueAction.mock.calls[0]?.[0] as {
        offline: Array<{ requestBody: { body?: string } }>;
      };

      expect(queuedAction.offline[0]?.requestBody.body).toContain(
        '![screenshot.png](https://example.com/screenshot.png)',
      );
      expect(queuedAction.offline[0]?.requestBody.body).not.toContain(
        '![uploading screenshot.png]()',
      );
      expect(
        unsentCommentSendStorage.settleUnsentCommentSend,
      ).toHaveBeenCalled();
    } finally {
      releasePendingUpload();
    }
  });

  it('restores a pending-upload Comment when resolving the upload fails before hand-off', async () => {
    let rejectUpload!: (cause: Error) => void;
    const upload = new Promise<string>((_resolve, reject) => {
      rejectUpload = reject;
    });
    const releasePendingUpload = registerPendingUploadBatch(
      issueItem.projectItemId,
      ['screenshot.png'],
      upload,
    );
    const operations = buildOperations();
    try {
      const { getByPlaceholderText, getByText, findByRole } =
        renderIssueDetailForCommentDelivery({ operations });
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'Keep this text\n\n![uploading screenshot.png]()' },
      });
      fireEvent.click(getByText('Comment'));
      rejectUpload(new Error('upload failed'));

      const alert = await findByRole('alert');
      expect(alert.textContent).toContain('upload failed');
      expect(
        unsentCommentSendStorage.restoreUnsentCommentSend,
      ).toHaveBeenCalledWith('unsent-send-id');
      expect(operations.addComment).not.toHaveBeenCalled();
      expect(await readDurableSubmits()).toEqual([]);
    } finally {
      releasePendingUpload();
    }
  });

  it('sends a Comment whose received image placeholder is still in the body, with no failure shown', async () => {
    const upload = Promise.resolve(
      '![screenshot.png](https://example.com/screenshot.png)',
    );
    const releasePendingUpload = registerPendingUploadBatch(
      issueItem.projectItemId,
      ['screenshot.png'],
      upload,
    );
    const operations = buildOperations();
    const { getByPlaceholderText, getByText, queryByRole } =
      renderIssueDetailForCommentDelivery({ operations });

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'Keep this text\n\n![uploading screenshot.png]()' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() =>
      expect(
        unsentCommentSendStorage.settleUnsentCommentSend,
      ).toHaveBeenCalledWith('unsent-send-id'),
    );
    expect(
      unsentCommentSendStorage.updateUnsentCommentSendBody,
    ).toHaveBeenCalledWith(
      'unsent-send-id',
      expect.stringContaining(
        '![screenshot.png](https://example.com/screenshot.png)',
      ),
    );
    expect(
      unsentCommentSendStorage.updateUnsentCommentSendBody.mock.calls.map(
        (call: unknown[]) => call[1],
      ),
    ).not.toContainEqual(
      expect.stringContaining('![uploading screenshot.png]()'),
    );
    expect(queryByRole('alert')).toBeNull();
    releasePendingUpload();
  });

  it('uses a numbered display name for the second attached file with the same name', async () => {
    let resolveUpload!: (result: string) => void;
    const upload = new Promise<string>((resolve) => {
      resolveUpload = resolve;
    });
    const operations = buildOperations();
    operations.uploadAttachment = jest.fn(() => upload);
    const { getByLabelText, getByPlaceholderText } =
      renderIssueDetailForCommentDelivery({ operations });
    const firstFile = new File(['first'], 'batch-image.png', {
      type: 'image/png',
    });
    const secondFile = new File(['second'], 'batch-image.png', {
      type: 'image/png',
    });

    fireEvent.change(getByLabelText('Attach files'), {
      target: { files: [firstFile, secondFile] },
    });

    await waitFor(() => {
      expect(getByPlaceholderText('Leave a comment…')).toHaveValue(
        '\n\n\n![uploading batch-image.png]()\n![uploading batch-image.png (2)]()\n',
      );
    });

    resolveUpload(
      JSON.stringify([
        {
          status: 'uploaded',
          markdown: '![first](https://example.test/first.png)',
        },
        {
          status: 'uploaded',
          markdown: '![second](https://example.test/second.png)',
        },
      ]),
    );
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

  it('holds a plain comment behind an earlier pending submit instead of sending it first', async () => {
    const earlier: ConsoleOfflineQueuedAction = {
      id: 'earlier-submit',
      actionId: 'earlier-submit',
      message: 'Earlier submit',
      color: 'green' as const,
      enqueuedAt: 1,
      itemUrl: issueItem.url,
      projectItemId: issueItem.projectItemId,
      itemNumber: 1,
      repo: 'repo',
      nameWithOwner: 'owner/repo',
      isPr: false,
      apiPath: '/api/earlier',
      requestBody: { pjcode: 'acme' },
    };
    setPersistedConsoleActionsForStory([earlier]);
    const fetchMock = jest.fn(
      (url: string) =>
        new Promise<never>(() => {
          void url;
        }),
    );
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const { getByPlaceholderText, getByText } =
        renderIssueDetailWithNetworkOperations();
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'After the earlier submit.' },
      });
      fireEvent.click(getByText('Comment'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/comment'),
      ).toHaveLength(0);
      expect(await readDurableSubmits()).toContainEqual(
        expect.objectContaining({ id: 'earlier-submit' }),
      );
    } finally {
      global.fetch = originalFetch;
      setPersistedConsoleActionsForStory([]);
    }
  });

  it('sends a plain comment without waiting for an earlier pending submit of a different item', async () => {
    const earlier: ConsoleOfflineQueuedAction = {
      id: 'earlier-different-item-submit',
      actionId: 'earlier-different-item-submit',
      message: 'Earlier submit',
      color: 'green' as const,
      enqueuedAt: 1,
      itemUrl: 'https://github.com/owner/repo/pull/other',
      projectItemId: 'different-item',
      itemNumber: 1,
      repo: 'repo',
      nameWithOwner: 'owner/repo',
      isPr: false,
      apiPath: '/api/earlier',
      requestBody: { pjcode: 'acme' },
    };
    setPersistedConsoleActionsForStory([earlier]);
    const fetchMock = jest.fn((url: string) => {
      if (url === '/api/comment') {
        return Promise.resolve({
          ok: true,
          status: 200,
          json: async () => ({ ok: true }),
        }) as unknown as Promise<Response>;
      }
      return new Promise<never>(() => {
        void url;
      });
    });
    const originalFetch = global.fetch;
    global.fetch = fetchMock as unknown as typeof fetch;
    try {
      const { getByPlaceholderText, getByText, unmount } =
        renderIssueDetailWithNetworkOperations();
      fireEvent.change(getByPlaceholderText('Leave a comment…'), {
        target: { value: 'After a different item submit.' },
      });
      fireEvent.click(getByText('Comment'));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
      });

      expect(
        fetchMock.mock.calls.filter(([url]) => url === '/api/comment'),
      ).toHaveLength(1);
      expect(await readDurableSubmits()).toContainEqual(
        expect.objectContaining({ id: 'earlier-different-item-submit' }),
      );
      unmount();
    } finally {
      global.fetch = originalFetch;
      setPersistedConsoleActionsForStory([]);
    }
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
        storageAtFetch = JSON.stringify(await readDurableSubmits());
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
          expect(await readDurableSubmits()).toHaveLength(1);
        } else {
          await waitFor(async () => {
            expect(await readDurableSubmits()).toHaveLength(0);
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
    itemTitle: item.title,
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
      pressedAt?: string;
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

  const draftWrittenBeforeClosing = 'Handled after landing.';

  it.each([
    {
      buttonLabel: 'Confirmed & Close',
      expectedOffline: [
        commentOfflinePayloadFor(issueItem, 'confirmed', true),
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
              pressedAt: '1970-01-01T00:00:03.500Z',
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
        .mockReturnValueOnce(3500)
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
    { buttonLabel: 'Confirmed & Close', expectedCommentBody: 'confirmed' },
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

  it('settles the unsent record when a comment was posted before the status step failed', async () => {
    const partialFailure = new ConsoleActionPartiallySentError(
      1,
      new Error('status update failed'),
    );
    const operations = buildOperationsWithAtomicAwaitingWorkspace(
      jest.fn(async () => {
        throw partialFailure;
      }),
    );
    const commit = await queuedCommitFor(
      'Comment & Awaiting Workspace',
      operations,
    );

    await expect(commit()).rejects.toBe(partialFailure);

    expect(
      unsentCommentSendStorage.settleUnsentCommentSend,
    ).toHaveBeenCalledWith('unsent-send-id');
  });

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
          buttonLabel === 'Confirmed & Close'
            ? { action: 'confirmed_and_close' }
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
          buttonLabel === 'Confirmed & Close'
            ? { action: 'confirmed_and_close' }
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
          buttonLabel === 'Confirmed & Close'
            ? { action: 'confirmed_and_close' }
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
        descriptorAtFetch = JSON.stringify(await readDurableSubmits());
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
      try {
        const view = render(
          <DurableSubmitQueueHarness
            tab={tab}
            item={item}
            storyOptions={storyOptions}
            agentOptions={agentOptions}
          />,
        );
        await perform(view);
        await waitFor(async () => {
          expect(await readDurableSubmits()).not.toHaveLength(0);
        });
        await act(async () => {
          jest.advanceTimersByTime(5000);
          await Promise.resolve();
        });
        await waitFor(() => expect(fetchMock).toHaveBeenCalled());
        await waitFor(() => expect(descriptorAtFetch).not.toBeNull());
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

describe('ConsoleItemDetailContainer Reactivation Trigger modal', () => {
  const currentItem = {
    ...issueItem,
    dependedIssueUrls: ['https://github.com/owner/repo/issues/10'],
    nextActionDate: '2026-12-14T00:00:00.000Z',
    nextActionHour: 1,
  };

  const renderDetail = (
    operations = buildOperations(),
    item: ConsoleListItem = currentItem,
    onQueueAction = jest.fn(),
  ) =>
    render(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={item}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-12-10T00:00:00.000Z')}
        onQueueAction={onQueueAction}
        pjcode="acme"
      />,
    );

  const openModal = (view: ReturnType<typeof render>): HTMLElement => {
    fireEvent.click(view.getByRole('button', { name: 'Reactivation Trigger' }));
    return view.getByRole('dialog', { name: 'Reactivation Trigger' });
  };

  it('opens the titled modal with current values and disables Save until a field changes', () => {
    const view = renderDetail();
    const dialog = openModal(view);

    expect(dialog).toHaveTextContent('Reactivation Trigger');
    expect(dialog.querySelector('textarea')).toHaveValue(
      'https://github.com/owner/repo/issues/10',
    );
    expect(dialog.querySelector('input[type="date"]')).toHaveValue(
      '2026-12-14',
    );
    expect(dialog.querySelector('select')).toHaveValue('1');
    expect(
      view.getByRole('button', { name: 'Clear next action date' }),
    ).toBeInTheDocument();
    expect(
      view.getByRole('button', { name: 'Clear next action hour' }),
    ).toBeInTheDocument();
    expect(view.getByRole('button', { name: 'Save' })).toBeDisabled();

    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      {
        target: { value: '2026-12-15' },
      },
    );
    expect(view.getByRole('button', { name: 'Save' })).toBeEnabled();
  });

  it.each([
    {
      field: 'url',
      change: () => ({ value: 'https://github.com/owner/repo/issues/11' }),
      expectedApiPaths: ['/api/setdependedissueurl'],
    },
    {
      field: 'date',
      change: () => ({ value: '2026-12-15' }),
      expectedApiPaths: ['/api/triage'],
    },
    {
      field: 'hour',
      change: () => ({ value: '2' }),
      expectedApiPaths: ['/api/triage'],
    },
  ])(
    'queues only the changed $field field as a background action and never queues status, navigation, or comment actions',
    async ({ field, change, expectedApiPaths }) => {
      const operations = buildOperations();
      const onQueueAction = jest.fn();
      const view = renderDetail(operations, currentItem, onQueueAction);
      const dialog = openModal(view);
      const target =
        field === 'url'
          ? dialog.querySelector('textarea')
          : field === 'date'
            ? dialog.querySelector('input[type="date"]')
            : dialog.querySelector('select');
      fireEvent.change(target as HTMLInputElement, { target: change() });
      fireEvent.click(view.getByRole('button', { name: 'Save' }));

      await waitFor(() =>
        expect(
          view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
        ).toBeNull(),
      );
      expect(onQueueAction).toHaveBeenCalledTimes(1);
      const queued = onQueueAction.mock.calls[0]?.[0];
      expect(queued.kind).toEqual({ type: 'reactivation_trigger' });
      expect(queued.skipAdvance).toBe(true);
      expect(
        queued.offline.map((payload: { apiPath: string }) => payload.apiPath),
      ).toEqual(expectedApiPaths);
      expect(operations.replaceDependedIssueUrl).not.toHaveBeenCalled();
      expect(operations.setNextActionDateValue).not.toHaveBeenCalled();
      expect(operations.setNextActionHourValue).not.toHaveBeenCalled();

      await queued.commit(0);

      expect(operations.setStatus).not.toHaveBeenCalled();
      expect(operations.addComment).not.toHaveBeenCalled();
      expect(operations.replaceDependedIssueUrl).toHaveBeenCalledTimes(
        field === 'url' ? 1 : 0,
      );
      expect(operations.setNextActionDateValue).toHaveBeenCalledTimes(
        field === 'date' ? 1 : 0,
      );
      expect(operations.setNextActionHourValue).toHaveBeenCalledTimes(
        field === 'hour' ? 1 : 0,
      );
    },
  );

  it('drops the saved Reactivation Trigger value when the queued commit is rejected by GitHub', async () => {
    const operations = buildOperations();
    operations.setNextActionDateValue = jest.fn(() =>
      Promise.reject(new Error('GitHub rejected the write')),
    );
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, currentItem, onQueueAction);
    const dialog = openModal(view);
    const dateInput = dialog.querySelector(
      'input[type="date"]',
    ) as HTMLInputElement;
    const initialDate = dateInput.value;
    fireEvent.change(dateInput, { target: { value: '2026-12-15' } });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    const queued = onQueueAction.mock.calls[0]?.[0];
    await expect(queued.commit(0)).rejects.toThrow('GitHub rejected the write');

    const reopened = openModal(view);
    await waitFor(() =>
      expect(
        (reopened.querySelector('input[type="date"]') as HTMLInputElement)
          .value,
      ).toBe(initialDate),
    );
  });

  it('keeps the saved Reactivation Trigger value when the queued commit is held offline', async () => {
    const operations = buildOperations();
    operations.setNextActionDateValue = jest.fn(() =>
      Promise.reject(new ConsoleNetworkError('Network unavailable')),
    );
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, currentItem, onQueueAction);
    const dialog = openModal(view);
    const dateInput = dialog.querySelector(
      'input[type="date"]',
    ) as HTMLInputElement;
    fireEvent.change(dateInput, { target: { value: '2026-12-15' } });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    const queued = onQueueAction.mock.calls[0]?.[0];
    await expect(queued.commit(0)).rejects.toThrow('Network unavailable');

    const reopened = openModal(view);
    await waitFor(() =>
      expect(
        (reopened.querySelector('input[type="date"]') as HTMLInputElement)
          .value,
      ).toBe('2026-12-15'),
    );
  });

  it('reverts a Reactivation Trigger value when its persisted replay is rejected by GitHub', async () => {
    localStorage.clear();
    jest.useFakeTimers();
    const originalFetch = global.fetch;
    let view: ReturnType<typeof render> | undefined;
    try {
      global.fetch = jest.fn(async () => {
        throw new TypeError('offline');
      }) as unknown as typeof fetch;
      view = render(
        <DurableSubmitQueueHarness
          tab="todo-by-human"
          item={currentItem}
          storyOptions={[]}
          agentOptions={[]}
        />,
      );
      const dialog = openModal(view);
      fireEvent.change(
        dialog.querySelector('input[type="date"]') as HTMLInputElement,
        { target: { value: '2026-12-15' } },
      );
      fireEvent.click(view.getByRole('button', { name: 'Save' }));

      await act(async () => {
        await whenPersistedWritesSettled();
        jest.advanceTimersByTime(ACTION_TOAST_DELAY_MS + 100);
        await Promise.resolve();
        await Promise.resolve();
      });
      await waitFor(() =>
        expect(readDurableSubmits()).resolves.toHaveLength(1),
      );

      global.fetch = jest.fn(
        async () =>
          ({
            ok: false,
            status: 422,
            json: async () => ({ error: 'GitHub rejected the write' }),
          }) as Response,
      ) as unknown as typeof fetch;
      fireEvent(window, new Event('online'));

      await waitFor(async () => {
        const persisted = await readDurableSubmits();
        expect(persisted[0]?.failedReason).toEqual(
          expect.stringContaining('GitHub rejected the write'),
        );
      });

      const reopened = openModal(view);
      expect(reopened.querySelector('input[type="date"]')).toHaveValue(
        '2026-12-14',
      );
    } finally {
      global.fetch = originalFetch;
      view?.unmount();
      await replacePersistedConsoleActionsForStory([]);
      localStorage.clear();
      jest.useRealTimers();
    }
  });

  it('closes the dialog and leaves the screen usable while the GitHub writes have not returned', async () => {
    const operations = buildOperations();
    operations.setNextActionDateValue = jest.fn(
      () => new Promise<void>(() => {}),
    );
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, currentItem, onQueueAction);
    const dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      { target: { value: '2026-12-15' } },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    expect(
      view.getByRole('button', { name: 'Reactivation Trigger' }),
    ).toBeEnabled();
  });

  it('clears all three fields as one queued action with null-safe offline payloads', async () => {
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, currentItem, onQueueAction);
    const dialog = openModal(view);
    fireEvent.click(
      view.getByRole('button', { name: 'Clear next action date' }),
    );
    fireEvent.click(
      view.getByRole('button', { name: 'Clear next action hour' }),
    );
    fireEvent.change(dialog.querySelector('textarea') as HTMLTextAreaElement, {
      target: { value: '' },
    });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    expect(onQueueAction).toHaveBeenCalledTimes(1);
    const queued = onQueueAction.mock.calls[0]?.[0];
    expect(queued.offline).toHaveLength(3);
    expect(queued.offline[1].requestBody).toEqual(
      expect.objectContaining({
        action: 'set_next_action_date',
        nextActionDate: '',
      }),
    );
    expect(queued.offline[2].requestBody).toEqual(
      expect.objectContaining({
        action: 'set_next_action_hour',
        nextActionHour: null,
      }),
    );
    expect(queued.offline[0].requestBody).toEqual(
      expect.objectContaining({ dependedIssueUrl: '' }),
    );
    const persistedActionId = String(queued.offline[0]?.requestBody.actionId);
    await queued.commit(0, persistedActionId);
    expect(operations.replaceDependedIssueUrl).toHaveBeenCalledWith(
      currentItem,
      '',
      undefined,
      undefined,
      persistedActionId,
    );
    expect(operations.setNextActionDateValue).toHaveBeenCalledWith(
      currentItem,
      '',
      expect.any(String),
    );
    expect(operations.setNextActionHourValue).toHaveBeenCalledWith(
      currentItem,
      null,
      expect.any(String),
    );
  });

  it('reverts the saved value shown on reopen when the queued save is uncommitted', async () => {
    const onQueueAction = jest.fn();
    const view = renderDetail(buildOperations(), currentItem, onQueueAction);
    const dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      { target: { value: '2026-12-15' } },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));
    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    const queued = onQueueAction.mock.calls[0]?.[0];
    await act(async () => {
      queued.onUncommitted({ status: 'failed', cause: new Error('boom') });
    });
    fireEvent.click(view.getByRole('button', { name: 'Reactivation Trigger' }));
    expect(
      view
        .getByRole('dialog', { name: 'Reactivation Trigger' })
        .querySelector('input[type="date"]'),
    ).toHaveValue('2026-12-14');
  });

  it('shows the saved toast, stays on the same task, and dismisses it after five seconds', async () => {
    jest.useFakeTimers();
    try {
      const view = renderDetail();
      const dialog = openModal(view);
      fireEvent.change(
        dialog.querySelector('input[type="date"]') as HTMLInputElement,
        {
          target: { value: '2026-12-15' },
        },
      );
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(
          view.getByText(
            'Reactivation Trigger saved: depended issue https://github.com/owner/repo/issues/10, 2026-12-15 01:00 UTC',
          ),
        ).toBeInTheDocument(),
      );
      expect(
        view.container.querySelector('.console-detail-number'),
      ).toHaveTextContent(`#${currentItem.number}`);
      await act(async () => {
        jest.advanceTimersByTime(5000);
      });
      expect(view.queryByText(/Reactivation Trigger saved:/)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('reopened dialog shows the saved values even while the item snapshot is still the old one', async () => {
    const view = renderDetail();
    const dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      { target: { value: '2026-12-15' } },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    openModal(view);

    expect(
      view
        .getByRole('dialog', { name: 'Reactivation Trigger' })
        .querySelector('input[type="date"]'),
    ).toHaveValue('2026-12-15');
    expect(view.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('clearing a date saved earlier writes the clear to the server', async () => {
    const item = {
      ...currentItem,
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
    };
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, item, onQueueAction);
    let dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      { target: { value: '2026-12-15' } },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    dialog = openModal(view);
    fireEvent.click(
      view.getByRole('button', { name: 'Clear next action date' }),
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    expect(onQueueAction).toHaveBeenCalledTimes(2);
    await onQueueAction.mock.calls[1]?.[0].commit(0);
    expect(operations.setNextActionDateValue).toHaveBeenCalledWith(
      item,
      '',
      expect.any(String),
    );
  });

  it('detail view shows the saved depended issue URL before the list refreshes', async () => {
    const item = {
      ...currentItem,
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
    };
    const operations = buildOperations();
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, item, onQueueAction);
    const dialog = openModal(view);
    const dependedIssueUrl = 'https://github.com/owner/repo/issues/7';
    fireEvent.change(dialog.querySelector('textarea') as HTMLTextAreaElement, {
      target: { value: dependedIssueUrl },
    });
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    const queued = onQueueAction.mock.calls[0]?.[0];
    const persistedActionId = String(queued?.offline[0]?.requestBody.actionId);
    await queued?.commit(0, persistedActionId);
    expect(operations.replaceDependedIssueUrl).toHaveBeenCalledWith(
      item,
      dependedIssueUrl,
      undefined,
      undefined,
      persistedActionId,
    );
    expect(openModal(view).querySelector('textarea')).toHaveValue(
      dependedIssueUrl,
    );
  });

  it('saved overlay is dropped once the list item refreshes', async () => {
    const operations = buildOperations();
    const view = renderDetail(operations);
    const dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      { target: { value: '2026-12-15' } },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    const refreshedItem = {
      ...currentItem,
      nextActionDate: '2026-12-20T00:00:00.000Z',
    };
    view.rerender(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={refreshedItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-12-10T00:00:00.000Z')}
        onQueueAction={jest.fn()}
        pjcode="acme"
      />,
    );
    openModal(view);
    expect(
      view
        .getByRole('dialog', { name: 'Reactivation Trigger' })
        .querySelector('input[type="date"]'),
    ).toHaveValue('2026-12-20');
  });

  it('a saved value does not revive after the list shows a newer value and then returns to the base value', async () => {
    const operations = buildOperations();
    const baseItem = {
      ...currentItem,
      dependedIssueUrls: [],
      nextActionDate: null,
      nextActionHour: null,
    };
    const view = renderDetail(operations, baseItem);
    const dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      { target: { value: '2026-12-15' } },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    const newerItem = {
      ...baseItem,
      nextActionDate: '2026-12-16T00:00:00.000Z',
    };
    view.rerender(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={newerItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-12-10T00:00:00.000Z')}
        onQueueAction={jest.fn()}
        pjcode="acme"
      />,
    );
    const revertedItem = {
      ...baseItem,
    };
    view.rerender(
      <ConsoleItemDetailContainer
        tab="todo-by-human"
        item={revertedItem}
        caches={buildCaches()}
        operations={operations}
        statusOptions={consoleStatusOptionsFixture}
        storyOptions={[]}
        agentOptions={[]}
        storyColors={consoleStoryColorsFixture}
        storyName="TDPM Console port"
        overlayStatus={null}
        now={Date.parse('2026-12-10T00:00:00.000Z')}
        onQueueAction={jest.fn()}
        pjcode="acme"
      />,
    );

    const reopenedDialog = openModal(view);
    expect(reopenedDialog.querySelector('input[type="date"]')).toHaveValue('');
    expect(view.getByRole('button', { name: 'Save' })).toBeDisabled();
  });

  it('a second save restarts the five second toast', async () => {
    jest.useFakeTimers();
    try {
      const view = renderDetail();
      let dialog = openModal(view);
      fireEvent.change(
        dialog.querySelector('input[type="date"]') as HTMLInputElement,
        { target: { value: '2026-12-15' } },
      );
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(
          view.getByText(/Reactivation Trigger saved:.*2026-12-15 01:00 UTC/),
        ).toBeInTheDocument(),
      );
      expect(view.getByRole('status')).toHaveTextContent(
        '2026-12-15 01:00 UTC',
      );

      await act(async () => {
        jest.advanceTimersByTime(4000);
      });
      dialog = openModal(view);
      fireEvent.change(
        dialog.querySelector('input[type="date"]') as HTMLInputElement,
        { target: { value: '2026-12-16' } },
      );
      fireEvent.click(view.getByRole('button', { name: 'Save' }));
      await waitFor(() =>
        expect(
          view.getByText(/Reactivation Trigger saved:.*2026-12-16 01:00 UTC/),
        ).toBeInTheDocument(),
      );
      expect(view.getByRole('status')).toHaveTextContent(
        '2026-12-16 01:00 UTC',
      );

      await act(async () => {
        jest.advanceTimersByTime(4999);
      });
      expect(view.getByRole('status')).toHaveTextContent(
        '2026-12-16 01:00 UTC',
      );
      await act(async () => {
        jest.advanceTimersByTime(1);
      });
      expect(view.queryByRole('status')).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it('passes a failed write to the action queue instead of holding the dialog open', async () => {
    const operations = buildOperations();
    operations.setNextActionDateValue = jest.fn(async () => {
      throw new Error('date write failed');
    });
    const onQueueAction = jest.fn();
    const view = renderDetail(operations, currentItem, onQueueAction);
    const dialog = openModal(view);
    fireEvent.change(
      dialog.querySelector('input[type="date"]') as HTMLInputElement,
      {
        target: { value: '2026-12-15' },
      },
    );
    fireEvent.click(view.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(
        view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
      ).toBeNull(),
    );
    await expect(onQueueAction.mock.calls[0]?.[0].commit(0)).rejects.toThrow(
      'date write failed',
    );
  });

  it('cancels without writing and does not close when the overlay is clicked', () => {
    const operations = buildOperations();
    const view = renderDetail(operations);
    const dialog = openModal(view);
    fireEvent.change(dialog.querySelector('textarea') as HTMLTextAreaElement, {
      target: { value: 'https://github.com/owner/repo/issues/11' },
    });
    fireEvent.click(view.getByTestId('reactivation-trigger-overlay'));
    expect(
      view.getByRole('dialog', { name: 'Reactivation Trigger' }),
    ).toBeInTheDocument();
    fireEvent.click(view.getByRole('button', { name: 'Cancel' }));
    expect(
      view.queryByRole('dialog', { name: 'Reactivation Trigger' }),
    ).toBeNull();
    expect(operations.replaceDependedIssueUrl).not.toHaveBeenCalled();
    expect(operations.setNextActionDateValue).not.toHaveBeenCalled();
    expect(operations.setNextActionHourValue).not.toHaveBeenCalled();
  });
});

describe('console comment held offline diagnostics', () => {
  it('holds a comment whose submit fails with a network error and reports the persist and the held submit', async () => {
    const operations = buildOperations();
    operations.addComment = jest.fn(async () => {
      throw new ConsoleNetworkError('Console server unavailable');
    });
    const { getByPlaceholderText, getByText } = render(
      <ConsoleItemDetailContainer
        pjcode="acme"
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
      />,
    );

    fireEvent.change(getByPlaceholderText('Leave a comment…'), {
      target: { value: 'held comment body' },
    });
    fireEvent.click(getByText('Comment'));

    await waitFor(() => {
      const raw = storedClientDiagnosticsRaw();
      const events: Array<{ type?: string; source?: string }> =
        raw === null ? [] : JSON.parse(raw);
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            type: 'submit_persisted',
            source: 'direct_comment',
          }),
          expect.objectContaining({ type: 'submit_held_offline' }),
        ]),
      );
    });
  });
});
