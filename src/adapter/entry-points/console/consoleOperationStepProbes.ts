import { GitHubRateLimitError } from '../../repositories/issue/githubRateLimitRetry';

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const record = (value: unknown): Record<string, unknown> =>
  isRecord(value) ? value : {};
const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const call = async (
  repository: object,
  name: string,
  args: unknown[],
): Promise<unknown> => {
  const method: unknown = Reflect.get(repository, name);
  if (typeof method !== 'function')
    throw new Error(`Missing live reader ${name}`);
  return Reflect.apply(method, repository, args);
};
const string = (value: unknown): string =>
  typeof value === 'string' ? value : '';
const equal = (left: unknown, right: unknown): boolean =>
  JSON.stringify(left) === JSON.stringify(right);
const fieldValue = (
  issue: Record<string, unknown>,
  project: Record<string, unknown>,
  fieldId: unknown,
): unknown => {
  for (const [name, field] of Object.entries(project))
    if (record(field).fieldId === fieldId) {
      return issue[
        name === 'dependedIssueUrlSeparatedByComma' ? 'dependedIssueUrls' : name
      ];
    }
  throw new Error(`Cannot identify project field ${string(fieldId)}`);
};
type Probe = { done: boolean; result?: unknown };
const probe = async (
  repository: object,
  method: string,
  args: unknown[],
  projectRepository: object = repository,
): Promise<Probe> => {
  if (method === 'deferWrite')
    return {
      done: (await call(repository, 'hasDeferredWrite', [args[3]])) === true,
    };
  const bodyIndex =
    method === 'requestChangesWithInlineComment'
      ? 2
      : method === 'createPullRequestReviewComment'
        ? 4
        : 1;
  if (
    [
      'createCommentByUrl',
      'createComment',
      'requestChangesWithInlineComment',
      'createPullRequestReviewComment',
    ].includes(method)
  ) {
    const url = typeof args[0] === 'string' ? args[0] : record(args[0]).url;
    const marker = string(args[bodyIndex]).match(
      /<!-- tdpm-operation: [^\n]* -->$/,
    )?.[0];
    if (marker === undefined)
      throw new Error('Saved comment has no operation marker');
    let commentFailure: { error: unknown } | null = null;
    try {
      const comments = await call(repository, 'getIssueOrPullRequestComments', [
        url,
      ]);
      if (!Array.isArray(comments))
        throw new Error('Comments could not be read');
      const found: unknown = comments.find((comment: unknown) =>
        string(record(comment).body).includes(marker),
      );
      if (found !== undefined) return { done: true, result: found };
    } catch (error) {
      commentFailure = { error };
    }
    if (
      method === 'requestChangesWithInlineComment' ||
      method === 'createPullRequestReviewComment'
    ) {
      try {
        const reviews = await call(
          repository,
          'listPullRequestReviewComments',
          [url],
        );
        if (!Array.isArray(reviews))
          throw new Error('Review comments could not be read');
        const found: unknown = reviews.find((comment: unknown) =>
          string(record(comment).body).includes(marker),
        );
        if (found !== undefined) return { done: true, result: found };
      } catch (error) {
        throw commentFailure?.error instanceof GitHubRateLimitError
          ? commentFailure.error
          : error;
      }
    }
    if (commentFailure !== null) throw commentFailure.error;
    return { done: false };
  }
  if (method === 'mergePullRequest') {
    const detail = await call(repository, 'getPullRequestDetail', [args[0]]);
    if (!isRecord(detail) || typeof detail.merged !== 'boolean')
      throw new Error('Pull request merge state unavailable');
    return { done: detail.merged };
  }
  if (method === 'approvePullRequest') {
    const approved = await call(repository, 'getPullRequestViewerApproved', [
      args[0],
    ]);
    if (typeof approved !== 'boolean')
      throw new Error('Pull request approval unavailable');
    return { done: approved };
  }
  if (
    ['closeIssueByUrl', 'closePullRequest', 'reopenIssueByUrl'].includes(method)
  ) {
    const state = await call(repository, 'getIssueOrPullRequestState', [
      args[0],
    ]);
    if (!isRecord(state) || typeof state.state !== 'string')
      throw new Error('Issue state unavailable');
    return {
      done:
        method === 'reopenIssueByUrl'
          ? state.state.toUpperCase() === 'OPEN'
          : ['CLOSED', 'MERGED'].includes(state.state.toUpperCase()),
    };
  }
  if (method === 'updateStoryList' || method === 'updateStoryOptionColor') {
    const project = await call(projectRepository, 'getProject', [
      record(args[0]).id,
    ]);
    if (
      !isRecord(project) ||
      !isRecord(project.story) ||
      !Array.isArray(project.story.stories)
    )
      throw new Error('Story list unavailable');
    const stories = project.story.stories;
    if (method === 'updateStoryOptionColor')
      return {
        done:
          record(stories.find((story: unknown) => record(story).id === args[1]))
            .color === args[2],
      };
    const shape = (options: unknown[]) =>
      options.map((option) => {
        const value = record(option);
        return {
          name: value.name,
          color: value.color,
          description: value.description,
        };
      });
    return {
      done: equal(shape(stories), shape(list(args[1]))),
      result: stories,
    };
  }
  if (method === 'deleteAllCommentsByUrl') {
    if (!Array.isArray(args[1]))
      throw new Error('Saved comment ids unavailable');
    const comments = await call(repository, 'getIssueOrPullRequestComments', [
      args[0],
    ]);
    if (!Array.isArray(comments)) throw new Error('Comments unavailable');
    const ids = args[1];
    return {
      done: comments.every(
        (comment: unknown) => !ids.includes(record(comment).id),
      ),
    };
  }
  if (method === 'addIssueToProject') {
    const issue = await call(repository, 'get', [args[1], args[0]]);
    if (issue === null) return { done: false };
    if (!isRecord(issue)) throw new Error('Project membership unavailable');
    return {
      done: typeof issue.itemId === 'string' && issue.itemId.length > 0,
      result: issue.itemId,
    };
  }
  const projectIndex = [
    'updateNextActionDate',
    'setIssueAgentField',
    'setDependedIssueUrl',
  ].includes(method)
    ? 1
    : 0;
  const project = record(args[projectIndex]);
  const issueIndex = ['updateProjectTextField', 'clearProjectField'].includes(
    method,
  )
    ? 2
    : [
          'updateStatus',
          'updateStory',
          'updateNextActionHour',
          'replaceDependedIssueUrlField',
        ].includes(method)
      ? 1
      : 0;
  const issue = record(args[issueIndex]);
  let url = string(issue.url) || string(args[0]);
  if (method === 'updateStoryByProjectItemId') {
    const reference = await call(repository, 'getProjectItemById', [args[1]]);
    url = string(record(reference).url);
  }
  const live = await call(repository, 'getIssueByUrl', [
    url,
    { bypassCache: true },
  ]);
  if (!isRecord(live)) throw new Error('Live issue unavailable');
  let board = live;
  if (typeof project.id === 'string') {
    const current = await call(repository, 'get', [url, args[projectIndex]]);
    if (isRecord(current)) board = current;
  }
  if (method === 'updateIssueTitle') return { done: live.title === args[1] };
  if (method === 'updateIssue')
    return {
      done:
        live.title === issue.title &&
        live.body === issue.body &&
        equal(
          list(live.assignees).map(string).sort(),
          list(issue.assignees).map(string).sort(),
        ) &&
        equal(
          list(live.labels).map(string).sort(),
          list(issue.labels).map(string).sort(),
        ),
    };
  if (method === 'updateIssueBody') return { done: live.body === args[1] };
  if (method === 'updateLabels')
    return {
      done: list(args[1]).every((label) => list(live.labels).includes(label)),
    };
  if (method === 'removeLabel')
    return { done: !list(live.labels).includes(args[1]) };
  if (method === 'updateStatus')
    return {
      done:
        board.status ===
        record(
          list(record(project.status).statuses).find(
            (option) => record(option).id === args[2],
          ),
        ).name,
    };
  if (method === 'updateStory' || method === 'updateStoryByProjectItemId')
    return {
      done:
        board.storyOptionId === args[2] ||
        board.story ===
          record(
            list(record(project.story).stories).find(
              (option) => record(option).id === args[2],
            ),
          ).name,
    };
  if (method === 'updateNextActionHour')
    return { done: board.nextActionHour === args[2] };
  if (method === 'updateNextActionDate')
    return {
      done:
        string(
          board.nextActionDate instanceof Date
            ? board.nextActionDate.toISOString()
            : board.nextActionDate,
        ).slice(0, 10) === string(args[2]).slice(0, 10),
    };
  if (method === 'setIssueAgentField')
    return {
      done:
        board.agentOptionId === args[2] ||
        board.agent ===
          record(
            list(record(project.agent).options).find(
              (option) => record(option).id === args[2],
            ),
          ).name,
    };
  if (
    method === 'replaceDependedIssueUrlField' ||
    method === 'setDependedIssueUrl'
  )
    return {
      done: equal(
        board.dependedIssueUrls,
        args[2] === null || args[2] === ''
          ? []
          : string(args[2])
              .split(',')
              .map((value) => value.trim()),
      ),
    };
  if (method === 'clearProjectField') {
    const value = fieldValue(board, project, args[1]);
    return { done: value === null || value === '' || equal(value, []) };
  }
  if (method === 'updateProjectTextField')
    return { done: equal(fieldValue(board, project, args[1]), args[3]) };
  throw new Error(`No reliable live probe for ${method}`);
};
export const probeConsoleOperationStep = async (
  repository: object,
  method: string,
  args: unknown[],
  projectRepository: object = repository,
): Promise<Probe> => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await probe(repository, method, args, projectRepository);
    } catch (error) {
      if (attempt >= 3) throw error;
      const reset =
        error instanceof GitHubRateLimitError ? error.rateLimitResetAt : null;
      const delay =
        typeof reset === 'string'
          ? Math.max(0, Date.parse(reset) - Date.now())
          : 25 * 3 ** attempt;
      await new Promise<void>((resolve) => setTimeout(resolve, delay));
    }
  }
};
