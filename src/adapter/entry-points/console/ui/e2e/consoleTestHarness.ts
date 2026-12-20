import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Issue } from '../../../../../domain/entities/Issue';
import type {
  FieldOption,
  Project,
} from '../../../../../domain/entities/Project';
import type { StoryObjectMap } from '../../../../../domain/entities/StoryObjectMap';
import type { IssueAttachmentUploadResult } from '../../../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
import type {
  IssueComment,
  IssueCrossReference,
  IssueRepository,
  OpenPullRequestCiStatus,
  PullRequestCommit,
  PullRequestDetail,
  PullRequestFile,
  RelatedPullRequest,
} from '../../../../../domain/usecases/adapter-interfaces/IssueRepository';
import { readPreviousSync } from '../../../handlers/consoleListsWriter';
import type { ConsoleProjectBinding } from '../../consoleOperationApi';
import {
  deleteProjectTimer,
  writeProjectTimer,
} from '../../consoleProjectTimerStore';
import {
  IssueTitleStateCache,
  PullRequestStatusCache,
} from '../../consoleReadApi';
import {
  buildConsoleSyncPayload,
  type ConsoleSyncPullRequestInfo,
} from '../../consoleSyncPayload';
import { startWebServer, stopWebServer } from '../../webServer';

export const CONSOLE_E2E_PJCODE = 'acme';
const CONSOLE_E2E_MANAGER = 'e2e-manager';
export const CONSOLE_E2E_SECOND_PJCODE = 'beta';
export const CONSOLE_E2E_TOKEN = 'console-e2e-fixture-token-3f9c1a';

export type ConsoleE2eReviewCommentCall = {
  url: string;
  path: string;
  line: number;
  side: string;
  body: string;
};

export type ConsoleE2eRequestChangesCall = {
  url: string;
  changedFilePath: string | null;
  body: string;
  inlineCommentLocation: { line: number; side: string } | null;
};

export type ConsoleE2eCreateIssueCall = {
  org: string;
  repo: string;
  title: string;
  body: string;
  assignees: string[];
};

export type ConsoleE2eStoryColorCall = {
  storyOptionId: string;
  newColor: string;
};

export type ConsoleE2eCommentCall = {
  url: string;
  body: string;
};

export type ConsoleE2eDeleteAllCommentsCall = {
  issueUrl: string;
};

export type ConsoleE2eRenameIssueCall = {
  issueUrl: string;
  newTitle: string;
};

export type ConsoleE2eUpdateIssueBodyCall = {
  issueUrl: string;
  newBody: string;
};

export type ConsoleE2eUpdateIssueCommentBodyCall = {
  issueUrl: string;
  commentId: number;
  newBody: string;
};

type ConsoleFixtureListItem = {
  number: number;
  title: string;
  url: string;
  repo: string;
  nameWithOwner: string;
  projectItemId: string;
  itemId: string;
  isPr: boolean;
  story: string;
  status: string | null;
  agent: string | null;
  nextActionDate: string | null;
  nextActionHour: number | null;
  dependedIssueUrls: string[];
  labels: string[];
  createdAt: string;
  relatedOpenPullRequestUrls: string[];
};

type ConsoleFixtureFieldOption = {
  id: string;
  name: string;
  color: string;
};

type ConsoleFixtureSnapshot = {
  pjcode: string;
  generatedAt: string;
  statusOptions: ConsoleFixtureFieldOption[];
  agentOptions: ConsoleFixtureFieldOption[];
  storyOptions: ConsoleFixtureFieldOption[];
  storyColors: Record<string, { color: string }>;
  storyOrder: string[];
  items: ConsoleFixtureListItem[];
};

export const CONSOLE_E2E_REPO_NAME_WITH_OWNER =
  'HiromiShikata/npm-cli-github-issue-tower-defence-management';
const REPO_NAME_WITH_OWNER = CONSOLE_E2E_REPO_NAME_WITH_OWNER;

export const CONSOLE_E2E_AWAITING_OWNER_PR_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/pull/867`;
const CONSOLE_E2E_AUTO_ADVANCE_DESTINATION_PR_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/pull/868`;
export const CONSOLE_E2E_INLINE_COMMENT_ISSUE_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/issues/911`;
export const CONSOLE_E2E_INLINE_COMMENT_PR_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/pull/912`;
export const CONSOLE_E2E_REFERENCE_LINK_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/issues/845`;

const CONSOLE_E2E_WIDE_NUMERIC_TABLE_LINES: string[] = [
  '| Project | フォーム反応率 | M2 | M3 | M4 | M5 | M6 | M7 | M8 | M9 | M10 | M11 | M12 |',
  '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
  '| 受託請負開発<br>案件獲得 | 181 | 2,023 | 44.0% | 1,667 | 3.0% | 12 | 7 | 250 | 1,109 | 64 | 9.5% | 388 |',
  '| Beta | 96 | 1,540 | 12.5% | 2,310 | 0.8% | 41 | 19 | 73 | 905 | 27 | 4.1% | 512 |',
];

const CONSOLE_E2E_NARROW_TABLE_LINES: string[] = [
  '| Kind | Count |',
  '| --- | --- |',
  '| Open | 3 |',
];

const INLINE_COMMENT_PR_FILE: PullRequestFile = {
  filename: 'src/adapter/entry-points/console/ui/src/index.css',
  status: 'modified',
  additions: 3,
  deletions: 1,
  patch: `@@ -959,7 +959,9 @@
   background: transparent;
   color: #6e7681;
   font-size: 0.875rem;
   cursor: pointer;
-  opacity: 0;
+  opacity: 0.6;
+  border-color: #30363d;
 }`,
  rawUrl: null,
};

const AWAITING_WORKSPACE_OPTION: ConsoleFixtureFieldOption = {
  id: 'd1c19cce',
  name: 'Awaiting Workspace',
  color: 'BLUE',
};

const STATUS_OPTIONS: ConsoleFixtureFieldOption[] = [
  AWAITING_WORKSPACE_OPTION,
  { id: 'f57f1ce9', name: 'Preparation', color: 'YELLOW' },
  { id: 'fd313492', name: 'Failed Preparation', color: 'RED' },
  { id: 'e9931e57', name: 'Todo by human', color: 'PINK' },
  { id: 'c2d278b2', name: 'In Tmux by human', color: 'RED' },
];

const AGENT_OPTIONS: ConsoleFixtureFieldOption[] = [
  { id: 'agt00001', name: 'developer', color: 'BLUE' },
  { id: 'agt00002', name: 'chore', color: 'GRAY' },
];

const STORY_OPTIONS: ConsoleFixtureFieldOption[] = [
  { id: '1491051e', name: 'TDPM Console port', color: 'BLUE' },
  { id: '28415d6c', name: 'regular / workflow improvement', color: 'GRAY' },
  {
    id: 'f7cd5cbc',
    name: 'Publish product documentation site',
    color: 'GREEN',
  },
  { id: 'a3b9c4d2', name: 'regular / WORKFLOW BLOCKER', color: 'RED' },
];

const STORY_COLORS: Record<string, { color: string }> = {
  'TDPM Console port': { color: 'BLUE' },
  'regular / workflow improvement': { color: 'GRAY' },
  'Publish product documentation site': { color: 'GREEN' },
  'regular / WORKFLOW BLOCKER': { color: 'RED' },
};

const issueItem = (
  number: number,
  title: string,
  projectItemSuffix: string,
  story: string,
  createdAt: string,
): ConsoleFixtureListItem => ({
  number,
  title,
  url: `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${number}`,
  repo: REPO_NAME_WITH_OWNER,
  nameWithOwner: REPO_NAME_WITH_OWNER,
  projectItemId: `PVTI_lADOABCD1234zg${projectItemSuffix}`,
  itemId: `PVTI_lADOABCD1234zg${projectItemSuffix}`,
  isPr: false,
  relatedOpenPullRequestUrls: [],
  story,
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: [],
  createdAt,
});

const pullRequestItem = (
  number: number,
  title: string,
  projectItemSuffix: string,
  story: string,
  createdAt: string,
): ConsoleFixtureListItem => ({
  number,
  title,
  url: `https://github.com/${REPO_NAME_WITH_OWNER}/pull/${number}`,
  repo: REPO_NAME_WITH_OWNER,
  nameWithOwner: REPO_NAME_WITH_OWNER,
  projectItemId: `PVTI_lADOABCD1234zg${projectItemSuffix}`,
  itemId: `PVTI_lADOABCD1234zg${projectItemSuffix}`,
  isPr: true,
  relatedOpenPullRequestUrls: [],
  story,
  status: null,
  agent: null,
  nextActionDate: null,
  nextActionHour: null,
  dependedIssueUrls: [],
  labels: ['claude'],
  createdAt,
});

