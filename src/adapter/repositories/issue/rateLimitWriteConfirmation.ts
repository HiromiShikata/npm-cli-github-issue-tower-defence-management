import type { Project } from '../../../domain/entities/Project';
import type { IssueRepository } from '../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { RateLimitQueuedWrite } from './rateLimitWriteQueue';

export type ConsoleCreateConfirmationRepository = Partial<
  Pick<
    IssueRepository,
    | 'searchIssue'
    | 'getIssueByUrl'
    | 'getIssueOrPullRequestComments'
    | 'listPullRequestReviewComments'
  >
>;

export type ConfirmedConsoleCreate = {
  accepted: true;
  result: unknown;
};

export const isCreatedAtOrAfterAttempt = (
  createdAt: string,
  attemptedAt: string,
): boolean => {
  const createdAtMs = Date.parse(createdAt);
  const attemptedAtMs = Date.parse(attemptedAt);
  if (!Number.isFinite(createdAtMs) || !Number.isFinite(attemptedAtMs)) {
    return false;
  }
  return Math.floor(attemptedAtMs / 1000) * 1000 <= createdAtMs;
};

const isQueuedWriteRecord = (
  value: unknown,
): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

export const findAcceptedConsoleCreate = async (
  item: RateLimitQueuedWrite,
  resolveIssueRepository: (
    tokenKey: string,
  ) => ConsoleCreateConfirmationRepository,
): Promise<ConfirmedConsoleCreate | null> => {
  if (item.attemptedAt === undefined) return null;
  const attemptedAt = item.attemptedAt;
  const attemptedAtMs = Date.parse(attemptedAt);
  if (!Number.isFinite(attemptedAtMs)) {
    throw new Error(`invalid attemptedAt for queued ${item.method}`);
  }
  const repository = resolveIssueRepository(item.tokenKey);
  if (item.method === 'createNewIssue') {
    if (
      repository.searchIssue === undefined ||
      repository.getIssueByUrl === undefined
    ) {
      throw new Error('createNewIssue confirmation reads are unavailable');
    }
    const owner = item.args[0];
    const repo = item.args[1];
    const title = item.args[2];
    if (
      typeof owner !== 'string' ||
      typeof repo !== 'string' ||
      typeof title !== 'string'
    ) {
      throw new Error('queued createNewIssue has invalid arguments');
    }
    const matches = await repository.searchIssue({
      owner,
      repositoryName: repo,
      type: 'issue',
      state: 'all',
      title,
      createdFrom: new Date(attemptedAtMs).toISOString(),
    });
    for (const match of matches) {
      if (match.title !== title) continue;
      const issue = await repository.getIssueByUrl(match.url, {
        bypassCache: true,
      });
      if (
        issue !== null &&
        issue.title === title &&
        isCreatedAtOrAfterAttempt(issue.createdAt.toISOString(), attemptedAt)
      ) {
        return { accepted: true, result: issue.number };
      }
    }
    return null;
  }
  const issueUrl =
    item.method === 'createComment' && isQueuedWriteRecord(item.args[0])
      ? typeof item.args[0].url === 'string'
        ? item.args[0].url
        : null
      : typeof item.args[0] === 'string'
        ? item.args[0]
        : null;
  if (item.method === 'createPullRequestReviewComment') {
    if (repository.listPullRequestReviewComments === undefined) {
      throw new Error(
        'createPullRequestReviewComment confirmation reads are unavailable',
      );
    }
    const [pullRequestUrl, path, line, side, commentBody] = item.args;
    if (
      typeof pullRequestUrl !== 'string' ||
      typeof path !== 'string' ||
      typeof line !== 'number' ||
      typeof side !== 'string' ||
      typeof commentBody !== 'string'
    ) {
      throw new Error(`queued ${item.method} has invalid arguments`);
    }
    const comments =
      await repository.listPullRequestReviewComments(pullRequestUrl);
    const comment = comments.find(
      (candidate) =>
        candidate.path === path &&
        candidate.line === line &&
        candidate.side === side &&
        candidate.body === commentBody &&
        isCreatedAtOrAfterAttempt(
          candidate.createdAt.toISOString(),
          attemptedAt,
        ),
    );
    return comment === undefined ? null : { accepted: true, result: undefined };
  }
  if (repository.getIssueOrPullRequestComments === undefined) {
    throw new Error(`${item.method} confirmation reads are unavailable`);
  }
  const commentBody = item.args[1];
  if (issueUrl === null || typeof commentBody !== 'string') {
    throw new Error(`queued ${item.method} has invalid arguments`);
  }
  const comments = await repository.getIssueOrPullRequestComments(issueUrl);
  const comment = comments.find(
    (candidate) =>
      candidate.body === commentBody &&
      isCreatedAtOrAfterAttempt(candidate.createdAt.toISOString(), attemptedAt),
  );
  if (comment === undefined) return null;
  return {
    accepted: true,
    result: item.method === 'createCommentByUrl' ? comment : undefined,
  };
};

