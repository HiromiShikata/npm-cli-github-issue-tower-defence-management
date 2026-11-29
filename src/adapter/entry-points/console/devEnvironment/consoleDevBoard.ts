import fs from 'node:fs';
import path from 'node:path';
import type { Issue } from '../../../../domain/entities/Issue';
import type { FieldOption, Project } from '../../../../domain/entities/Project';
import type { IssueRepository } from '../../../../domain/usecases/adapter-interfaces/IssueRepository';
import type { ProjectRepository } from '../../../../domain/usecases/adapter-interfaces/ProjectRepository';
import { writeConsoleLists } from '../../handlers/consoleListsWriter';

export type ConsoleDevBoard = {
  pjcode: string;
  consoleDataOutputDir: string;
  devLogin: string;
  project: Project;
  issues: Issue[];
};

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

function createRepositoryProxy<T extends object>(implemented: Partial<T>): T;
function createRepositoryProxy(implemented: object): object {
  const targetRecord: Record<string, unknown> = Object.fromEntries(
    Object.entries(implemented),
  );
  return new Proxy(implemented, {
    get(_target, property) {
      return typeof property === 'string' && property in targetRecord
        ? targetRecord[property]
        : notImplemented;
    },
  });
}

const issueFromUrl = (
  url: string,
  number: number,
  title: string,
  body: string,
  devLogin: string,
): Issue => {
  const match = url.match(
    /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/(?:issues|pull)\/(\d+)$/,
  );
  const org = match?.[1] ?? 'local';
  const repo = match?.[2] ?? 'tasks';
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
});

export const writeConsoleDevBoardLists = (board: ConsoleDevBoard): void => {
  writeConsoleLists({
    consoleDataOutputDir: board.consoleDataOutputDir,
    pjcode: board.pjcode,
    assigneeLogin: board.devLogin,
    project: board.project,
    issues: board.issues,
  });
  fs.rmSync(
    path.join(board.consoleDataOutputDir, board.pjcode, 'in-tmux-by-human'),
    { recursive: true, force: true },
  );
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
        issueFromUrl(
          `https://github.com/${org}/${repo}/issues/${number}`,
          number,
          title,
          body,
          board.devLogin,
        ),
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
    get: async (issueUrl) =>
      board.issues.find((issue) => issue.url === issueUrl) ?? null,
    getIssueByUrl: async (issueUrl) =>
      board.issues.find((issue) => issue.url === issueUrl) ?? null,
    getAllOpened: async () => board.issues.filter((issue) => !issue.isClosed),
    listIssuesCreatedSince: async (query) =>
      board.issues
        .filter(
          (issue) =>
            issue.org === query.owner && issue.repo === query.repositoryName,
        )
        .map((issue) => ({
          url: issue.url,
          title: issue.title,
          number: String(issue.number),
          body: issue.body,
          state: issue.state,
        })),
    getAuthenticatedUserLogin: async () => board.devLogin,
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