const buildSnapshot = (
  items: ConsoleFixtureListItem[],
  agentOptions: ConsoleFixtureFieldOption[] = [],
  storyOrder: string[] = [],
): ConsoleFixtureSnapshot => ({
  pjcode: CONSOLE_E2E_PJCODE,
  generatedAt: '2026-06-18T01:22:09.000Z',
  statusOptions: STATUS_OPTIONS,
  agentOptions,
  storyOptions: STORY_OPTIONS,
  storyColors: STORY_COLORS,
  storyOrder,
  items,
});

const CONSOLE_E2E_STORIES_ONLY_ITEM = issueItem(
  940,
  'Review the console Stories-only offline detail fixture',
  'STORYONLY940',
  'Publish product documentation site',
  '2026-06-18T04:00:00.000Z',
);

export const CONSOLE_E2E_TAB_ITEMS: Record<string, ConsoleFixtureListItem[]> = {
  'workflow-blocker': [
    issueItem(
      720,
      'Resolve the shared GitHub token rate-limit exhaustion blocker',
      'WFB00720',
      'regular / WORKFLOW BLOCKER',
      '2026-06-11T08:30:00.000Z',
    ),
  ],
  prs: [
    {
      ...pullRequestItem(
        867,
        'Serve the committed console UI bundle from serveConsole',
        'PRS00867',
        'TDPM Console port',
        '2026-06-17T23:41:08.000Z',
      ),
      agent: 'developer',
    },
    {
      ...pullRequestItem(
        868,
        'Clean up stale console UI test fixtures',
        'PRS00868',
        'TDPM Console port',
        '2026-06-17T23:55:00.000Z',
      ),
      agent: 'chore',
    },
  ],
  'failed-preparation': [
    {
      ...issueItem(
        911,
        'Add inline review comments on the related pull request diff',
        'FPR00911',
        'TDPM Console port',
        '2026-06-18T03:12:00.000Z',
      ),
      relatedOpenPullRequestUrls: [CONSOLE_E2E_INLINE_COMMENT_PR_URL],
    },
  ],
  'todo-by-human': [
    issueItem(
      869,
      'Auto-advance to the next non-empty console tab when one empties',
      'TODO00869',
      'TDPM Console port',
      '2026-06-18T00:14:51.000Z',
    ),
  ],
  queued: [
    {
      ...issueItem(
        930,
        'Add telemetry to the TDPM cost dashboard',
        'QUE00930',
        'TDPM Console port',
        '2026-06-18T02:00:00.000Z',
      ),
      status: 'Awaiting Workspace',
    },
    {
      ...issueItem(
        931,
        'Migrate the rate-limit store to a shared Redis backend',
        'QUE00931',
        'regular / workflow improvement',
        '2026-06-18T02:30:00.000Z',
      ),
      status: 'Preparation',
      agent: 'developer',
    },
  ],
};

const CONSOLE_E2E_STORIES_SNAPSHOT = {
  pjcode: CONSOLE_E2E_PJCODE,
  generatedAt: '2026-06-18T01:22:09.000Z',
  agentOptions: AGENT_OPTIONS,
  statusOptions: STATUS_OPTIONS,
  stories: [
    {
      storyName: 'TDPM Console port',
      storyOptionId: '1491051e',
      color: 'BLUE',
      openItemCount: 4,
      storyViewUrl:
        'https://github.com/orgs/HiromiShikata/projects/6/views/1?sliceBy%5Bvalue%5D=TDPM%20Console%20port',
      items: [
        {
          number: 867,
          title: 'Serve the committed console UI bundle from serveConsole',
          url: `https://github.com/${REPO_NAME_WITH_OWNER}/pull/867`,
          repo: REPO_NAME_WITH_OWNER,
          nameWithOwner: REPO_NAME_WITH_OWNER,
          projectItemId: 'PVTI_lADOABCD1234zgPRS00867',
          itemId: 'PVTI_lADOABCD1234zgPRS00867',
          isPr: true,
          story: 'TDPM Console port',
          status: null,
          agent: 'developer',
          nextActionDate: '2026-06-20T00:00:00.000Z',
          nextActionHour: 9,
          dependedIssueUrls: [
            `https://github.com/${REPO_NAME_WITH_OWNER}/issues/845`,
          ],
          labels: ['claude'],
          createdAt: '2026-06-17T23:41:08.000Z',
          relatedOpenPullRequestUrls: [],
        },
        {
          number: 869,
          title:
            'Auto-advance to the next non-empty console tab when one empties',
          url: `https://github.com/${REPO_NAME_WITH_OWNER}/issues/869`,
          repo: REPO_NAME_WITH_OWNER,
          nameWithOwner: REPO_NAME_WITH_OWNER,
          projectItemId: 'PVTI_lADOABCD1234zgTODO00869',
          itemId: 'PVTI_lADOABCD1234zgTODO00869',
          isPr: false,
          story: 'TDPM Console port',
          status: null,
          agent: null,
          nextActionDate: null,
          nextActionHour: null,
          dependedIssueUrls: [],
          labels: [],
          createdAt: '2026-06-18T00:14:51.000Z',
          relatedOpenPullRequestUrls: [],
        },
      ],
    },
    {
      storyName: 'regular / workflow improvement',
      storyOptionId: '28415d6c',
      color: 'GRAY',
      openItemCount: 1,
      storyViewUrl: null,
      items: [],
    },
    {
      storyName: 'Publish product documentation site',
      storyOptionId: 'f7cd5cbc',
      color: 'GREEN',
      openItemCount: 1,
      storyViewUrl: null,
      items: [CONSOLE_E2E_STORIES_ONLY_ITEM],
    },
    {
      storyName: 'regular / WORKFLOW BLOCKER',
      storyOptionId: 'a3b9c4d2',
      color: 'RED',
      openItemCount: 1,
      items: [],
    },
  ],
  storyOrder: [
    'TDPM Console port',
    'regular / workflow improvement',
    'Publish product documentation site',
    'regular / WORKFLOW BLOCKER',
  ],
  storyColors: STORY_COLORS,
  defaultNameWithOwner: REPO_NAME_WITH_OWNER,
};

const QUEUED_STORY_ORDER = [
  'TDPM Console port',
  'regular / workflow improvement',
];

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

const writeFixtureData = (consoleDataOutputDir: string): void => {
  for (const [tab, items] of Object.entries(CONSOLE_E2E_TAB_ITEMS)) {
    const tabDir = path.join(consoleDataOutputDir, CONSOLE_E2E_PJCODE, tab);
    fs.mkdirSync(tabDir, { recursive: true });
    const agentOptions = tab === 'queued' || tab === 'prs' ? AGENT_OPTIONS : [];
    const storyOrder = tab === 'queued' ? QUEUED_STORY_ORDER : [];
    fs.writeFileSync(
      path.join(tabDir, 'list.json'),
      JSON.stringify(buildSnapshot(items, agentOptions, storyOrder)),
    );
  }
  const storiesTabDir = path.join(
    consoleDataOutputDir,
    CONSOLE_E2E_PJCODE,
    'stories',
  );
  fs.mkdirSync(storiesTabDir, { recursive: true });
  fs.writeFileSync(
    path.join(storiesTabDir, 'list.json'),
    JSON.stringify(CONSOLE_E2E_STORIES_SNAPSHOT),
  );

  const emptyTabs = [
    'workflow-blocker',
    'prs',
    'failed-preparation',
    'todo-by-human',
    'queued',
  ] as const;
  for (const tab of emptyTabs) {
    const tabDir = path.join(
      consoleDataOutputDir,
      CONSOLE_E2E_SECOND_PJCODE,
      tab,
    );
    fs.mkdirSync(tabDir, { recursive: true });
    const agentOptions = tab === 'queued' || tab === 'prs' ? AGENT_OPTIONS : [];
    const storyOrder = tab === 'queued' ? QUEUED_STORY_ORDER : [];
    fs.writeFileSync(
      path.join(tabDir, 'list.json'),
      JSON.stringify(buildSnapshot([], agentOptions, storyOrder)),
    );
  }
  const secondStoriesTabDir = path.join(
    consoleDataOutputDir,
    CONSOLE_E2E_SECOND_PJCODE,
    'stories',
  );
  fs.mkdirSync(secondStoriesTabDir, { recursive: true });
  fs.writeFileSync(
    path.join(secondStoriesTabDir, 'list.json'),
    JSON.stringify({
      ...CONSOLE_E2E_STORIES_SNAPSHOT,
      pjcode: CONSOLE_E2E_SECOND_PJCODE,
      stories: [],
    }),
  );
};