export const confirmAcceptedConsoleCreate = async (
  item: RateLimitQueuedWrite,
  resolveIssueRepository: (
    tokenKey: string,
  ) => ConsoleCreateConfirmationRepository,
): Promise<boolean> =>
  (await findAcceptedConsoleCreate(item, resolveIssueRepository)) !== null;

const sameStrings = (left: string[], right: string[]): boolean =>
  left.length === right.length && left.every((value) => right.includes(value));

const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) &&
  value.every((entry: unknown) => typeof entry === 'string');

const issueUrlOf = (value: unknown): string => {
  if (!isQueuedWriteRecord(value)) throw new Error('Issue read unavailable');
  if (typeof value.url === 'string') return value.url;
  if (
    typeof value.org !== 'string' ||
    typeof value.repo !== 'string' ||
    typeof value.number !== 'number'
  )
    throw new Error('Issue read unavailable');
  return `https://github.com/${value.org}/${value.repo}/issues/${value.number}`;
};

const isProject = (value: unknown): value is Project =>
  isQueuedWriteRecord(value) && typeof value.id === 'string';

const stringArgument = (value: unknown): string => {
  if (typeof value !== 'string') throw new Error('Read unavailable');
  return value;
};

const stringArrayArgument = (value: unknown): string[] => {
  if (!isStringArray(value)) throw new Error('Read unavailable');
  return value;
};

