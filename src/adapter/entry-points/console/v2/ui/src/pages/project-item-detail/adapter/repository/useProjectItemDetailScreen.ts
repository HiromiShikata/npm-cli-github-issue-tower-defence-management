import { useEffect, useRef, useState } from 'react';
import { browserScreenUrl } from '../../../../adapter/repository/browserScreenUrl';
import { dexieOpenLocalStore } from '../../../../adapter/repository/dexieLocalStore';
import { createHttpServerGateway } from '../../../../adapter/repository/httpServerGateway';
import { createHttpServerProjectItemDetailGateway } from '../../../../adapter/repository/httpServerProjectItemDetailGateway';
import { screenSnapshotSaveSubscribe } from '../../../../adapter/repository/screenSnapshotSaveEvents';
import type { ProjectItem } from '../../../../domain/ProjectItem';
import type { ProjectItemAction } from '../../../../domain/ProjectItemAction';
import { buildProjectItemActionChanges } from '../../../../domain/ProjectItemAction';
import {
  type PendingReviewComment,
  pendingReviewCommentsForProjectItem,
} from '../../../../domain/ReviewCommentOverlay';
import type { LocalStoreRepositories } from '../../../../usecase/adapter-interface/localStoreRepositories';
import {
  type PendingOperationDraft,
  pendingOperationCreate,
} from '../../../../usecase/pendingOperationCreate';
import {
  type PendingOperationSendQueueResult,
  pendingOperationSendQueue,
} from '../../../../usecase/pendingOperationSendQueue';
import { projectItemDetailSync } from '../../../../usecase/projectItemDetailSync';
import type { ScreenData } from '../../../../usecase/screenData';
import { screenSnapshotReload } from '../../../../usecase/screenSnapshotReload';
import type { ProjectItemDetailAction } from '../../domain/projectItemDetailActionView';
import type { ProjectItemDetailSubmitAction } from '../../domain/projectItemDetailSubmitNotice';

const TOKEN_KEY = 'tdpm-console-v2-token';
const readToken = () => {
  const token = new URLSearchParams(window.location.search).get('k');
  if (token !== null) window.localStorage.setItem(TOKEN_KEY, token);
  return token ?? window.localStorage.getItem(TOKEN_KEY) ?? '';
};
const buildDraft = (
  change: ReturnType<typeof buildProjectItemActionChanges>[number],
  operationId: string,
  projectItemId: string,
): PendingOperationDraft => {
  if (!('value' in change)) {
    throw new Error('Unsupported operation change');
  }
  switch (change.kind) {
    case 'Status':
      return {
        operationId,
        projectItemId,
        kind: 'Status',
        value: change.value,
      };
    case 'Story':
      return { operationId, projectItemId, kind: 'Story', value: change.value };
    case 'InTmuxByHuman':
      return {
        operationId,
        projectItemId,
        kind: 'InTmuxByHuman',
        value: change.value,
      };
    case 'Close':
      return { operationId, projectItemId, kind: 'Close', value: change.value };
    case 'NextActionDate':
      return {
        operationId,
        projectItemId,
        kind: 'NextActionDate',
        value: change.value,
      };
    case 'NextActionHour':
      return {
        operationId,
        projectItemId,
        kind: 'NextActionHour',
        value: change.value,
      };
    case 'DependedIssue':
      return {
        operationId,
        projectItemId,
        kind: 'DependedIssue',
        value: change.value,
      };
    case 'Comment':
      return {
        operationId,
        projectItemId,
        kind: 'Comment',
        value: change.value,
      };
    case 'DeleteAllComments':
      return {
        operationId,
        projectItemId,
        kind: 'DeleteAllComments',
        value: change.value,
      };
    default:
      throw new Error(`Unsupported operation change: ${change.kind}`);
  }
};