export const CONSOLE_E2E_STORY_MOVE_TASK_TITLES: Record<number, string> = {
  921: 'Story move fixture task one',
  922: 'Story move fixture task two',
  923: 'Story move fixture task three',
  924: 'Story move fixture task four',
};

export type ConsoleE2eStoryPlacement = {
  issueNumber: number;
  storyOptionId: string;
};

export const writeConsoleE2eStoriesSnapshot = (
  consoleDataOutputDir: string,
  generatedAt: string,
  placements: ConsoleE2eStoryPlacement[],
): void => {
  const stories = STORY_OPTIONS.map((option) => {
    const items = placements
      .filter((placement) => placement.storyOptionId === option.id)
      .map((placement) => ({
        number: placement.issueNumber,
        title: CONSOLE_E2E_STORY_MOVE_TASK_TITLES[placement.issueNumber],
        url: `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${placement.issueNumber}`,
        repo: REPO_NAME_WITH_OWNER,
        nameWithOwner: REPO_NAME_WITH_OWNER,
        projectItemId: `PVTI_lADOABCD1234zgMOVE${placement.issueNumber}`,
        itemId: `PVTI_lADOABCD1234zgMOVE${placement.issueNumber}`,
        isPr: false,
        story: option.name,
        status: null,
        agent: null,
        nextActionDate: null,
        nextActionHour: null,
        dependedIssueUrls: [],
        labels: [],
        createdAt: '2026-06-18T00:14:51.000Z',
        relatedOpenPullRequestUrls: [],
      }));
    return {
      storyName: option.name,
      storyOptionId: option.id,
      color: option.color,
      openItemCount: items.length,
      storyViewUrl: null,
      items,
    };
  });
  fs.writeFileSync(
    path.join(consoleDataOutputDir, CONSOLE_E2E_PJCODE, 'stories', 'list.json'),
    JSON.stringify({
      pjcode: CONSOLE_E2E_PJCODE,
      generatedAt,
      agentOptions: AGENT_OPTIONS,
      statusOptions: STATUS_OPTIONS,
      stories,
      storyOrder: STORY_OPTIONS.map((option) => option.name),
      storyColors: STORY_COLORS,
      defaultNameWithOwner: REPO_NAME_WITH_OWNER,
    }),
  );
};

const buildE2eIssues = (): Issue[] => [
  ...Object.values(CONSOLE_E2E_TAB_ITEMS)
    .flat()
    .map((item) => ({
      ...buildIssueForUrl(item.url),
      itemId: item.projectItemId,
    })),
  ...Object.keys(CONSOLE_E2E_STORY_MOVE_TASK_TITLES)
    .map(Number)
    .map((issueNumber) => ({
      ...buildIssueForUrl(
        `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${issueNumber}`,
      ),
      itemId: `PVTI_lADOABCD1234zgMOVE${issueNumber}`,
    })),
  {
    ...buildIssueForUrl(CONSOLE_E2E_STORIES_ONLY_ITEM.url),
    itemId: CONSOLE_E2E_STORIES_ONLY_ITEM.projectItemId,
    title: CONSOLE_E2E_STORIES_ONLY_ITEM.title,
    body: 'Stories-only fixture issue body.',
  },
];

const buildE2eProject = (): Project => ({
  id: 'PVT_console_e2e',
  url: `https://github.com/orgs/HiromiShikata/projects/1`,
  databaseId: 1,
  name: 'TDPM',
  status: {
    name: 'Status',
    fieldId: 'PVTSSF_status',
    statuses: STATUS_OPTIONS.map((option) => ({
      id: option.id,
      name: option.name,
      color: option.color as Project['status']['statuses'][number]['color'],
      description: '',
    })),
  },
  nextActionDate: { name: 'Next Action Date', fieldId: 'PVTF_nad' },
  nextActionHour: {
    name: 'Next Action Hour',
    fieldId: 'PVTF_nah',
    options: [],
  },
  story: {
    name: 'Story',
    fieldId: 'PVTSSF_story',
    databaseId: 2,
    stories: STORY_OPTIONS.map((option) => ({
      id: option.id,
      name: option.name,
      color: option.color as Project['status']['statuses'][number]['color'],
      description: '',
    })),
    workflowManagementStory: { id: 'wms_1', name: 'regular / workflow' },
  },
  remainingEstimationMinutes: null,
  dependedIssueUrlSeparatedByComma: null,
  completionDate50PercentConfidence: null,
  agent: {
    name: 'Agent',
    fieldId: 'PVTSSF_agent',
    options: AGENT_OPTIONS.map((option) => ({
      id: option.id,
      name: option.name,
      color: option.color as Project['status']['statuses'][number]['color'],
      description: '',
    })),
  },
});

const parseIssueOrPullNumberFromUrl = (url: string): number => {
  const match = url.match(/\/(?:issues|pull)\/(\d+)/);
  return match === null ? 0 : Number(match[1]);
};

const buildIssueForUrl = (url: string): Issue => ({
  nameWithOwner: REPO_NAME_WITH_OWNER,
  number: parseIssueOrPullNumberFromUrl(url),
  title: 'Console E2E fixture issue',
  state: 'OPEN',
  status: null,
  story: null,
  nextActionDate: null,
  nextActionHour: null,
  estimationMinutes: null,
  dependedIssueUrls: [],
  completionDate50PercentConfidence: null,
  url,
  assignees: [],
  labels: [],
  org: 'HiromiShikata',
  repo: 'npm-cli-github-issue-tower-defence-management',
  body: 'Console E2E fixture issue body.',
  itemId: '',
  isPr: url.includes('/pull/'),
  isInProgress: false,
  isClosed: false,
  createdAt: new Date('2026-06-18T00:00:00.000Z'),
  author: 'HiromiShikata',
  closingIssueReferenceUrls: [],
  plainCrossRepoIssueReferenceUrls: [],
  agent: null,
  stateReason: null,
});

const notImplemented = (method: string): never => {
  throw new Error(`console E2E stub does not implement ${method}`);
};

const inlineCommentRelatedPullRequest: RelatedPullRequest = {
  url: CONSOLE_E2E_INLINE_COMMENT_PR_URL,
  branchName: 'feature/911-related-pr-inline-comments',
  createdAt: new Date('2026-06-18T03:30:00.000Z'),
  isDraft: false,
  isConflicted: true,
  mergeable: 'CONFLICTING',
  isPassedAllCiJob: false,
  isCiStateSuccess: false,
  isResolvedAllReviewComments: false,
  isBranchOutOfDate: true,
  missingRequiredCheckNames: ['build', 'test'],
  reviewDecision: null,
  ciStatusAvailability: 'AVAILABLE',
};

const awaitingOwnerPullRequest: RelatedPullRequest = {
  url: CONSOLE_E2E_AWAITING_OWNER_PR_URL,
  branchName: 'i867-serve-committed-console-ui-bundle',
  createdAt: new Date('2026-06-17T23:41:08.000Z'),
  isDraft: false,
  isConflicted: true,
  mergeable: 'CONFLICTING',
  isPassedAllCiJob: false,
  isCiStateSuccess: false,
  isResolvedAllReviewComments: false,
  isBranchOutOfDate: true,
  missingRequiredCheckNames: ['build', 'test'],
  reviewDecision: null,
  ciStatusAvailability: 'AVAILABLE',
};

const awaitingOwnerPullRequestMergeReady: RelatedPullRequest = {
  ...awaitingOwnerPullRequest,
  isConflicted: false,
  mergeable: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
};

const inlineCommentPullRequestDetail: PullRequestDetail = {
  title: 'Add inline review comments on the related pull request diff',
  state: 'open',
  merged: false,
  isDraft: false,
  additions: 3,
  deletions: 1,
  changedFiles: 1,
  headRefName: 'feature/911-related-pr-inline-comments',
  baseRefName: 'main',
  author: 'HiromiShikata',
  files: [INLINE_COMMENT_PR_FILE],
};

const buildDeterministicCommentBody = (
  issueNumber: number,
  commentIndex: number,
): string => {
  let seed = `${issueNumber}:${commentIndex}`;
  return Array.from({ length: 28 }, () => {
    seed = createHash('sha256').update(seed).digest('base64url');
    return seed;
  }).join(' ');
};

type FixtureContentLoad = {
  imagesPerItem?: number;
  commentsPerItem?: number;
  slowCommentsIssueNumber?: number;
  slowCommentsCount?: number;
};

const buildFixtureImageMarkdown = (
  url: string,
  load: FixtureContentLoad | undefined,
): string[] =>
  Array.from(
    { length: load?.imagesPerItem ?? 0 },
    (_, index) =>
      `![fixture-${index}](https://github.com/user-attachments/assets/priority-${parseIssueOrPullNumberFromUrl(url)}-${index})`,
  );

