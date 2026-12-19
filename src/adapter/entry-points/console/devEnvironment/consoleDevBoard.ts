import type { Issue } from '../../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../../domain/entities/Project';
import type {
  IssueComment,
  IssueRepository,
} from '../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { writeConsoleLists } from '../../handlers/consoleListsWriter';

export type ConsoleDevBoard = {
  pjcode: string;
  consoleDataOutputDir: string;
  devLogin: string;
  project: Project;
  issues: Issue[];
  comments: Map<string, IssueComment[]>;
};

export const CONSOLE_DEV_REPOSITORY_OWNER = 'acme';
export const CONSOLE_DEV_REPOSITORY_NAME = 'tasks';

const statusOptions: FieldOption[] = [
  {
    id: 'awaiting-workspace',
    name: 'Awaiting Workspace',
    color: 'BLUE',
    description: '',
  },
  { id: 'preparation', name: 'Preparation', color: 'YELLOW', description: '' },
  {
    id: 'failed-preparation',
    name: 'Failed Preparation',
    color: 'RED',
    description: '',
  },
  {
    id: 'todo-by-human',
    name: 'Todo by human',
    color: 'PINK',
    description: '',
  },
  {
    id: 'in-tmux-by-human',
    name: 'In Tmux by human',
    color: 'RED',
    description: '',
  },
];

const storyOptions: FieldOption[] = [
  {
    id: 'workflow',
    name: 'regular / workflow improvement',
    color: 'GRAY',
    description: '',
  },
];

const agentOptions: FieldOption[] = [
  { id: 'developer', name: 'developer', color: 'BLUE', description: '' },
];