const takeCreatedTaskUrls = async (
  repositories: LocalStoreRepositories,
  pjcode: string,
  projectItemId: string,
): Promise<string[]> => {
  const notices =
    await repositories.createdTaskNoticeRepository.listByProjectItem(
      pjcode,
      projectItemId,
    );
  await repositories.createdTaskNoticeRepository.deleteByProjectItem(
    pjcode,
    projectItemId,
  );
  return notices.map((notice) => notice.createdIssueUrl);
};

const sendCreatedTasks = async (
  repositories: LocalStoreRepositories,
  sendQueue: (
    repositories: LocalStoreRepositories,
  ) => Promise<PendingOperationSendQueueResult>,
): Promise<void> => {
  try {
    await sendQueue(repositories);
  } catch (caught) {
    console.error(caught);
  }
};

export const createActionDraft = (
  action: ProjectItemAction,
  item: ProjectItem,
  projectItemId: string,
  operationId: string,
): PendingOperationDraft => {
  if (action.type === 'CreateTaskStatus')
    return {
      operationId,
      projectItemId,
      kind: 'CreateTaskStatus',
      value: {
        nameWithOwner: action.nameWithOwner,
        title: action.title,
        ...(action.commentBody === undefined
          ? {}
          : { commentBody: action.commentBody }),
        ...(action.itemUrl === undefined ? {} : { itemUrl: action.itemUrl }),
        ...(action.itemTitle === undefined
          ? {}
          : { itemTitle: action.itemTitle }),
      },
    };
  if (action.type === 'Comment')
    return {
      operationId,
      projectItemId,
      kind: 'Comment',
      value: { commentBody: action.body },
    };
  if (action.type === 'CommentAndAwaitingWorkspace')
    return {
      operationId,
      projectItemId,
      kind: 'Status',
      value: { statusName: 'Awaiting Workspace', commentBody: action.body },
    };
  if (action.type === 'CommentAndClose')
    throw new Error('CommentAndClose is a multi-operation action');
  if (action.type === 'ConfirmedAndClose')
    throw new Error('ConfirmedAndClose is a multi-operation action');
  return buildDraft(
    buildProjectItemActionChanges(action, item, new Date())[0],
    operationId,
    projectItemId,
  );
};

const createReviewCommentDraft = (
  action: Extract<ProjectItemDetailSubmitAction, { type: 'AddReviewComment' }>,
  operationId: string,
  projectItemId: string,
): PendingOperationDraft => ({
  operationId,
  projectItemId,
  kind: 'ReviewComment',
  value: {
    path: action.path,
    line: action.line,
    side: action.side,
    body: action.body,
  },
});

const createNextActionHourDraft = (
  projectItemId: string,
  nextActionHour: number,
): PendingOperationDraft => ({
  operationId: crypto.randomUUID(),
  projectItemId,
  kind: 'NextActionHour',
  value: { nextActionHour },
});

export const createReviewDraft = (
  action: Extract<ProjectItemDetailAction, { type: 'SubmitPullRequestReview' }>,
  projectItemId: string,
  displayedHeadSha: string | undefined,
): PendingOperationDraft => {
  const approveAndMerge = action.action === 'approved & merged';
  return {
    operationId: crypto.randomUUID(),
    projectItemId,
    kind: 'Review',
    value: {
      reviewAction: approveAndMerge ? 'approveAndMerge' : 'requestChanges',
      commentBody: action.action,
      ...(approveAndMerge && displayedHeadSha !== undefined
        ? { displayedHeadSha }
        : {}),
    },
  };
};

export type ProjectItemDetailScreenState = {
  screen: ScreenData | null;
  pendingReviewComments: PendingReviewComment[];
  error: string | null;
  notFound: boolean;
  notReached: boolean;
  createdTaskUrls: string[];
  submit: (action: ProjectItemDetailSubmitAction) => Promise<boolean>;
};