const buildFixtureIssueBody = (
  url: string,
  itemBody: string | undefined,
  load: FixtureContentLoad | undefined,
): string => {
  const images = buildFixtureImageMarkdown(url, load);
  if (itemBody !== undefined) return itemBody;
  return [
    '## Console E2E fixture',
    '',
    'This body is served by the isolated E2E stub.',
    '',
    `See also ${CONSOLE_E2E_REFERENCE_LINK_URL} for the reference.`,
    '',
    '- [ ] Alpha',
    '- [x] Beta',
    '',
    ...Array.from(
      { length: 80 },
      (_, index) => `Description line ${index + 1} of the fixture body.`,
    ),
    '',
    ...CONSOLE_E2E_WIDE_NUMERIC_TABLE_LINES,
    '',
    ...CONSOLE_E2E_NARROW_TABLE_LINES,
    ...images,
  ].join('\n');
};

const buildFixtureComments = (
  url: string,
  load: FixtureContentLoad | undefined,
): IssueComment[] => {
  const issueNumber = parseIssueOrPullNumberFromUrl(url);
  const isSlowCommentsIssue = load?.slowCommentsIssueNumber === issueNumber;
  const hasRealisticCommentsPayload = load?.commentsPerItem !== undefined;
  const commentsPerItem = isSlowCommentsIssue
    ? (load?.slowCommentsCount ?? 1)
    : (load?.commentsPerItem ?? 1);
  const images = buildFixtureImageMarkdown(url, load);
  return Array.from({ length: commentsPerItem }, (_, index) => ({
    id: index + 1,
    author: 'HiromiShikata',
    body: [
      index === commentsPerItem - 1
        ? load === undefined
          ? 'Console E2E fixture comment.'
          : isSlowCommentsIssue || !hasRealisticCommentsPayload
            ? `Console E2E fixture comment ${issueNumber}.`
            : `${buildDeterministicCommentBody(issueNumber, index)}\nConsole E2E fixture comment ${issueNumber}.`
        : isSlowCommentsIssue || hasRealisticCommentsPayload
          ? buildDeterministicCommentBody(issueNumber, index)
          : `${'Console E2E fixture comment '.repeat(40)}${issueNumber}.`,
      ...(index === commentsPerItem - 1 ? images : []),
    ].join('\n'),
    createdAt: new Date('2026-06-17T06:12:40.000Z'),
  }));
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

type ConsoleE2eSyncFixture = {
  itemBody: string | undefined;
  load: FixtureContentLoad | undefined;
  resolveComments: ((url?: string) => Promise<IssueComment[]>) | undefined;
  commentsByUrl: Map<string, IssueComment[]>;
};

type ConsoleE2eSyncItem = {
  url: string;
  projectItemId: string;
  relatedOpenPullRequestUrls: string[];
  isPr: boolean;
};

const syncFixtureByDataDirectory = new Map<string, ConsoleE2eSyncFixture>();

const SYNC_LIST_TAB_NAMES = [...Object.keys(CONSOLE_E2E_TAB_ITEMS), 'stories'];

const SYNC_PROJECT_CODES = [CONSOLE_E2E_PJCODE, CONSOLE_E2E_SECOND_PJCODE];

const CONSOLE_E2E_SYNC_STARTUP_AT = '2026-06-18T01:22:09.000Z';

const readSyncLists = (
  consoleDataOutputDir: string,
  pjcode: string,
): Record<string, unknown> => {
  const lists: Record<string, unknown> = {};
  for (const tab of SYNC_LIST_TAB_NAMES) {
    const listPath = path.join(consoleDataOutputDir, pjcode, tab, 'list.json');
    if (fs.existsSync(listPath)) {
      lists[tab] = JSON.parse(fs.readFileSync(listPath, 'utf8'));
    }
  }
  return lists;
};

const listedSyncItems = (
  lists: Record<string, unknown>,
): ConsoleE2eSyncItem[] =>
  Object.values(lists).flatMap((list) => {
    if (!isRecord(list)) return [];
    const nestedItems = Array.isArray(list.stories)
      ? list.stories.flatMap((story: unknown) =>
          isRecord(story) && Array.isArray(story.items) ? story.items : [],
        )
      : [];
    const items: unknown[] = [
      ...(Array.isArray(list.items) ? list.items : []),
      ...nestedItems,
    ];
    return items.flatMap((item): ConsoleE2eSyncItem[] =>
      isRecord(item) &&
      typeof item.url === 'string' &&
      typeof item.projectItemId === 'string'
        ? [
            {
              url: item.url,
              projectItemId: item.projectItemId,
              isPr: item.isPr === true,
              relatedOpenPullRequestUrls: Array.isArray(
                item.relatedOpenPullRequestUrls,
              )
                ? item.relatedOpenPullRequestUrls.filter(
                    (related: unknown): related is string =>
                      typeof related === 'string',
                  )
                : [],
            },
          ]
        : [],
    );
  });

const buildSyncPullRequestInfo = (url: string): ConsoleSyncPullRequestInfo => {
  const statusSource =
    url === CONSOLE_E2E_AWAITING_OWNER_PR_URL
      ? awaitingOwnerPullRequest
      : url === CONSOLE_E2E_INLINE_COMMENT_PR_URL
        ? inlineCommentRelatedPullRequest
        : null;
  return {
    files: {
      files:
        url === CONSOLE_E2E_INLINE_COMMENT_PR_URL
          ? [inlineCommentPullRequestDetail.files[0]]
          : [],
    },
    commits: { commits: [] },
    status:
      statusSource === null
        ? { status: null }
        : {
            status: {
              isConflicted: statusSource.isConflicted,
              mergeableStatus: statusSource.mergeable,
              isPassedAllCiJob: statusSource.isPassedAllCiJob,
              isCiStateSuccess: statusSource.isCiStateSuccess,
              isBranchOutOfDate: statusSource.isBranchOutOfDate,
              missingRequiredCheckNames: statusSource.missingRequiredCheckNames,
            },
          },
  };
};

const latestListGeneratedAt = (
  lists: Record<string, unknown>,
  fallback: string,
): string => {
  const generatedAtMs = Object.values(lists).flatMap((list) =>
    isRecord(list) && typeof list.generatedAt === 'string'
      ? [new Date(list.generatedAt).getTime()]
      : [],
  );
  return generatedAtMs.length === 0
    ? fallback
    : new Date(Math.max(...generatedAtMs)).toISOString();
};

const isSyncFileConsistentWithLists = (
  syncPath: string,
  lists: Record<string, unknown>,
): boolean => {
  if (!fs.existsSync(syncPath)) return false;
  const stored: unknown = JSON.parse(fs.readFileSync(syncPath, 'utf8'));
  if (!isRecord(stored) || !isRecord(stored.lists)) return false;
  const storedLists = stored.lists;
  const tabs = Object.keys(lists);
  return (
    tabs.length === Object.keys(storedLists).length &&
    tabs.every(
      (tab) => JSON.stringify(storedLists[tab]) === JSON.stringify(lists[tab]),
    )
  );
};

const writeConsoleE2eSyncSnapshot = (
  consoleDataOutputDir: string,
  syncedAt: string,
  onlyWhenListsChanged: boolean,
): void => {
  const fixture = syncFixtureByDataDirectory.get(consoleDataOutputDir);
  if (fixture === undefined) {
    throw new Error(
      `console E2E sync fixture is not registered for ${consoleDataOutputDir}`,
    );
  }
  for (const pjcode of SYNC_PROJECT_CODES) {
    const lists = readSyncLists(consoleDataOutputDir, pjcode);
    const syncPath = path.join(consoleDataOutputDir, pjcode, 'sync.json');
    if (onlyWhenListsChanged && isSyncFileConsistentWithLists(syncPath, lists))
      continue;
    const items = listedSyncItems(lists);
    const issues: Record<
      string,
      {
        url: string;
        isPr: boolean;
        body: string;
        commentCount: number;
        lastCommentId: number | null;
        lastCommentUpdatedAt: string | null;
      }
    > = {};
    const commentsByUrl: Record<
      string,
      {
        comments: IssueComment[];
        commentCount: number;
        lastCommentId: number | null;
        lastCommentUpdatedAt: string | null;
        commentsComplete: boolean;
      }
    > = {};
    const pullRequestInfoByUrl: Record<string, ConsoleSyncPullRequestInfo> = {};
    for (const item of items) {
      const comments =
        fixture.commentsByUrl.get(item.url) ??
        buildFixtureComments(item.url, fixture.load);
      const lastComment = comments[comments.length - 1];
      const lastCommentUpdatedAt =
        lastComment === undefined ? null : lastComment.createdAt.toISOString();
      issues[item.url] = {
        url: item.url,
        isPr: item.isPr,
        body: buildFixtureIssueBody(item.url, fixture.itemBody, fixture.load),
        commentCount: comments.length,
        lastCommentId: lastComment === undefined ? null : lastComment.id,
        lastCommentUpdatedAt,
      };
      commentsByUrl[item.url] = {
        comments,
        commentCount: comments.length,
        lastCommentId: lastComment === undefined ? null : lastComment.id,
        lastCommentUpdatedAt,
        commentsComplete: true,
      };
      for (const pullRequestUrl of item.isPr
        ? [item.url, ...item.relatedOpenPullRequestUrls]
        : item.relatedOpenPullRequestUrls) {
        pullRequestInfoByUrl[pullRequestUrl] =
          buildSyncPullRequestInfo(pullRequestUrl);
      }
    }
    const previousSync = readPreviousSync(syncPath);
    const payload = buildConsoleSyncPayload({
      pjcode,
      syncedAt: latestListGeneratedAt(lists, syncedAt),
      previousRevision: previousSync.revision,
      previousDetails: previousSync.details,
      lists: { items: { items } },
      issues,
      commentsByUrl,
      pullRequestInfoByUrl,
    });
    fs.mkdirSync(path.dirname(syncPath), { recursive: true });
    const temporaryPath = `${syncPath}.tmp`;
    fs.writeFileSync(temporaryPath, JSON.stringify({ ...payload, lists }));
    fs.renameSync(temporaryPath, syncPath);
  }
};

export const refreshConsoleE2eSyncSnapshot = async (
  consoleDataOutputDir: string,
  syncedAt: string = CONSOLE_E2E_SYNC_STARTUP_AT,
): Promise<void> => {
  const fixture = syncFixtureByDataDirectory.get(consoleDataOutputDir);
  if (fixture === undefined) {
    throw new Error(
      `console E2E sync fixture is not registered for ${consoleDataOutputDir}`,
    );
  }
  const resolveComments = fixture.resolveComments;
  if (resolveComments !== undefined) {
    const urls = new Set([
      ...SYNC_PROJECT_CODES.flatMap((pjcode) =>
        listedSyncItems(readSyncLists(consoleDataOutputDir, pjcode)).map(
          (item) => item.url,
        ),
      ),
      ...Object.keys(CONSOLE_E2E_STORY_MOVE_TASK_TITLES).map(
        (issueNumber) =>
          `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${issueNumber}`,
      ),
    ]);
    for (const url of urls) {
      fixture.commentsByUrl.set(url, await resolveComments(url));
    }
  }
  writeConsoleE2eSyncSnapshot(consoleDataOutputDir, syncedAt, false);
};

const createStubIssueRepository = (
  reviewCommentCalls: ConsoleE2eReviewCommentCall[],
  requestChangesCalls: ConsoleE2eRequestChangesCall[],
  createIssueCalls: ConsoleE2eCreateIssueCall[],
  storyColorCalls: ConsoleE2eStoryColorCall[],
  commentCalls: ConsoleE2eCommentCall[],
  deleteAllCommentsCalls: ConsoleE2eDeleteAllCommentsCall[],
  closeIssueCalls: string[],
  setStoryCalls: ConsoleE2eSetStoryCall[],
  setAgentCalls: ConsoleE2eSetAgentCall[],
  renameIssueCalls: ConsoleE2eRenameIssueCall[],
  updateIssueBodyCalls: ConsoleE2eUpdateIssueBodyCall[],
  updateIssueCommentBodyCalls: ConsoleE2eUpdateIssueCommentBodyCall[],
  itemBody?: string,
  openedItemPriorityLoad?: {
    itemCount: number;
    commentDelayMs: number;
    bodyDelayMs: number;
    imagesPerItem: number;
    imageDelayMs?: number;
    backgroundTabItemCount?: number;
    commentsPerItem?: number;
    slowCommentsIssueNumber?: number;
    slowCommentsDelayMs?: number;
    slowCommentsCount?: number;
  },
): IssueRepository => ({
  getAllIssues: async (
    _projectId: Project['id'],
    _options?: { refresh: boolean },
  ): Promise<{ issues: Issue[]; project: Project; cacheUsed: boolean }> => ({
    issues: buildE2eIssues(),
    project: buildE2eProject(),
    cacheUsed: false,
  }),
  getProjectItemById: async (projectItemId: string) => {
    const issue = buildE2eIssues().find(
      ({ itemId }) => itemId === projectItemId,
    );
    return issue
      ? {
          itemId: projectItemId,
          projectId: buildE2eProject().id,
          url: issue.url,
          isPr: issue.isPr,
        }
      : null;
  },
  getLastIssuesFetchedAt: (): string => '2026-11-30T00:00:00.000Z',
  readCachedIssues: async (): Promise<{
    issues: Issue[];
    lastFetchedAt: string;
  } | null> => ({
    issues: buildE2eIssues(),
    lastFetchedAt: '2026-11-30T00:00:00.000Z',
  }),
  appendIssueToProjectCache: async (): Promise<void> => undefined,
  removeIssueFromProjectCache: async (): Promise<void> => undefined,
  getIssueByUrl: async (url: string): Promise<Issue | null> =>
    buildIssueForUrl(url),
  getIssueBodyByUrl: async (url: string): Promise<string | null> =>
    buildIssueForUrl(url)?.body ?? null,
  createNewIssue: async (
    org: string,
    repo: string,
    title: string,
    body: string,
    assignees: string[],
  ): Promise<number> => {
    createIssueCalls.push({ org, repo, title, body, assignees });
    return 9001;
  },
  searchIssue: () => notImplemented('searchIssue'),
  listIssuesCreatedSince: async () => [],
  updateIssue: async (issue): Promise<void> => {
    renameIssueCalls.push({ issueUrl: issue.url, newTitle: issue.title });
  },
  updateIssueBody: async (issue, newBody): Promise<void> => {
    updateIssueBodyCalls.push({
      issueUrl: `https://github.com/${issue.org}/${issue.repo}/issues/${issue.number}`,
      newBody,
    });
  },
  updateIssueTitle: async (issue, title): Promise<void> => {
    renameIssueCalls.push({ issueUrl: issue.url, newTitle: title });
  },
  updateIssueCommentBody: async (comment, newBody): Promise<void> => {
    updateIssueCommentBodyCalls.push({
      issueUrl: `https://github.com/${comment.org}/${comment.repo}`,
      commentId: comment.commentId,
      newBody,
    });
  },
  updateNextActionDate: async (): Promise<void> => undefined,
  updateNextActionHour: () => notImplemented('updateNextActionHour'),
  updateProjectTextField: () => notImplemented('updateProjectTextField'),
  updateStory: async (_project, issue, storyId): Promise<void> => {
    setStoryCalls.push({ issueUrl: issue.url, storyOptionId: storyId });
  },
  updateStatus: async (): Promise<void> => undefined,
  clearProjectField: () => notImplemented('clearProjectField'),
  replaceDependedIssueUrlField: () =>
    notImplemented('replaceDependedIssueUrlField'),
  createComment: () => notImplemented('createComment'),
  updateLabels: () => notImplemented('updateLabels'),
  removeLabel: () => notImplemented('removeLabel'),
  getOrCreateLabel: () => notImplemented('getOrCreateLabel'),
  updateAssigneeList: () => notImplemented('updateAssigneeList'),
  searchIssues: () => notImplemented('searchIssues'),
  isRepositoryArchived: () => notImplemented('isRepositoryArchived'),
  getIssueSummariesByLabelAndState: () =>
    notImplemented('getIssueSummariesByLabelAndState'),
  get: async (issueUrl: string): Promise<Issue | null> =>
    buildIssueForUrl(issueUrl),
  update: () => notImplemented('update'),
  findRelatedOpenPRs: async (url: string): Promise<RelatedPullRequest[]> =>
    url === CONSOLE_E2E_INLINE_COMMENT_ISSUE_URL
      ? [inlineCommentRelatedPullRequest]
      : [],
  findPullRequestsUpdatedSince: async () => [],
  findRelatedOpenPrUrls: async (): Promise<Map<string, string[]>> => new Map(),
  getOpenPullRequest: async (
    url: string,
  ): Promise<RelatedPullRequest | null> =>
    url === CONSOLE_E2E_AWAITING_OWNER_PR_URL ||
    url === CONSOLE_E2E_AUTO_ADVANCE_DESTINATION_PR_URL
      ? awaitingOwnerPullRequestMergeReady
      : null,
  getOpenPullRequestCiStatus: async (
    url: string,
  ): Promise<OpenPullRequestCiStatus | null> =>
    url === CONSOLE_E2E_AWAITING_OWNER_PR_URL
      ? {
          url: awaitingOwnerPullRequest.url,
          branchName: awaitingOwnerPullRequest.branchName,
          createdAt: awaitingOwnerPullRequest.createdAt.toISOString(),
          isDraft: awaitingOwnerPullRequest.isDraft,
          isConflicted: awaitingOwnerPullRequest.isConflicted,
          mergeable: awaitingOwnerPullRequest.mergeable,
          isPassedAllCiJob: awaitingOwnerPullRequest.isPassedAllCiJob,
          isCiStateSuccess: awaitingOwnerPullRequest.isCiStateSuccess,
          isBranchOutOfDate: awaitingOwnerPullRequest.isBranchOutOfDate,
          missingRequiredCheckNames:
            awaitingOwnerPullRequest.missingRequiredCheckNames,
        }
      : null,
  getOpenPullRequests: async (
    urls: string[],
  ): Promise<Map<string, RelatedPullRequest | null>> =>
    new Map(
      urls.map((url) => [
        url,
        url === CONSOLE_E2E_AWAITING_OWNER_PR_URL ||
        url === CONSOLE_E2E_AUTO_ADVANCE_DESTINATION_PR_URL
          ? awaitingOwnerPullRequest
          : null,
      ]),
    ),
  getPullRequestChangedFilePaths: async (): Promise<string[]> => [],
  getAuthenticatedUserLogin: async (): Promise<string> => 'test-user',
  approvePullRequest: async (): Promise<void> => undefined,
  mergePullRequest: async (): Promise<void> => undefined,
  requestChangesWithInlineComment: async (
    prUrl: string,
    changedFilePath: string | null,
    commentBody: string,
    inlineCommentLocation?: { line: number; side: string } | null,
  ): Promise<void> => {
    requestChangesCalls.push({
      url: prUrl,
      changedFilePath,
      body: commentBody,
      inlineCommentLocation: inlineCommentLocation ?? null,
    });
  },
  createPullRequestReviewComment: async (
    prUrl: string,
    filePath: string,
    line: number,
    side: string,
    commentBody: string,
  ): Promise<void> => {
    reviewCommentCalls.push({
      url: prUrl,
      path: filePath,
      line,
      side,
      body: commentBody,
    });
  },
  closePullRequest: async (): Promise<void> => undefined,
  closeIssueByUrl: async (url: string): Promise<void> => {
    closeIssueCalls.push(url);
  },
  reopenIssueByUrl: async (): Promise<void> => undefined,
  getLatestReopenedEventAt: async (): Promise<Date | null> => null,
  getIssueBodyEditHistory: () => notImplemented('getIssueBodyEditHistory'),
  deletePullRequestBranch: () => notImplemented('deletePullRequestBranch'),
  createCommentByUrl: async (
    url: string,
    body: string,
  ): Promise<IssueComment> => {
    commentCalls.push({ url, body });
    return {
      id: commentCalls.length,
      author: '',
      body,
      createdAt: new Date(0),
    };
  },
  getAllOpened: () => notImplemented('getAllOpened'),
  getStoryObjectMap: async (project): Promise<StoryObjectMap> => {
    const map: StoryObjectMap = new Map();
    for (const story of project.story?.stories ?? []) {
      map.set(story.id, {
        story,
        storyIssue: {
          nameWithOwner: 'example/example',
          number: 0,
          title: story.name,
          state: 'OPEN',
          status: null,
          story: null,
          nextActionDate: null,
          nextActionHour: null,
          estimationMinutes: null,
          dependedIssueUrls: [],
          completionDate50PercentConfidence: null,
          url: `https://github.com/example/example/issues/${story.id}`,
          assignees: [],
          labels: [],
          org: 'example',
          repo: 'example',
          body: '',
          itemId: '',
          isPr: false,
          isInProgress: false,
          isClosed: false,
          createdAt: new Date(0),
          author: '',
          closingIssueReferenceUrls: [],
          plainCrossRepoIssueReferenceUrls: [],
          agent: null,
          stateReason: null,
        },
        issues: [],
      });
    }
    return map;
  },
  addIssueToProject: async (): Promise<string> => '',
  removeIssueFromProject: async (): Promise<void> => undefined,
  updateStoryByProjectItemId: async (): Promise<void> => undefined,
  setDependedIssueUrl: () => notImplemented('setDependedIssueUrl'),
  getIssueOrPullRequestBody: async (url: string): Promise<string> => {
    if (openedItemPriorityLoad !== undefined) {
      await new Promise<void>((resolve) =>
        setTimeout(resolve, openedItemPriorityLoad?.bodyDelayMs ?? 0),
      );
    }
    return buildFixtureIssueBody(url, itemBody, openedItemPriorityLoad);
  },
  getIssueOrPullRequestComments: async (
    url?: string,
  ): Promise<IssueComment[]> => {
    const issueNumber = parseIssueOrPullNumberFromUrl(url ?? '');
    const isSlowCommentsIssue =
      openedItemPriorityLoad?.slowCommentsIssueNumber === issueNumber;
    if (openedItemPriorityLoad !== undefined) {
      await new Promise<void>((resolve) =>
        setTimeout(
          resolve,
          isSlowCommentsIssue
            ? (openedItemPriorityLoad.slowCommentsDelayMs ?? 0)
            : (openedItemPriorityLoad.commentDelayMs ?? 0),
        ),
      );
    }
    return buildFixtureComments(url ?? '', openedItemPriorityLoad);
  },
  getPullRequestDetail: async (
    url: string,
  ): Promise<PullRequestDetail | null> =>
    url === CONSOLE_E2E_INLINE_COMMENT_PR_URL
      ? inlineCommentPullRequestDetail
      : null,
  getIssueOrPullRequestCrossReferences: async (): Promise<
    IssueCrossReference[]
  > => [],
  getPullRequestCommits: async (): Promise<PullRequestCommit[]> => [],
  getIssueOrPullRequestState: async (
    url: string,
  ): Promise<{
    state: string;
    merged: boolean;
    isPullRequest: boolean;
    title: string;
    stateReason: string;
  }> => ({
    state: 'open',
    merged: false,
    isPullRequest: url.includes('/pull/'),
    title:
      url === CONSOLE_E2E_INLINE_COMMENT_PR_URL
        ? 'Add inline review comments on the related pull request diff'
        : buildIssueForUrl(url).title,
    stateReason: '',
  }),
  getPullRequestSummary: async (
    url: string,
  ): Promise<{
    title: string;
    body: string;
    additions: number;
    deletions: number;
    changedFiles: number;
  } | null> =>
    url === CONSOLE_E2E_INLINE_COMMENT_PR_URL
      ? {
          title: 'Add inline review comments on the related pull request diff',
          body: 'Wires the add-comment handler on the related pull request diff path.',
          additions: 3,
          deletions: 1,
          changedFiles: 1,
        }
      : null,
  setIssueAgentField: async (
    issueUrl: string,
    _project,
    agentOptionId: string,
  ): Promise<'applied'> => {
    setAgentCalls.push({ issueUrl, agentOptionId });
    return 'applied';
  },
  updateBranch: async (): Promise<boolean> => false,
  updateStoryOptionColor: async (
    _project,
    storyOptionId: string,
    newColor: string,
  ): Promise<void> => {
    storyColorCalls.push({ storyOptionId, newColor });
  },
  deleteAllCommentsByUrl: async (issueUrl: string): Promise<void> => {
    deleteAllCommentsCalls.push({ issueUrl });
  },
});

export type ConsoleE2eReorderStoryCall = {
  storyOptionIds: string[];
};

export type ConsoleE2eAddStoryCall = {
  storyName: string;
};

export type ConsoleE2eDeleteStoryCall = {
  storyOptionId: string;
};

export type ConsoleE2eRenameStoryCall = {
  storyOptionId: string;
  newName: string;
};

export type ConsoleE2eSetStoryCall = {
  issueUrl: string;
  storyOptionId: string;
};

export type ConsoleE2eSetAgentCall = {
  issueUrl: string;
  agentOptionId: string;
};

export type ConsoleE2eUploadAttachmentCall = {
  fileName: string;
  content: Buffer;
};

export type ConsoleE2eUploadAttachmentRequest = {
  files: ConsoleE2eUploadAttachmentCall[];
};

export type ConsoleE2eHarness = {
  baseUrl: string;
  appUrl: string;
  appRootUrl: string;
  consoleDataOutputDir: string;
  reviewCommentCalls: ConsoleE2eReviewCommentCall[];
  requestChangesCalls: ConsoleE2eRequestChangesCall[];
  createIssueCalls: ConsoleE2eCreateIssueCall[];
  commentCalls: ConsoleE2eCommentCall[];
  reorderStoryCalls: ConsoleE2eReorderStoryCall[];
  addStoryCalls: ConsoleE2eAddStoryCall[];
  deleteStoryCalls: ConsoleE2eDeleteStoryCall[];
  renameStoryCalls: ConsoleE2eRenameStoryCall[];
  setStoryCalls: ConsoleE2eSetStoryCall[];
  setAgentCalls: ConsoleE2eSetAgentCall[];
  uploadAttachmentCalls: ConsoleE2eUploadAttachmentCall[];
  uploadAttachmentRequestCalls: ConsoleE2eUploadAttachmentRequest[];
  closeIssueCalls: string[];
  storyColorCalls: ConsoleE2eStoryColorCall[];
  deleteAllCommentsCalls: ConsoleE2eDeleteAllCommentsCall[];
  renameIssueCalls: ConsoleE2eRenameIssueCall[];
  updateIssueBodyCalls: ConsoleE2eUpdateIssueBodyCall[];
  updateIssueCommentBodyCalls: ConsoleE2eUpdateIssueCommentBodyCall[];
  setProjectTimer: (durationSeconds: number) => void;
  expireProjectTimer: () => void;
  clearProjectTimer: () => void;
  releaseUploadAttachment: () => void;
  stop: () => Promise<void>;
};

export const startConsoleE2eHarness = async (options?: {
  itemBody?: string;
  fleetTaskCreateUrl?: string | null;
  mergePullRequest?: () => Promise<void>;
  getIssueOrPullRequestComments?: (url?: string) => Promise<IssueComment[]>;
  openedItemPriorityLoad?: {
    itemCount: number;
    commentDelayMs: number;
    bodyDelayMs: number;
    imagesPerItem: number;
    imageDelayMs?: number;
    backgroundTabItemCount?: number;
    commentsPerItem?: number;
    slowCommentsIssueNumber?: number;
    slowCommentsDelayMs?: number;
    slowCommentsCount?: number;
  };
  createNewIssueError?: Error;
  uploadAttachmentFailure?: {
    fileName: string;
    error: string;
    permanent?: boolean;
    rateLimited?: boolean;
    retryNotBeforeEpochMs?: number;
  };
  uploadAttachmentFailures?: {
    fileName: string;
    error: string;
    permanent: boolean;
    rateLimited?: boolean;
    retryNotBeforeEpochMs?: number;
  }[];
  holdUploadAttachment?: boolean;
  secondProjectAwaitingOwnerItemTitle?: string;
}): Promise<ConsoleE2eHarness> => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'console-e2e-'));
  const consoleDataOutputDir = path.join(tmpRoot, 'data');
  writeFixtureData(consoleDataOutputDir);
  const openedItemPriorityLoad = options?.openedItemPriorityLoad;
  if (openedItemPriorityLoad !== undefined) {
    const priorityItems = Array.from(
      { length: openedItemPriorityLoad.itemCount },
      (_, index) =>
        issueItem(
          4000 + index,
          `Priority issue ${index + 1}`,
          `PRI${String(index).padStart(5, '0')}`,
          'TDPM Console port',
          '2026-06-18T04:00:00.000Z',
        ),
    );
    fs.writeFileSync(
      path.join(consoleDataOutputDir, CONSOLE_E2E_PJCODE, 'prs', 'list.json'),
      JSON.stringify(buildSnapshot(priorityItems, AGENT_OPTIONS, [])),
    );
  }
  if (openedItemPriorityLoad?.backgroundTabItemCount !== undefined) {
    const backgroundItems = Array.from(
      { length: openedItemPriorityLoad.backgroundTabItemCount },
      (_, index) =>
        issueItem(
          6000 + index,
          `Background issue ${index + 1}`,
          `BGD${String(index).padStart(5, '0')}`,
          'TDPM Console port',
          '2026-06-18T03:00:00.000Z',
        ),
    );
    fs.writeFileSync(
      path.join(
        consoleDataOutputDir,
        CONSOLE_E2E_PJCODE,
        'failed-preparation',
        'list.json',
      ),
      JSON.stringify(buildSnapshot(backgroundItems, [], [])),
    );
  }
  const secondProjectAwaitingOwnerItemTitle =
    options?.secondProjectAwaitingOwnerItemTitle;
  if (secondProjectAwaitingOwnerItemTitle !== undefined) {
    fs.writeFileSync(
      path.join(
        consoleDataOutputDir,
        CONSOLE_E2E_SECOND_PJCODE,
        'prs',
        'list.json',
      ),
      JSON.stringify(
        buildSnapshot(
          [
            pullRequestItem(
              5001,
              secondProjectAwaitingOwnerItemTitle,
              'SECOND0001',
              'TDPM Console port',
              '2026-06-18T05:00:00.000Z',
            ),
          ],
          AGENT_OPTIONS,
          [],
        ),
      ),
    );
  }
  // Production keeps a per-project config file that names the manager the
  // console lists are written for; a story write rebuilds them from it.
  syncFixtureByDataDirectory.set(consoleDataOutputDir, {
    itemBody: options?.itemBody,
    load: openedItemPriorityLoad,
    resolveComments: options?.getIssueOrPullRequestComments,
    commentsByUrl: new Map(),
  });
  await refreshConsoleE2eSyncSnapshot(consoleDataOutputDir);
  const consoleProjectConfigDirectory = path.join(tmpRoot, 'config');
  fs.mkdirSync(consoleProjectConfigDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(
      consoleProjectConfigDirectory,
      `${CONSOLE_E2E_PJCODE}.config.yaml`,
    ),
    `manager: ${CONSOLE_E2E_MANAGER}\n`,
  );
  const dashboardDataDir = path.join(tmpRoot, 'dashboard');
  const dashboardProjectsDirectory = path.join(dashboardDataDir, 'projects');
  fs.mkdirSync(dashboardProjectsDirectory, { recursive: true });
  fs.writeFileSync(
    path.join(dashboardProjectsDirectory, `${CONSOLE_E2E_SECOND_PJCODE}.json`),
    JSON.stringify({
      todo: 0,
      qc: 0,
      fail: 0,
      pr: 0,
      ws: 0,
      dep: 0,
      blocker: 0,
      consoleTodoByHumanCount:
        secondProjectAwaitingOwnerItemTitle === undefined ? 1 : 0,
      consoleAwaitingOwnerCount:
        secondProjectAwaitingOwnerItemTitle === undefined ? 0 : 1,
    }),
  );
  fs.writeFileSync(
    path.join(dashboardProjectsDirectory, `${CONSOLE_E2E_PJCODE}.json`),
    JSON.stringify({
      todo: 0,
      qc: 0,
      fail: 0,
      pr: 0,
      ws: 0,
      dep: 0,
      blocker: 0,
      consoleTodoByHumanCount: 0,
      consoleAwaitingOwnerCount: 0,
    }),
  );

  const uiDistDir = path.resolve(__dirname, '..', '..', 'ui-dist');

  const project = buildE2eProject();
  const resolveProject = async (
    pjcode: string,
  ): Promise<ConsoleProjectBinding | null> =>
    pjcode === CONSOLE_E2E_PJCODE || pjcode === CONSOLE_E2E_SECOND_PJCODE
      ? { pjcode, project }
      : null;
  const isPjcodeConfigured = (pjcode: string): boolean =>
    pjcode === CONSOLE_E2E_PJCODE || pjcode === CONSOLE_E2E_SECOND_PJCODE;

  const reviewCommentCalls: ConsoleE2eReviewCommentCall[] = [];
  const requestChangesCalls: ConsoleE2eRequestChangesCall[] = [];
  const createIssueCalls: ConsoleE2eCreateIssueCall[] = [];
  const commentCalls: ConsoleE2eCommentCall[] = [];
  const reorderStoryCalls: ConsoleE2eReorderStoryCall[] = [];
  const addStoryCalls: ConsoleE2eAddStoryCall[] = [];
  const deleteStoryCalls: ConsoleE2eDeleteStoryCall[] = [];
  const renameStoryCalls: ConsoleE2eRenameStoryCall[] = [];
  const closeIssueCalls: string[] = [];
  const storyColorCalls: ConsoleE2eStoryColorCall[] = [];
  const deleteAllCommentsCalls: ConsoleE2eDeleteAllCommentsCall[] = [];
  const renameIssueCalls: ConsoleE2eRenameIssueCall[] = [];
  const updateIssueBodyCalls: ConsoleE2eUpdateIssueBodyCall[] = [];
  const updateIssueCommentBodyCalls: ConsoleE2eUpdateIssueCommentBodyCall[] =
    [];
  const setStoryCalls: ConsoleE2eSetStoryCall[] = [];
  const setAgentCalls: ConsoleE2eSetAgentCall[] = [];
  const uploadAttachmentCalls: ConsoleE2eUploadAttachmentCall[] = [];
  const uploadAttachmentRequestCalls: ConsoleE2eUploadAttachmentRequest[] = [];
  let releaseUploadAttachment: () => void = () => undefined;
  const uploadAttachmentRelease = options?.holdUploadAttachment
    ? new Promise<void>((resolve) => {
        releaseUploadAttachment = resolve;
      })
    : null;

  const server = await startWebServer({
    accessToken: CONSOLE_E2E_TOKEN,
    isRepositoryConfigured: () => true,
    createdIssueListingDelaysMs: [],
    uiDistDir,
    consoleDataOutputDir,
    dashboardProjectConfigDirectory: consoleProjectConfigDirectory,
    issueAttachmentRepository: {
      uploadAttachment: async (
        request,
      ): Promise<string | IssueAttachmentUploadResult[]> => {
        const files =
          'files' in request
            ? request.files
            : [{ fileName: request.fileName, content: request.content }];
        const recordedFiles = files.map((file) => ({
          fileName: file.fileName,
          content: Buffer.from(file.content),
        }));
        uploadAttachmentRequestCalls.push({ files: recordedFiles });
        for (const file of files) {
          uploadAttachmentCalls.push({
            fileName: file.fileName,
            content: Buffer.from(file.content),
          });
        }
        await uploadAttachmentRelease;
        const configuredFailures = [
          ...(options?.uploadAttachmentFailure === undefined
            ? []
            : [options.uploadAttachmentFailure]),
          ...(options?.uploadAttachmentFailures ?? []),
        ];
        const uploaded = files.map((file) => {
          const failure = configuredFailures.find(
            (configured) => configured.fileName === file.fileName,
          );
          return failure === undefined
            ? {
                fileName: file.fileName,
                status: 'uploaded' as const,
                markdown: `![${file.fileName}](https://example.com/${file.fileName})`,
              }
            : {
                fileName: file.fileName,
                status: 'failed' as const,
                error: failure.error,
                permanent: failure.permanent === true,
                ...(failure.rateLimited === undefined
                  ? {}
                  : { rateLimited: failure.rateLimited }),
                ...(failure.retryNotBeforeEpochMs === undefined
                  ? {}
                  : { retryNotBeforeEpochMs: failure.retryNotBeforeEpochMs }),
              };
        });
        return 'files' in request
          ? uploaded
          : uploaded[0].status === 'uploaded'
            ? uploaded[0].markdown
            : '';
      },
    },
    imageFetcher:
      openedItemPriorityLoad === undefined
        ? undefined
        : async (_url: string, _headers: Record<string, string>) => {
            await new Promise<void>((resolve) =>
              setTimeout(resolve, openedItemPriorityLoad.imageDelayMs ?? 800),
            );
            return {
              status: 200,
              contentType: 'image/png',
              body: Buffer.concat([
                ONE_PIXEL_PNG,
                Buffer.alloc(200 * 1024 - ONE_PIXEL_PNG.length),
              ]),
            };
          },
    resolveGithubToken:
      openedItemPriorityLoad === undefined ? undefined : () => 'e2e-token',
    issueRepository: {
      ...createStubIssueRepository(
        reviewCommentCalls,
        requestChangesCalls,
        createIssueCalls,
        storyColorCalls,
        commentCalls,
        deleteAllCommentsCalls,
        closeIssueCalls,
        setStoryCalls,
        setAgentCalls,
        renameIssueCalls,
        updateIssueBodyCalls,
        updateIssueCommentBodyCalls,
        options?.itemBody,
        openedItemPriorityLoad,
      ),
      ...(options?.mergePullRequest !== undefined
        ? { mergePullRequest: options.mergePullRequest }
        : {}),
      ...(options?.getIssueOrPullRequestComments !== undefined
        ? {
            getIssueOrPullRequestComments:
              options.getIssueOrPullRequestComments,
          }
        : {}),
      ...(options?.createNewIssueError !== undefined
        ? {
            createNewIssue: async (): Promise<never> => {
              throw options.createNewIssueError;
            },
          }
        : {}),
    },
    resolveProjectRepository: (_projectUrl) => ({
      getProject: async (_projectId) => project,
      updateStoryList: async (_updatedProject, stories) => {
        const currentStories = project.story?.stories ?? [];
        const currentCount = currentStories.length;
        if (stories.length > currentCount) {
          const newStory = stories.find((s) => s.id === null);
          if (newStory !== undefined) {
            addStoryCalls.push({ storyName: newStory.name });
          }
        } else if (stories.length < currentCount) {
          const deleted = currentStories.find(
            (s) => !stories.some((ns) => ns.id === s.id),
          );
          if (deleted !== undefined && deleted.id !== null) {
            deleteStoryCalls.push({ storyOptionId: deleted.id });
          }
        } else {
          const isRename =
            stories.every((s, i) => s.id === currentStories[i]?.id) &&
            stories.some((s, i) => s.name !== currentStories[i]?.name);
          if (isRename) {
            const changed = stories.find(
              (s, i) => s.name !== currentStories[i]?.name,
            );
            if (changed !== undefined && changed.id !== null) {
              renameStoryCalls.push({
                storyOptionId: changed.id,
                newName: changed.name,
              });
            }
          } else {
            reorderStoryCalls.push({
              storyOptionIds: stories
                .map((s) => s.id)
                .filter((id): id is string => id !== null),
            });
          }
        }
        const result = stories as FieldOption[];
        if (project.story !== null) {
          project.story.stories = result;
        }
        return result;
      },
    }),
    resolveProject,
    isPjcodeConfigured,
    issueTitleStateCache: new IssueTitleStateCache(),
    pullRequestStatusCache: new PullRequestStatusCache(),
    inTmuxDataDir: null,
    dashboardDir: null,
    dashboardDataDir,
    dashboardProjectNames: [CONSOLE_E2E_PJCODE, CONSOLE_E2E_SECOND_PJCODE],
    fleetTaskCreateUrl: options?.fleetTaskCreateUrl ?? null,
    port: 0,
  });

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await stopWebServer(server);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    throw new Error('console E2E server is not listening on a TCP port');
  }
  const serverRequestListeners = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (request, response) => {
    if (
      request.method === 'GET' &&
      /^\/projects\/[^/]+\/sync\.json(\?|$)/.test(request.url ?? '')
    ) {
      writeConsoleE2eSyncSnapshot(
        consoleDataOutputDir,
        CONSOLE_E2E_SYNC_STARTUP_AT,
        true,
      );
    }
    for (const listener of serverRequestListeners) {
      listener.call(server, request, response);
    }
  });
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const appUrl = `${baseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs?k=${CONSOLE_E2E_TOKEN}`;
  const appRootUrl = `${baseUrl}/projects/${CONSOLE_E2E_PJCODE}?k=${CONSOLE_E2E_TOKEN}`;

  return {
    baseUrl,
    appUrl,
    appRootUrl,
    consoleDataOutputDir,
    reviewCommentCalls,
    requestChangesCalls,
    createIssueCalls,
    commentCalls,
    reorderStoryCalls,
    addStoryCalls,
    deleteStoryCalls,
    renameStoryCalls,
    setStoryCalls,
    setAgentCalls,
    uploadAttachmentCalls,
    uploadAttachmentRequestCalls,
    closeIssueCalls,
    storyColorCalls,
    deleteAllCommentsCalls,
    renameIssueCalls,
    updateIssueBodyCalls,
    updateIssueCommentBodyCalls,
    setProjectTimer: (durationSeconds: number): void => {
      writeProjectTimer(consoleDataOutputDir, CONSOLE_E2E_PJCODE, {
        startedAt: new Date().toISOString(),
        durationSeconds,
      });
    },
    expireProjectTimer: (): void => {
      writeProjectTimer(consoleDataOutputDir, CONSOLE_E2E_PJCODE, {
        startedAt: new Date(Date.now() - 5000).toISOString(),
        durationSeconds: 1,
      });
    },
    clearProjectTimer: (): void => {
      deleteProjectTimer(consoleDataOutputDir, CONSOLE_E2E_PJCODE);
    },
    releaseUploadAttachment,
    stop: async (): Promise<void> => {
      syncFixtureByDataDirectory.delete(consoleDataOutputDir);
      await stopWebServer(server);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
};