const createProject = (pjcode: string): Project => ({
  id: `console-dev-${pjcode}`,
  url: `https://github.com/orgs/local/projects/${pjcode}`,
  databaseId: 1,
  name: `Console development ${pjcode}`,
  status: { name: 'Status', fieldId: 'status', statuses: statusOptions },
  nextActionDate: null,
  nextActionHour: null,
  story: {
    name: 'Story',
    fieldId: 'story',
    databaseId: 2,
    stories: storyOptions,
    workflowManagementStory: {
      id: 'workflow',
      name: 'regular / workflow improvement',
    },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: { name: 'Agent', fieldId: 'agent', options: agentOptions },
});

const notImplemented = async (): Promise<never> => {
  throw new Error('not implemented in the console development environment');
};

function createRepositoryProxy<T extends object>(implemented: Partial<T>): T {
  const target: unknown = Object.create(null);
  if (
    !((value: unknown): value is T =>
      typeof value === 'object' && value !== null)(target)
  )
    throw new Error('failed to create repository proxy target');
  return new Proxy<T>(target, {
    get(_target, property): unknown {
      if (!Object.prototype.hasOwnProperty.call(implemented, property))
        return notImplemented;
      const value: unknown = Reflect.get(implemented, property);
      return value;
    },
  });
}

const issueFromUrl = (
  org: string,
  repo: string,
  number: number,
  title: string,
  body: string,
  devLogin: string,
): Issue => {
  const url = `https://github.com/${org}/${repo}/issues/${number}`;
  return {
    nameWithOwner: `${org}/${repo}`,
    number,
    title,
    state: 'OPEN',
    status: null,
    story: null,
    nextActionDate: null,
    nextActionHour: null,
    estimationMinutes: null,
    dependedIssueUrls: [],
    completionDate50PercentConfidence: null,
    url,
    assignees: [devLogin],
    labels: [],
    org,
    repo,
    body,
    itemId: '',
    isPr: false,
    isInProgress: false,
    isClosed: false,
    createdAt: new Date(),
    author: devLogin,
    closingIssueReferenceUrls: [],
    plainCrossRepoIssueReferenceUrls: [],
    agent: null,
    stateReason: null,
  };
};

export const createConsoleDevBoard = (input: {
  pjcode: string;
  consoleDataOutputDir: string;
  devLogin: string;
}): ConsoleDevBoard => ({
  ...input,
  project: createProject(input.pjcode),
  issues: [],
  comments: new Map(),
});

export const writeConsoleDevBoardLists = (board: ConsoleDevBoard): void => {
  writeConsoleLists({
    consoleDataOutputDir: board.consoleDataOutputDir,
    pjcode: board.pjcode,
    assigneeLogin: board.devLogin,
    project: board.project,
    issues: board.issues,
    commentsByUrl: Object.fromEntries(
      board.issues.map((issue) => [
        issue.url,
        {
          comments: board.comments.get(issue.url) ?? [],
          commentCount: issue.commentCount ?? 0,
          lastCommentId: issue.lastCommentId ?? null,
          lastCommentUpdatedAt:
            issue.lastCommentUpdatedAt?.toISOString() ?? null,
        },
      ]),
    ),
    defaultTaskNameWithOwner: `${CONSOLE_DEV_REPOSITORY_OWNER}/${CONSOLE_DEV_REPOSITORY_NAME}`,
  });
};

export const createConsoleDevIssueRepository = (
  board: ConsoleDevBoard,
): IssueRepository => {
  const implemented: Partial<IssueRepository> = {
    getAllIssues: async () => ({
      issues: board.issues,
      project: board.project,
      cacheUsed: false,
    }),
    createNewIssue: async (org, repo, title, body) => {
      const number = board.issues.length + 1;
      board.issues.push(
        issueFromUrl(org, repo, number, title, body, board.devLogin),
      );
      return number;
    },
    addIssueToProject: async (_project, issueUrl) => {
      const issue = board.issues.find(
        (candidate) => candidate.url === issueUrl,
      );
      if (issue === undefined)
        throw new Error(`issue ${issueUrl} was not found`);
      issue.itemId = `console-dev-item-${issue.number}`;
      issue.status = 'Awaiting Workspace';
      writeConsoleDevBoardLists(board);
      return issue.itemId;
    },
    updateStory: async (_project, issue, storyOptionId) => {
      const boardIssue = board.issues.find(
        (candidate) =>
          (issue.itemId !== '' && candidate.itemId === issue.itemId) ||
          candidate.url === issue.url,
      );
      if (boardIssue === undefined)
        throw new Error(`issue ${issue.url} was not found`);
      const storyOption = board.project.story?.stories.find(
        (option) => option.id === storyOptionId,
      );
      if (storyOption === undefined)
        throw new Error(`story option ${storyOptionId} was not found`);
      boardIssue.story = storyOption.name;
      boardIssue.storyOptionId = storyOption.id;
      writeConsoleDevBoardLists(board);
    },
    updateStatus: async (_project, issue, statusOptionId) => {
      const boardIssue = board.issues.find(
        (candidate) =>
          (issue.itemId !== '' && candidate.itemId === issue.itemId) ||
          candidate.url === issue.url,
      );
      if (boardIssue === undefined)
        throw new Error(`issue ${issue.url} was not found`);
      const statusOption = board.project.status.statuses.find(
        (option) => option.id === statusOptionId,
      );
      if (statusOption === undefined)
        throw new Error(`status option ${statusOptionId} was not found`);
      boardIssue.status = statusOption.name;
      writeConsoleDevBoardLists(board);
    },
    createCommentByUrl: async (issueUrl, commentBody) => {
      const issue = board.issues.find(
        (candidate) => candidate.url === issueUrl,
      );
      if (issue === undefined)
        throw new Error(`issue ${issueUrl} was not found`);
      const comments = board.comments.get(issueUrl) ?? [];
      const comment: IssueComment = {
        id: comments.length + 1,
        author: board.devLogin,
        body: commentBody,
        createdAt: new Date(),
      };
      comments.push(comment);
      board.comments.set(issueUrl, comments);
      return comment;
    },
    setIssueAgentField: async (issueUrl, _project, agentOptionId) => {
      const boardIssue = board.issues.find(
        (candidate) => candidate.url === issueUrl,
      );
      if (boardIssue === undefined)
        throw new Error(`issue ${issueUrl} was not found`);
      const agentOption = board.project.agent?.options.find(
        (option) => option.id === agentOptionId,
      );
      if (agentOption === undefined)
        throw new Error(`agent option ${agentOptionId} was not found`);
      boardIssue.agent = agentOption.name;
      boardIssue.agentOptionId = agentOption.id;
      writeConsoleDevBoardLists(board);
      return 'applied';
    },
    get: async (issueUrl) =>
      board.issues.find((issue) => issue.url === issueUrl) ?? null,
    getIssueByUrl: async (issueUrl) =>
      board.issues.find((issue) => issue.url === issueUrl) ?? null,
    getAllOpened: async () => board.issues.filter((issue) => !issue.isClosed),
    listIssuesCreatedSince: async (query) =>
      board.issues
        .filter(
          (issue) =>
            issue.org === query.owner &&
            issue.repo === query.repositoryName &&
            issue.title === query.title &&
            issue.author === query.creator &&
            issue.createdAt.getTime() >= query.createdNotBeforeMs,
        )
        .map((issue) => ({
          url: issue.url,
          title: issue.title,
          number: String(issue.number),
          body: issue.body,
          state: issue.state,
        })),
    getAuthenticatedUserLogin: async () => board.devLogin,
    getIssueOrPullRequestComments: async (issueUrl) =>
      board.comments.get(issueUrl) ?? [],
    getIssueOrPullRequestCrossReferences: async () => [],
  };
  return createRepositoryProxy(implemented);
};

export const createConsoleDevProjectRepository = (
  board: ConsoleDevBoard,
): ProjectRepository => {
  const implemented: Partial<ProjectRepository> = {
    getProject: async () => board.project,
    updateStoryList: async (
      _project: Project,
      stories: (Omit<FieldOption, 'id'> & { id: string | null })[],
    ) => {
      const current = stories.map((story) => ({
        ...story,
        id: story.id ?? `console-dev-story-${story.name}`,
      }));
      if (board.project.story !== null) board.project.story.stories = current;
      return current;
    },
  };
  return createRepositoryProxy<ProjectRepository>(implemented);
};