export const findAcceptedConsoleUpdate = async (
  method: string,
  args: unknown[],
  repository: Partial<IssueRepository>,
): Promise<ConfirmedConsoleCreate | null> => {
  const confirmed = (
    applied: boolean,
    result?: unknown,
  ): ConfirmedConsoleCreate | null =>
    applied ? { accepted: true, result } : null;
  if (
    [
      'closeIssueByUrl',
      'reopenIssueByUrl',
      'closePullRequest',
      'mergePullRequest',
    ].includes(method)
  ) {
    if (!repository.getIssueOrPullRequestState)
      throw new Error('State read unavailable');
    const state = await repository.getIssueOrPullRequestState(
      stringArgument(args[0]),
    );
    if (method === 'mergePullRequest') return confirmed(state.merged);
    return confirmed(
      state.state.toLowerCase() ===
        (method === 'reopenIssueByUrl' ? 'open' : 'closed'),
    );
  }
  if (method === 'updateBranch') {
    if (!repository.getOpenPullRequestCiStatus)
      throw new Error('Pull request read unavailable');
    const state = await repository.getOpenPullRequestCiStatus(
      stringArgument(args[0]),
    );
    if (!state) throw new Error('Pull request unavailable');
    return confirmed(!state.isBranchOutOfDate, true);
  }
  if (method === 'updateIssueBody') {
    if (!repository.getIssueBodyByUrl)
      throw new Error('Issue body read unavailable');
    const body = await repository.getIssueBodyByUrl(issueUrlOf(args[0]));
    if (body === null) throw new Error('Issue unavailable');
    return confirmed(body === args[1]);
  }
  if (
    [
      'updateIssue',
      'updateIssueTitle',
      'updateLabels',
      'removeLabel',
      'updateAssigneeList',
    ].includes(method)
  ) {
    if (!repository.getIssueByUrl) throw new Error('Issue read unavailable');
    const current = await repository.getIssueByUrl(issueUrlOf(args[0]), {
      bypassCache: true,
    });
    if (!current) throw new Error('Issue unavailable');
    if (method === 'updateIssueTitle')
      return confirmed(current.title === args[1]);
    if (method === 'updateLabels')
      return confirmed(
        sameStrings(current.labels, stringArrayArgument(args[1])),
      );
    if (method === 'removeLabel')
      return confirmed(!current.labels.includes(stringArgument(args[1])));
    if (method === 'updateAssigneeList')
      return confirmed(
        sameStrings(current.assignees, stringArrayArgument(args[1])),
      );
    const issue = args[0];
    if (!isQueuedWriteRecord(issue)) throw new Error('Issue read unavailable');
    return confirmed(
      current.title === issue.title &&
        current.body === issue.body &&
        sameStrings(current.labels, stringArrayArgument(issue.labels)) &&
        sameStrings(current.assignees, stringArrayArgument(issue.assignees)),
    );
  }
  if (method === 'deleteAllCommentsByUrl') {
    if (!repository.getIssueOrPullRequestComments)
      throw new Error('Comments read unavailable');
    const comments = await repository.getIssueOrPullRequestComments(
      stringArgument(args[0]),
    );
    const ids = args[1];
    if (
      ids !== undefined &&
      (!Array.isArray(ids) ||
        !ids.every(
          (id: unknown) => typeof id === 'string' || typeof id === 'number',
        ))
    )
      throw new Error('Comments read unavailable');
    return confirmed(
      ids
        ? comments.every(
            (comment) => !ids.some((id) => String(id) === String(comment.id)),
          )
        : comments.length === 0,
    );
  }
  if (method === 'updateStoryOptionColor') {
    if (!repository.getAllIssues) throw new Error('Project read unavailable');
    const project = args[0];
    if (!isProject(project)) throw new Error('Project read unavailable');
    const current = await repository.getAllIssues(project.id, {
      refresh: true,
    });
    const option = current.project.story?.stories.find(
      (story) => story.id === args[1],
    );
    if (!option) throw new Error('Story option unavailable');
    return confirmed(option.color === args[2]);
  }
  const projectMethods = [
    'updateProjectTextField',
    'addIssueToProject',
    'removeIssueFromProject',
    'clearProjectField',
    'replaceDependedIssueUrlField',
    'setDependedIssueUrl',
    'setIssueAgentField',
    'updateNextActionDate',
    'updateNextActionHour',
    'updateStatus',
    'updateStory',
    'updateStoryByProjectItemId',
  ];
  if (projectMethods.includes(method)) {
    if (!repository.get) throw new Error('Project item read unavailable');
    const urlFirst = [
      'setDependedIssueUrl',
      'setIssueAgentField',
      'updateNextActionDate',
    ].includes(method);
    const project = args[urlFirst ? 1 : 0];
    if (!isProject(project)) throw new Error('Project item read unavailable');
    let url: string;
    if (method === 'updateStoryByProjectItemId') {
      if (!repository.getProjectItemById)
        throw new Error('Project item reference read unavailable');
      const item = await repository.getProjectItemById(stringArgument(args[1]));
      if (!item || item.projectId !== project.id)
        throw new Error('Project item unavailable');
      url = item.url;
    } else if (urlFirst) url = stringArgument(args[0]);
    else if (
      method === 'addIssueToProject' ||
      method === 'removeIssueFromProject'
    )
      url = stringArgument(args[1]);
    else
      url = issueUrlOf(
        args[
          method === 'clearProjectField' || method === 'updateProjectTextField'
            ? 2
            : 1
        ],
      );
    const current = await repository.get(url, project);
    if (method === 'addIssueToProject')
      return current ? confirmed(true, current.itemId) : null;
    if (method === 'removeIssueFromProject') return confirmed(current === null);
    if (!current) throw new Error('Project item unavailable');
    if (method === 'updateProjectTextField') {
      if (args[1] !== project.dependedIssueUrlSeparatedByComma?.fieldId)
        throw new Error('Project field read unavailable');
      return confirmed(
        current.dependedIssueUrls.join(',') === stringArgument(args[3]),
      );
    }
    if (method === 'clearProjectField') {
      const fieldId = args[1];
      if (fieldId === project.dependedIssueUrlSeparatedByComma?.fieldId)
        return confirmed(current.dependedIssueUrls.length === 0);
      if (fieldId === project.story?.fieldId)
        return confirmed(current.story === null);
      if (fieldId === project.nextActionDate?.fieldId)
        return confirmed(current.nextActionDate === null);
      if (fieldId === project.nextActionHour?.fieldId)
        return confirmed(current.nextActionHour === null);
      if (fieldId === project.agent?.fieldId)
        return confirmed(current.agentOptionId === null);
      throw new Error('Project field read unavailable');
    }
    if (
      method === 'setDependedIssueUrl' ||
      method === 'replaceDependedIssueUrlField'
    )
      return confirmed(
        sameStrings(
          current.dependedIssueUrls,
          args[2] === null ? [] : [stringArgument(args[2])],
        ),
      );
    if (method === 'setIssueAgentField')
      return confirmed(current.agentOptionId === args[2], 'applied');
    if (method === 'updateNextActionDate') {
      const date = args[2];
      if (typeof date !== 'string' && !(date instanceof Date))
        throw new Error('Project field read unavailable');
      return confirmed(
        current.nextActionDate !== null &&
          new Date(current.nextActionDate).toISOString().slice(0, 10) ===
            new Date(date).toISOString().slice(0, 10),
        'applied',
      );
    }
    if (method === 'updateNextActionHour')
      return confirmed(current.nextActionHour === args[2], 'applied');
    if (method === 'updateStatus') {
      const option = project.status.statuses.find(
        (status) => status.id === args[2],
      );
      if (!option) throw new Error('Status option unavailable');
      return confirmed(current.status === option.name, 'applied');
    }
    const option = project.story?.stories.find((story) => story.id === args[2]);
    if (!option) throw new Error('Story option unavailable');
    return confirmed(
      current.storyOptionId === option.id || current.story === option.name,
      method === 'updateStory' ? 'applied' : undefined,
    );
  }
  throw new Error(`${method} confirmation reads are unavailable`);
};