export const useProjectItemDetailScreen = (
  pjcode: string,
  projectItemId: string,
  dependencies: {
    sendQueue?: (
      repositories: LocalStoreRepositories,
    ) => Promise<PendingOperationSendQueueResult>;
  } = {},
): ProjectItemDetailScreenState => {
  const [screen, setScreen] = useState<ScreenData | null>(null);
  const [pendingReviewComments, setPendingReviewComments] = useState<
    PendingReviewComment[]
  >([]);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [notReached, setNotReached] = useState(false);
  const [createdTaskUrls, setCreatedTaskUrls] = useState<string[]>([]);
  const [repositories, setRepositories] =
    useState<LocalStoreRepositories | null>(null);
  const mountedRef = useRef(true);

  useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );

  useEffect(
    () =>
      screenSnapshotSaveSubscribe((saved) => {
        if (
          mountedRef.current &&
          saved.snapshot.screenUrl === browserScreenUrl() &&
          saved.itemDetail?.projectItemId === projectItemId
        )
          setScreen(saved);
      }),
    [projectItemId],
  );

  useEffect(() => {
    let active = true;
    let close: (() => void) | null = null;
    const load = async () => {
      try {
        const store = await dexieOpenLocalStore();
        close = store.close;
        if (!active) {
          store.close();
          return;
        }
        setRepositories(store.repositories);
        const reloaded = await screenSnapshotReload({
          localStore: store.repositories,
          clock: { now: () => new Date() },
        })({
          pjcode,
          screenUrl: browserScreenUrl(),
          itemDetailProjectItemId: projectItemId,
        });
        if (reloaded.kind === 'projectNotCached')
          throw new Error(`Project ${pjcode} is not cached`);
        if (!active) return;
        setScreen(reloaded.screen);
        if (reloaded.screen.issueOperationsEnabled === true)
          setCreatedTaskUrls(
            await takeCreatedTaskUrls(
              store.repositories,
              pjcode,
              projectItemId,
            ),
          );
        const result = await projectItemDetailSync(
          createHttpServerProjectItemDetailGateway(fetch, readToken()),
          store.repositories,
          (detail) =>
            setScreen((current) =>
              current === null
                ? current
                : {
                    ...current,
                    issueOperationsEnabled:
                      detail.issueOperationsEnabled ?? false,
                  },
            ),
        )(pjcode, projectItemId);
        if (!active) return;
        if (result === 'found' && store.repositories.pendingOperationRepository)
          setPendingReviewComments(
            pendingReviewCommentsForProjectItem(
              await store.repositories.pendingOperationRepository.listByProject(
                pjcode,
              ),
              projectItemId,
            ),
          );
        if (
          result === 'notFound' &&
          reloaded.screen.itemDetail?.detail === null
        )
          setNotFound(true);
        if (result === 'notReached') setNotReached(true);
      } catch (caught) {
        const message =
          caught instanceof Error
            ? caught.message
            : 'Unable to load item detail';
        if (active) {
          setError(message);
          console.error(caught);
        }
      }
    };
    void load();
    return () => {
      active = false;
      close?.();
    };
  }, [pjcode, projectItemId]);

  const submit = async (action: ProjectItemDetailSubmitAction) => {
    if (!repositories || !screen) return false;
    try {
      const item = screen.items.find(
        (candidate) => candidate.projectItemId === projectItemId,
      );
      if (!item) return false;
      const drafts: PendingOperationDraft[] =
        action.type === 'SaveReactivationTrigger'
          ? [
              {
                operationId: crypto.randomUUID(),
                projectItemId,
                kind: 'DependedIssue',
                value: {
                  dependedIssueUrls: action.dependedIssueUrls,
                  replaceExisting: true,
                },
              },
              {
                operationId: crypto.randomUUID(),
                projectItemId,
                kind: 'NextActionDate',
                value: {
                  nextActionDate:
                    action.nextActionDate?.toISOString().slice(0, 10) ?? null,
                },
              },
              ...(action.nextActionHour === null
                ? []
                : [
                    createNextActionHourDraft(
                      projectItemId,
                      action.nextActionHour,
                    ),
                  ]),
            ]
          : action.type === 'SubmitPullRequestReview'
            ? [
                createReviewDraft(
                  action,
                  projectItemId,
                  screen.itemDetail?.detail?.pullRequest?.commits.at(-1)?.sha,
                ),
              ]
            : action.type === 'AddReviewComment'
              ? [
                  createReviewCommentDraft(
                    action,
                    crypto.randomUUID(),
                    projectItemId,
                  ),
                ]
              : action.type === 'CommentAndClose'
                ? [
                    {
                      operationId: crypto.randomUUID(),
                      projectItemId,
                      kind: 'Comment',
                      value: { commentBody: action.body },
                    },
                    {
                      operationId: crypto.randomUUID(),
                      projectItemId,
                      kind: 'Close',
                      value: { isClosed: true },
                    },
                  ]
                : action.type === 'ConfirmedAndClose'
                  ? [
                      {
                        operationId: crypto.randomUUID(),
                        projectItemId,
                        kind: 'Comment',
                        value: { commentBody: 'confirmed' },
                      },
                      {
                        operationId: crypto.randomUUID(),
                        projectItemId,
                        kind: 'Close',
                        value: { isClosed: true },
                      },
                    ]
                  : [
                      action.type === 'SetAgent'
                        ? {
                            operationId: crypto.randomUUID(),
                            projectItemId,
                            kind: 'Agent',
                            value: { agentOptionId: action.agentOptionId },
                          }
                        : createActionDraft(
                            action,
                            item,
                            projectItemId,
                            crypto.randomUUID(),
                          ),
                    ];
      let latest = screen;
      for (const draft of drafts) {
        const result = await pendingOperationCreate({
          localStore: repositories,
          clock: { now: () => new Date() },
        })({
          pjcode,
          screenUrl: browserScreenUrl(),
          itemDetailProjectItemId: projectItemId,
          draft,
        });
        if (result.kind === 'created') latest = result.screen;
      }
      setPendingReviewComments(
        pendingReviewCommentsForProjectItem(
          await repositories.pendingOperationRepository.listByProject(pjcode),
          projectItemId,
        ),
      );
      const commentOperationIds = new Set(
        drafts
          .filter((draft) => draft.kind === 'Comment')
          .map((draft) => draft.operationId),
      );
      if (!mountedRef.current) return true;
      setScreen(
        commentOperationIds.size === 0 || latest.itemDetail === undefined
          ? latest
          : {
              ...latest,
              itemDetail: {
                ...latest.itemDetail,
                comments: latest.itemDetail.comments.filter(
                  (comment) => !commentOperationIds.has(comment.commentId),
                ),
              },
            },
      );
      if (action.type === 'CreateTaskStatus') {
        const sendQueue =
          dependencies.sendQueue ??
          ((localStore: LocalStoreRepositories) =>
            pendingOperationSendQueue({
              localStore,
              serverGateway: createHttpServerGateway({
                baseUrl: window.location.origin,
                fetch,
              }),
              clock: { now: () => new Date() },
            })(pjcode));
        void sendCreatedTasks(repositories, sendQueue);
        if (screen.issueOperationsEnabled === true) {
          const createdUrls = await takeCreatedTaskUrls(
            repositories,
            pjcode,
            projectItemId,
          );
          if (mountedRef.current && createdUrls.length > 0)
            setCreatedTaskUrls(createdUrls);
        }
      }
      return true;
    } catch (caught) {
      const message =
        caught instanceof Error ? caught.message : 'Unable to submit operation';
      if (mountedRef.current) setError(message);
      console.error(caught);
      return false;
    }
  };
  return {
    screen,
    pendingReviewComments,
    error,
    notFound,
    notReached,
    createdTaskUrls,
    submit,
  };
};
