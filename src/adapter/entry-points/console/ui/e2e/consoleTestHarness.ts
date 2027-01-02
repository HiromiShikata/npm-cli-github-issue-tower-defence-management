import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import realFs, * as fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { request as createHttpRequest, createServer } from 'node:http';
import { connect, createServer as createTcpServer } from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import type { Duplex } from 'node:stream';
import { Readable } from 'node:stream';
import type { Issue } from '../../../../../domain/entities/Issue';
import type {
  FieldOption,
  Project,
} from '../../../../../domain/entities/Project';
import type { StoryObjectMap } from '../../../../../domain/entities/StoryObjectMap';
import type {
  IssueAttachmentRepository,
  IssueAttachmentUploadResult,
} from '../../../../../domain/usecases/adapter-interfaces/IssueAttachmentRepository';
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
import { RECENT_COMMENT_BODIES_COUNT } from '../../../../repositories/issue/GraphqlProjectItemRepository';
import { ConsoleAttachmentOutbox } from '../../consoleAttachmentOutbox';
import { summarizeLastCommentBodies } from '../../consoleExecutiveSummary';
import type { ConsoleProjectBinding } from '../../consoleOperationApi';
import {
  deleteProjectTimer,
  writeProjectTimer,
} from '../../consoleProjectTimerStore';
import {
  IssueTitleStateCache,
  PullRequestStatusCache,
} from '../../consoleReadApi';
import { prepareStaticAssetCompression } from '../../staticAssetDelivery';
import type { ConsoleWebPushOptions } from '../../webPush/consoleWebPushOptions';
import { startWebServer, stopWebServer } from '../../webServer';

export const CONSOLE_E2E_PJCODE = 'acme';
export const CONSOLE_E2E_MANAGER = 'e2e-manager';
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

export type ConsoleE2eCommentSyncOptions = {
  itemUrl: string;
  initialComments?: IssueComment[];
};

export type ConsoleFixtureListItem = {
  number: number;
  executiveSummary?: string | null;
  title: string;
  url: string;
  repo: string;
  nameWithOwner: string;
  projectItemId: string;
  itemId: string;
  isPr: boolean;
  story: string;
  status: string | null;
  isClosed: boolean;
  agent: string | null;
  nextActionDate: string | null;
  nextActionHour: number | null;
  dependedIssueUrls: string[];
  labels: string[];
  createdAt: string;
  relatedOpenPullRequestUrls: string[];
  updatedAt?: string | null;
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
export const CONSOLE_E2E_RELATED_BODY_ISSUE_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/issues/915`;
export const CONSOLE_E2E_RELATED_BODY_PR_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/pull/916`;
export const CONSOLE_E2E_RELATED_BODY_IMAGE_URL =
  'https://github.com/user-attachments/assets/related-pr-body-image-1';
export const CONSOLE_E2E_RELATED_BODY_ALT_CODE_IMAGE_URL =
  'https://github.com/user-attachments/assets/related-pr-body-alt-code-image-1';
export const CONSOLE_E2E_REFERENCE_LINK_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/issues/845`;
export const CONSOLE_E2E_COMMENT_SYNC_ITEM_URL = `https://github.com/${REPO_NAME_WITH_OWNER}/issues/869`;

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
  isClosed: false,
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
  isClosed: false,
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

export const CONSOLE_E2E_OFFLINE_FIRST_LAST_TAB_SUMMARY =
  'The final tab row keeps this complete executive summary visible after it is brought into the viewport, including the operational context, the verification result, and the next action for the assigned engineer.';
export const CONSOLE_E2E_OFFLINE_FIRST_LAST_QUEUED_SUMMARY =
  'The final queued row keeps this complete executive summary visible after it is brought into the viewport, including the dependency decision, the rollout evidence, and the next action for the assigned engineer.';

const buildOfflineFirstListItems = (
  items: ConsoleFixtureListItem[],
  lastSummary: string,
): ConsoleFixtureListItem[] => {
  const firstItem = items[0];
  const lastItem = items[1];
  if (firstItem === undefined || lastItem === undefined) {
    throw new Error('Offline-first list fixtures require two source items');
  }
  const fillerItems = Array.from({ length: 6 }, (_, index) => ({
    ...firstItem,
    number: 9800 + index,
    title: `Review the offline-first list rendering checkpoint ${index + 1}`,
    url: `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${9800 + index}`,
    projectItemId: `PVTI_lADOABCD1234zgOFFLINE${index}`,
    itemId: `PVTI_lADOABCD1234zgOFFLINE${index}`,
    executiveSummary:
      'This long executive summary keeps the list row representative of production content while it is outside the phone viewport, covering the observed behavior, the evidence collected, and the follow-up action.',
  }));
  return [
    {
      ...firstItem,
      executiveSummary:
        'This long executive summary keeps the first list row representative of production content, covering the observed behavior, the evidence collected, and the follow-up action.',
    },
    ...fillerItems,
    { ...lastItem, executiveSummary: lastSummary },
  ];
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
      items: [],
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

export const CONSOLE_E2E_STORIES_ONLY_ITEM: ConsoleFixtureListItem = {
  ...issueItem(
    932,
    'Offline detail fixture task',
    'OFFLINE00932',
    'TDPM Console port',
    '2026-06-18T04:30:00.000Z',
  ),
  status: 'Todo by human',
};

const buildOfflineNeverOpenedStoriesSnapshot = (
  doneFillerCount: number,
  iceboxFillerCount: number,
): Record<string, unknown> => ({
  ...CONSOLE_E2E_STORIES_SNAPSHOT,
  statusOptions: [
    ...STATUS_OPTIONS,
    { id: 'done0001', name: 'Done', color: 'GRAY' },
    { id: 'icebox01', name: 'Icebox', color: 'GRAY' },
  ],
  stories: CONSOLE_E2E_STORIES_SNAPSHOT.stories.map((story) =>
    story.storyName === 'TDPM Console port'
      ? {
          ...story,
          items: [
            ...Array.from({ length: doneFillerCount }, (_, index) => ({
              ...issueItem(
                9400 + index,
                `Closed detail filler ${index + 1}`,
                `CLOSED${String(index).padStart(4, '0')}`,
                story.storyName,
                '2026-06-18T04:20:00.000Z',
              ),
              status: 'Done',
              isClosed: true,
            })),
            ...Array.from({ length: iceboxFillerCount }, (_, index) => ({
              ...issueItem(
                9500 + index,
                `Icebox detail filler ${index + 1}`,
                `ICEBOX${String(index).padStart(4, '0')}`,
                story.storyName,
                '2026-06-18T04:10:00.000Z',
              ),
              status: 'Icebox',
            })),
            CONSOLE_E2E_STORIES_ONLY_ITEM,
          ],
          openItemCount: 1,
        }
      : story,
  ),
});

export type ConsoleE2eProductionScaleTaskDetailOptions = {
  openItemCount: number;
  iceboxItemCount: number;
  doneItemCount: number;
  storyCount: number;
  imagesPerItem: number;
  videosPerItem?: number;
  bodyDelayMs: number;
  commentDelayMs: number;
  imageDelayMs: number;
  imageBytes: number;
  bodyBytes?: number;
  commentBytes?: number;
};

const productionScaleStoryName = (index: number): string =>
  `Production scale story ${index + 1}`;

const productionScaleSuffix = (prefix: string, index: number): string =>
  `${prefix}${String(index).padStart(5, '0')}`;

const productionScaleTasks = (
  options: ConsoleE2eProductionScaleTaskDetailOptions,
): ConsoleFixtureListItem[] => {
  const storyNameAt = (index: number): string =>
    productionScaleStoryName(index % options.storyCount);
  const createdAt = '2026-06-18T04:00:00.000Z';
  const open = Array.from({ length: options.openItemCount }, (_, index) => ({
    ...issueItem(
      20000 + index,
      `Production open task ${index + 1}`,
      productionScaleSuffix('OPN', index),
      storyNameAt(index),
      createdAt,
    ),
    status: 'Todo by human',
  }));
  const icebox = Array.from(
    { length: options.iceboxItemCount },
    (_, index) => ({
      ...issueItem(
        30000 + index,
        `Production icebox task ${index + 1}`,
        productionScaleSuffix('ICE', index),
        storyNameAt(index),
        createdAt,
      ),
      status: 'Icebox',
    }),
  );
  const done = Array.from({ length: options.doneItemCount }, (_, index) => ({
    ...issueItem(
      40000 + index,
      `Production done task ${index + 1}`,
      productionScaleSuffix('DON', index),
      storyNameAt(index),
      createdAt,
    ),
    status: 'Done',
    isClosed: true,
  }));
  const storyIssues = Array.from(
    { length: options.storyCount },
    (_, index) => ({
      ...issueItem(
        50000 + index,
        productionScaleStoryName(index),
        productionScaleSuffix('STY', index),
        productionScaleStoryName(index),
        createdAt,
      ),
      status: 'Todo by human',
    }),
  );
  return [...open, ...icebox, ...done, ...storyIssues];
};

export const getConsoleE2eProductionScaleTaskUrls = (
  options: ConsoleE2eProductionScaleTaskDetailOptions,
): string[] => productionScaleTasks(options).map((item) => item.url);

export const getConsoleE2eProductionScaleTaskDetails = (
  options: ConsoleE2eProductionScaleTaskDetailOptions,
): ConsoleFixtureListItem[] => productionScaleTasks(options);

const consoleE2eTaskSignature = (item: ConsoleFixtureListItem): string => {
  const itemRecord = item as unknown as Record<string, unknown>;
  const values = [
    item.number,
    item.title,
    item.status,
    item.story,
    item.agent,
    item.nextActionDate,
    item.nextActionHour,
    item.labels,
    item.isClosed,
    itemRecord.bodyDigest,
    itemRecord.commentCount,
    itemRecord.lastCommentId,
    itemRecord.lastCommentUpdatedAt,
    item.relatedOpenPullRequestUrls,
    item.dependedIssueUrls,
    item.isPr,
  ];
  const text = JSON.stringify(values);
  let hash = 5381;
  for (let index = 0; index < text.length; index += 1)
    hash = ((hash << 5) + hash + text.charCodeAt(index)) >>> 0;
  return `fields:${hash.toString(36)}:${text.length}`;
};

export const getConsoleE2eProductionScaleTaskSignatures = (
  options: ConsoleE2eProductionScaleTaskDetailOptions,
): Array<{ url: string; signature: string }> =>
  productionScaleTasks(options).map((item) => ({
    url: item.url,
    signature: consoleE2eTaskSignature(item),
  }));

export const getConsoleE2eProductionScaleStoredDetails = (
  options: ConsoleE2eProductionScaleTaskDetailOptions,
): Array<{ url: string; signature: string; body: string }> =>
  productionScaleTasks(options).map((item) => ({
    url: item.url,
    signature: consoleE2eTaskSignature(item),
    body: buildProductionScaleMarkdown(
      item.number,
      Array.from(
        { length: options.imagesPerItem },
        (_, index) =>
          `https://github.com/user-attachments/assets/priority-${item.number}-${index}`,
      ),
      options.bodyBytes ?? 0,
    ),
  }));

export const seedConsoleE2eStoredDetails = async (
  page: import('@playwright/test').Page,
  taskDetails: Array<{ url: string; signature: string; body?: string }>,
  imageUrls: string[],
  imageBytes: number,
): Promise<void> => {
  await page.evaluate(
    async ({ details, imageSources, imageSize, repository, boardPinGroup }) => {
      const apiCache = await caches.open('console-api-v1');
      const imageCache = await caches.open('console-image-v1');
      const json = (payload: unknown): Response =>
        new Response(JSON.stringify(payload), {
          headers: { 'Content-Type': 'application/json' },
        });
      await Promise.all(
        details.flatMap(({ url, body }) => {
          const query = `?url=${encodeURIComponent(url)}`;
          const issueNumber = url.slice(url.lastIndexOf('/') + 1);
          return [
            apiCache.put(`/api/itembody${query}`, json({ body: body ?? '' })),
            apiCache.put(
              `/api/comments${query}`,
              json({
                comments: [
                  {
                    id: 1,
                    author: 'HiromiShikata',
                    body: `Console E2E fixture comment ${issueNumber}.`,
                    createdAt: '2026-06-17T06:12:40.000Z',
                  },
                ],
              }),
            ),
            apiCache.put(
              `/api/issuetitle${query}`,
              json({
                state: 'open',
                merged: false,
                isPullRequest: false,
                title: 'Console E2E fixture issue',
                stateReason: '',
              }),
            ),
          ];
        }),
      );
      const pinCache = await caches.open('console-image-pins-v1');
      await Promise.all(
        imageSources.flatMap((imageUrl) => {
          const imageKey = `/api/img?url=${encodeURIComponent(imageUrl)}&repo=${encodeURIComponent(repository)}`;
          return [
            imageCache.put(
              imageKey,
              new Response(new Uint8Array(imageSize), {
                headers: { 'Content-Type': 'image/png' },
              }),
            ),
            pinCache.put(
              `${imageKey}&pinClient=${encodeURIComponent(boardPinGroup)}`,
              new Response(null),
            ),
          ];
        }),
      );
      localStorage.setItem(
        'console-item-detail-signatures',
        JSON.stringify(
          Object.fromEntries(
            details.flatMap(({ url, signature }) => [
              [url, signature],
              [`essentials:${url}`, signature],
            ]),
          ),
        ),
      );
    },
    {
      details: taskDetails,
      imageSources: imageUrls,
      imageSize: imageBytes,
      repository: CONSOLE_E2E_REPO_NAME_WITH_OWNER,
      boardPinGroup: `board:${CONSOLE_E2E_PJCODE}`,
    },
  );
};

const buildProductionScaleStoriesSnapshot = (
  options: ConsoleE2eProductionScaleTaskDetailOptions,
): Record<string, unknown> => {
  const tasks = productionScaleTasks(options);
  return {
    ...CONSOLE_E2E_STORIES_SNAPSHOT,
    statusOptions: [
      ...STATUS_OPTIONS,
      { id: 'done0001', name: 'Done', color: 'GRAY' },
      { id: 'icebox01', name: 'Icebox', color: 'GRAY' },
    ],
    stories: Array.from({ length: options.storyCount }, (_, index) => {
      const storyName = productionScaleStoryName(index);
      const items = tasks.filter((item) => item.story === storyName);
      return {
        storyName,
        storyOptionId: `prodscale${String(index).padStart(3, '0')}`,
        color: 'BLUE',
        openItemCount: items.filter(
          (item) => item.status !== 'Icebox' && item.isClosed !== true,
        ).length,
        storyViewUrl: `https://github.com/orgs/HiromiShikata/projects/6/views/1?sliceBy%5Bvalue%5D=${encodeURIComponent(storyName)}`,
        items,
      };
    }),
  };
};

const QUEUED_STORY_ORDER = [
  'TDPM Console port',
  'regular / workflow improvement',
];

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

export type ConsoleE2eOfflineNeverOpenedTaskDetailOptions = {
  doneFillerCount: number;
  iceboxFillerCount?: number;
};

export const getConsoleE2eOfflineNeverOpenedTaskUrls = ({
  doneFillerCount,
  iceboxFillerCount = 0,
}: ConsoleE2eOfflineNeverOpenedTaskDetailOptions): string[] => [
  CONSOLE_E2E_STORIES_ONLY_ITEM.url,
  ...Array.from(
    { length: doneFillerCount },
    (_, index) =>
      `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${9400 + index}`,
  ),
  ...Array.from(
    { length: iceboxFillerCount },
    (_, index) =>
      `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${9500 + index}`,
  ),
];

const relatedBodyImageTabItem = (): ConsoleFixtureListItem => ({
  ...issueItem(
    915,
    'Attach the screenshot to the related pull request body',
    'RBI00915',
    'TDPM Console port',
    '2026-06-18T05:00:00.000Z',
  ),
  status: 'Awaiting Owner',
  relatedOpenPullRequestUrls: [CONSOLE_E2E_RELATED_BODY_PR_URL],
});

const consoleE2eTabItems = (
  relatedPullRequestBodyImage: boolean,
): Record<string, ConsoleFixtureListItem[]> =>
  relatedPullRequestBodyImage
    ? {
        ...CONSOLE_E2E_TAB_ITEMS,
        prs: [...(CONSOLE_E2E_TAB_ITEMS.prs ?? []), relatedBodyImageTabItem()],
      }
    : CONSOLE_E2E_TAB_ITEMS;

const writeFixtureData = (
  consoleDataOutputDir: string,
  offlineNeverOpenedTaskDetail?: ConsoleE2eOfflineNeverOpenedTaskDetailOptions,
  productionScaleTaskDetail?: ConsoleE2eProductionScaleTaskDetailOptions,
  relatedPullRequestBodyImage = false,
  offlineFirstListLayout = false,
): void => {
  for (const [tab, sourceItems] of Object.entries(
    consoleE2eTabItems(relatedPullRequestBodyImage),
  )) {
    const items =
      offlineFirstListLayout && tab === 'prs'
        ? buildOfflineFirstListItems(
            sourceItems,
            CONSOLE_E2E_OFFLINE_FIRST_LAST_TAB_SUMMARY,
          )
        : offlineFirstListLayout && tab === 'queued'
          ? buildOfflineFirstListItems(
              sourceItems,
              CONSOLE_E2E_OFFLINE_FIRST_LAST_QUEUED_SUMMARY,
            )
          : sourceItems;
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
    JSON.stringify(
      productionScaleTaskDetail !== undefined
        ? buildProductionScaleStoriesSnapshot(productionScaleTaskDetail)
        : offlineNeverOpenedTaskDetail === undefined
          ? CONSOLE_E2E_STORIES_SNAPSHOT
          : buildOfflineNeverOpenedStoriesSnapshot(
              offlineNeverOpenedTaskDetail.doneFillerCount,
              offlineNeverOpenedTaskDetail.iceboxFillerCount ?? 0,
            ),
    ),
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

const withLastCommentBodies = (
  issue: Issue,
  openedItemPriorityLoad: ConsoleE2eOpenedItemPriorityLoad | undefined,
): Issue => ({
  ...issue,
  lastCommentBodies: buildE2eCommentBodies(
    issue.number,
    openedItemPriorityLoad,
  ).slice(-RECENT_COMMENT_BODIES_COUNT),
});

const buildE2eIssues = (
  openedItemPriorityLoad?: ConsoleE2eOpenedItemPriorityLoad,
  offlineNeverOpenedTaskDetail?: ConsoleE2eOfflineNeverOpenedTaskDetailOptions,
  relatedPullRequestBodyImage = false,
  extraGithubIssues: readonly Issue[] = [],
): Issue[] =>
  withExtraGithubIssues(
    [
      ...Object.values(consoleE2eTabItems(relatedPullRequestBodyImage))
        .flat()
        .map((item) =>
          withLastCommentBodies(
            {
              ...buildIssueForUrl(item.url),
              itemId: item.projectItemId,
            },
            openedItemPriorityLoad,
          ),
        ),
      ...Object.keys(CONSOLE_E2E_STORY_MOVE_TASK_TITLES)
        .map(Number)
        .map((issueNumber) =>
          withLastCommentBodies(
            {
              ...buildIssueForUrl(
                `https://github.com/${REPO_NAME_WITH_OWNER}/issues/${issueNumber}`,
              ),
              itemId: `PVTI_lADOABCD1234zgMOVE${issueNumber}`,
            },
            openedItemPriorityLoad,
          ),
        ),
      ...(offlineNeverOpenedTaskDetail === undefined
        ? []
        : [
            CONSOLE_E2E_STORIES_ONLY_ITEM,
            ...Array.from(
              { length: offlineNeverOpenedTaskDetail.doneFillerCount },
              (_, index) => ({
                ...issueItem(
                  9400 + index,
                  `Closed detail filler ${index + 1}`,
                  `CLOSED${String(index).padStart(4, '0')}`,
                  'regular / workflow improvement',
                  '2026-06-18T04:20:00.000Z',
                ),
                status: 'Done',
                isClosed: true,
              }),
            ),
            ...Array.from(
              { length: offlineNeverOpenedTaskDetail.iceboxFillerCount ?? 0 },
              (_, index) => ({
                ...issueItem(
                  9500 + index,
                  `Icebox detail filler ${index + 1}`,
                  `ICEBOX${String(index).padStart(4, '0')}`,
                  'regular / workflow improvement',
                  '2026-06-18T04:10:00.000Z',
                ),
                status: 'Icebox',
              }),
            ),
          ].map((item) =>
            withLastCommentBodies(
              {
                ...buildIssueForUrl(item.url),
                itemId: item.projectItemId,
                status: item.status,
                isClosed: item.isClosed,
              },
              openedItemPriorityLoad,
            ),
          )),
    ],
    extraGithubIssues,
  );

const withExtraGithubIssues = (
  issues: Issue[],
  extraGithubIssues: readonly Issue[],
): Issue[] => [
  ...issues.filter(
    (issue) => !extraGithubIssues.some((extra) => extra.url === issue.url),
  ),
  ...extraGithubIssues,
];

export type ConsoleE2eExtraGithubIssueFixture = {
  url: string;
  itemId: string;
  title: string;
  status: string | null;
  story: string | null;
  assignees: string[];
};

export const buildConsoleE2eExtraGithubIssue = (
  fixture: ConsoleE2eExtraGithubIssueFixture,
): Issue => ({
  ...buildIssueForUrl(fixture.url),
  title: fixture.title,
  itemId: fixture.itemId,
  status: fixture.status,
  story: fixture.story,
  assignees: fixture.assignees,
});

const buildE2eProject = (
  storyOptions: readonly ConsoleFixtureFieldOption[] = STORY_OPTIONS,
): Project => ({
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
    stories: storyOptions.map((option) => ({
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

const relatedBodyRelatedPullRequest: RelatedPullRequest = {
  url: CONSOLE_E2E_RELATED_BODY_PR_URL,
  branchName: 'feature/915-related-pr-body-image',
  createdAt: new Date('2026-06-18T05:00:00.000Z'),
  isDraft: false,
  isConflicted: false,
  mergeable: 'MERGEABLE',
  isPassedAllCiJob: true,
  isCiStateSuccess: true,
  isResolvedAllReviewComments: true,
  isBranchOutOfDate: false,
  missingRequiredCheckNames: [],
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

const buildProductionScaleMarkdown = (
  issueNumber: number,
  imageUrls: string[],
  targetBytes: number,
): string =>
  [
    ...Array.from({ length: Math.ceil(targetBytes / 1000) + 1 }, (_, index) =>
      buildDeterministicCommentBody(issueNumber, index),
    ),
    ...imageUrls.map(
      (imageUrl, index) => `![production-scale-${index}](${imageUrl})`,
    ),
  ].join('\n');

type ConsoleE2eOpenedItemPriorityLoad = {
  itemCount: number;
  commentDelayMs: number;
  bodyDelayMs: number;
  imagesPerItem: number;
  videosPerItem?: number;
  imageDelayMs?: number;
  backgroundTabItemCount?: number;
  commentsPerItem?: number;
  slowCommentsIssueNumber?: number;
  slowCommentsDelayMs?: number;
  slowCommentsCount?: number;
  bodyBytes?: number;
  commentBytes?: number;
};

const waitForGithubWrite = async (
  control:
    | {
        delayMs: number;
        delayMsByMethod?: Record<string, number>;
        error?: Error;
        order?: ConsoleE2eGithubWrite[];
      }
    | undefined,
  method: string,
  details: Omit<ConsoleE2eGithubWrite, 'method'> = {},
): Promise<void> => {
  if (control === undefined) return;
  await new Promise<void>((resolve) =>
    setTimeout(resolve, control.delayMsByMethod?.[method] ?? control.delayMs),
  );
  if (control.error !== undefined) throw control.error;
  control.order?.push({ method, ...details });
};

export type ConsoleE2eGithubWrite = {
  method: string;
  issueUrl?: string;
  body?: string;
};

const buildE2eCommentBodies = (
  issueNumber: number,
  openedItemPriorityLoad: ConsoleE2eOpenedItemPriorityLoad | undefined,
): string[] => {
  if (openedItemPriorityLoad?.commentBytes !== undefined) {
    const issueNumberImages = Array.from(
      { length: openedItemPriorityLoad.imagesPerItem },
      (_, index) =>
        `https://github.com/user-attachments/assets/comment-${issueNumber}-${index}`,
    );
    return [
      buildProductionScaleMarkdown(
        issueNumber,
        issueNumberImages,
        openedItemPriorityLoad.commentBytes,
      ),
    ];
  }
  const isSlowCommentsIssue =
    openedItemPriorityLoad?.slowCommentsIssueNumber === issueNumber;
  const hasRealisticCommentsPayload =
    openedItemPriorityLoad?.commentsPerItem !== undefined;
  const commentsPerItem = isSlowCommentsIssue
    ? (openedItemPriorityLoad?.slowCommentsCount ?? 1)
    : (openedItemPriorityLoad?.commentsPerItem ?? 1);
  return Array.from({ length: commentsPerItem }, (_, index) =>
    index === commentsPerItem - 1
      ? openedItemPriorityLoad === undefined
        ? 'Console E2E fixture comment.'
        : isSlowCommentsIssue || !hasRealisticCommentsPayload
          ? `Console E2E fixture comment ${issueNumber}.`
          : `${buildDeterministicCommentBody(issueNumber, index)}\nConsole E2E fixture comment ${issueNumber}.`
      : isSlowCommentsIssue || hasRealisticCommentsPayload
        ? buildDeterministicCommentBody(issueNumber, index)
        : `${'Console E2E fixture comment '.repeat(40)}${issueNumber}.`,
  );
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
  openedItemBodyDelayMs: { value: number },
  itemBody?: string,
  commentBody?: string,
  openedItemPriorityLoad?: {
    itemCount: number;
    commentDelayMs: number;
    bodyDelayMs: number;
    imagesPerItem: number;
    videosPerItem?: number;
    imageDelayMs?: number;
    imageBytes?: number;
    compactBody?: boolean;
    backgroundTabItemCount?: number;
    commentsPerItem?: number;
    slowCommentsIssueNumber?: number;
    slowCommentsDelayMs?: number;
    slowCommentsCount?: number;
    bodyBytes?: number;
    commentBytes?: number;
  },
  offlineNeverOpenedTaskDetail?: ConsoleE2eOfflineNeverOpenedTaskDetailOptions,
  relatedPullRequestBodyImage = false,
  commentSync?: {
    itemUrl: string;
    comments: IssueComment[];
    latestUpdatedAt: Date | null;
  },
  githubWriteControl?: {
    delayMs: number;
    delayMsByMethod?: Record<string, number>;
    error?: Error;
    order?: ConsoleE2eGithubWrite[];
  },
  reorderStoryDelayMs = 0,
  extraGithubIssues: readonly Issue[] = [],
): IssueRepository => ({
  listRecentlyUpdatedIssues: async (_repositoryNameWithOwner, since) => {
    if (commentSync === undefined || commentSync.latestUpdatedAt === null) {
      return [];
    }
    if (
      since !== null &&
      since !== undefined &&
      commentSync.latestUpdatedAt <= since
    ) {
      return [];
    }
    return [
      {
        url: commentSync.itemUrl,
        updatedAt: commentSync.latestUpdatedAt,
        commentCount: commentSync.comments.length,
      },
    ];
  },
  getAllIssues: async (
    _projectId: Project['id'],
    _options?: { refresh: boolean },
  ): Promise<{ issues: Issue[]; project: Project; cacheUsed: boolean }> => ({
    issues: buildE2eIssues(
      openedItemPriorityLoad,
      offlineNeverOpenedTaskDetail,
      relatedPullRequestBodyImage,
      extraGithubIssues,
    ).map((issue) =>
      commentSync !== undefined && issue.url === commentSync.itemUrl
        ? {
            ...issue,
            updatedAt: commentSync.latestUpdatedAt ?? E2E_INITIAL_UPDATED_AT,
          }
        : issue,
    ),
    project: buildE2eProject(),
    cacheUsed: false,
  }),
  getProjectItemById: async (projectItemId: string) => {
    const priorityMatch = /zgPRI(\d{5})$/.exec(projectItemId);
    if (openedItemPriorityLoad !== undefined && priorityMatch !== null) {
      return {
        itemId: projectItemId,
        projectId: buildE2eProject().id,
        url: `https://github.com/HiromiShikata/npm-cli-github-issue-tower-defence-management/issues/${4000 + Number(priorityMatch[1])}`,
        isPr: false,
      };
    }
    const issue = buildE2eIssues(
      openedItemPriorityLoad,
      offlineNeverOpenedTaskDetail,
      relatedPullRequestBodyImage,
      extraGithubIssues,
    ).find(({ itemId }) => itemId === projectItemId);
    return issue
      ? {
          itemId: projectItemId,
          projectId: buildE2eProject().id,
          url: issue.url,
          isPr: issue.isPr,
        }
      : null;
  },
  getLastIssuesFetchedAt: (): string | null =>
    reorderStoryDelayMs > 0 ? null : '2026-11-30T00:00:00.000Z',
  readCachedIssues: async (): Promise<{
    issues: Issue[];
    lastFetchedAt: string;
  } | null> => ({
    issues: buildE2eIssues(
      openedItemPriorityLoad,
      offlineNeverOpenedTaskDetail,
      relatedPullRequestBodyImage,
      extraGithubIssues,
    ),
    lastFetchedAt: '2026-11-30T00:00:00.000Z',
  }),
  appendIssueToProjectCache: async (): Promise<void> => undefined,
  removeIssueFromProjectCache: async (): Promise<void> => undefined,
  getIssueByUrl: async (url: string): Promise<Issue | null> =>
    buildIssueForUrl(url),
  getIssueByUrlForWritePreRead: async (url: string): Promise<Issue | null> =>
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
    await waitForGithubWrite(githubWriteControl, 'createNewIssue');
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
    await waitForGithubWrite(githubWriteControl, 'updateStory', {
      issueUrl: issue.url,
    });
    setStoryCalls.push({ issueUrl: issue.url, storyOptionId: storyId });
  },
  updateStatus: async (_project, issue): Promise<void> => {
    await waitForGithubWrite(githubWriteControl, 'updateStatus', {
      issueUrl: issue.url,
    });
  },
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
      : url === CONSOLE_E2E_RELATED_BODY_ISSUE_URL
        ? [relatedBodyRelatedPullRequest]
        : [],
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
    await waitForGithubWrite(githubWriteControl, 'closeIssueByUrl');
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
    await waitForGithubWrite(githubWriteControl, 'createCommentByUrl', {
      issueUrl: url,
      body,
    });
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
        setTimeout(resolve, openedItemBodyDelayMs.value),
      );
    }
    const images = Array.from(
      { length: openedItemPriorityLoad?.imagesPerItem ?? 0 },
      (_, index) =>
        `![fixture-${index}](https://github.com/user-attachments/assets/priority-${parseIssueOrPullNumberFromUrl(url)}-${index})`,
    );
    const videos = Array.from(
      { length: openedItemPriorityLoad?.videosPerItem ?? 0 },
      (_, index) =>
        `https://github.com/user-attachments/assets/priority-${parseIssueOrPullNumberFromUrl(url)}-video-${index}.mp4`,
    );
    if (openedItemPriorityLoad?.compactBody === true) {
      return [
        'Production scale task body.',
        ...images,
        ...videos.flatMap((video) => ['', video]),
      ].join('\n');
    }
    if (openedItemPriorityLoad?.bodyBytes !== undefined) {
      return buildProductionScaleMarkdown(
        parseIssueOrPullNumberFromUrl(url),
        images.map((image) => image.match(/\(([^)]+)\)/)?.[1] ?? image),
        openedItemPriorityLoad.bodyBytes,
      );
    }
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
      ...videos.flatMap((video) => ['', video]),
    ].join('\n');
  },
  getIssueOrPullRequestComments: async (
    url?: string,
  ): Promise<IssueComment[]> => {
    if (commentSync !== undefined && url === commentSync.itemUrl) {
      return [...commentSync.comments];
    }
    const issueNumber = parseIssueOrPullNumberFromUrl(url ?? '');
    const isSlowCommentsIssue =
      openedItemPriorityLoad?.slowCommentsIssueNumber === issueNumber;
    const hasRealisticCommentsPayload =
      openedItemPriorityLoad?.commentsPerItem !== undefined;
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
    const commentsPerItem = isSlowCommentsIssue
      ? (openedItemPriorityLoad?.slowCommentsCount ?? 1)
      : (openedItemPriorityLoad?.commentsPerItem ?? 1);
    return Array.from({ length: commentsPerItem }, (_, index) => ({
      id: index + 1,
      author: 'HiromiShikata',
      body:
        index === commentsPerItem - 1
          ? openedItemPriorityLoad === undefined
            ? (commentBody ?? 'Console E2E fixture comment.')
            : isSlowCommentsIssue || !hasRealisticCommentsPayload
              ? (commentBody ?? `Console E2E fixture comment ${issueNumber}.`)
              : `${buildDeterministicCommentBody(issueNumber, index)}\nConsole E2E fixture comment ${issueNumber}.`
          : isSlowCommentsIssue || hasRealisticCommentsPayload
            ? buildDeterministicCommentBody(issueNumber, index)
            : `${'Console E2E fixture comment '.repeat(40)}${issueNumber}.`,
      createdAt: new Date('2026-06-17T06:12:40.000Z'),
    }));
  },
  listPullRequestReviewComments: async () => [],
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
      : url === CONSOLE_E2E_RELATED_BODY_PR_URL
        ? {
            title: 'Attach the screenshot to the related pull request body',
            body: `Adds the screenshot used by the related pull request body.\n\n![related screenshot](${CONSOLE_E2E_RELATED_BODY_IMAGE_URL})\n\n<img alt="screenshot with a \`code\` span" src="${CONSOLE_E2E_RELATED_BODY_ALT_CODE_IMAGE_URL}">`,
            additions: 1,
            deletions: 0,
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

export type ConsoleE2eLoadStats = {
  consoleServerRequestsByPath: Record<string, number>;
  consoleServerPeakInFlightRequests: number;
  githubImageFetches: number;
  githubPeakInFlightImageFetches: number;
  githubRepositoryCallsByMethod: Record<string, number>;
  githubRepositoryPeakInFlightCalls: number;
  consoleProxyConnectionsAtLastCommentPost: number;
  consoleProxyMediaRequestsAtLastCommentPost: number;
};

const createConsoleE2eLoadCounter = () => {
  const requestsByPath: Record<string, number> = {
    '/api/attachment-kind': 0,
  };
  let inFlightRequests = 0;
  let peakInFlightRequests = 0;
  let imageFetches = 0;
  let inFlightImageFetches = 0;
  let peakInFlightImageFetches = 0;
  const githubRepositoryCallsByMethod: Record<string, number> = {};
  let inFlightGithubRepositoryCalls = 0;
  let peakInFlightGithubRepositoryCalls = 0;
  return {
    observeRequest: (request: IncomingMessage, response: ServerResponse) => {
      const path = new URL(request.url ?? '/', 'http://127.0.0.1').pathname;
      requestsByPath[path] = (requestsByPath[path] ?? 0) + 1;
      inFlightRequests += 1;
      peakInFlightRequests = Math.max(peakInFlightRequests, inFlightRequests);
      response.once('close', () => {
        inFlightRequests -= 1;
      });
    },
    beginImageFetch: (): (() => void) => {
      imageFetches += 1;
      inFlightImageFetches += 1;
      peakInFlightImageFetches = Math.max(
        peakInFlightImageFetches,
        inFlightImageFetches,
      );
      return () => {
        inFlightImageFetches -= 1;
      };
    },
    observeGithubCall: (method: string): (() => void) => {
      githubRepositoryCallsByMethod[method] =
        (githubRepositoryCallsByMethod[method] ?? 0) + 1;
      inFlightGithubRepositoryCalls += 1;
      peakInFlightGithubRepositoryCalls = Math.max(
        peakInFlightGithubRepositoryCalls,
        inFlightGithubRepositoryCalls,
      );
      return () => {
        inFlightGithubRepositoryCalls -= 1;
      };
    },
    snapshot: (): ConsoleE2eLoadStats => ({
      consoleServerRequestsByPath: { ...requestsByPath },
      consoleServerPeakInFlightRequests: peakInFlightRequests,
      githubImageFetches: imageFetches,
      githubPeakInFlightImageFetches: peakInFlightImageFetches,
      githubRepositoryCallsByMethod: { ...githubRepositoryCallsByMethod },
      githubRepositoryPeakInFlightCalls: peakInFlightGithubRepositoryCalls,
      consoleProxyConnectionsAtLastCommentPost: 0,
      consoleProxyMediaRequestsAtLastCommentPost: 0,
    }),
  };
};

const observeGithubRepositoryCall =
  <Args extends unknown[], Result>(
    observeCall: (method: string) => () => void,
    method: string,
    call: (...args: Args) => Result,
  ) =>
  (...args: Args): Result => {
    const release = observeCall(method);
    let result: Result;
    try {
      result = call(...args);
    } catch (error) {
      release();
      throw error;
    }
    if (result instanceof Promise) {
      return result.finally(release) as Result;
    }
    release();
    return result;
  };

const observeGithubRepositoryCalls = <Repository extends object>(
  observeCall: (method: string) => () => void,
  repository: Repository,
): Repository =>
  Object.fromEntries(
    Object.entries(repository).map(([name, member]) => [
      name,
      typeof member === 'function'
        ? observeGithubRepositoryCall(observeCall, name, member)
        : member,
    ]),
  ) as Repository;

export type ConsoleE2eHarness = {
  loadStats: () => ConsoleE2eLoadStats;
  certificatePem: string | null;
  imageReadsInFlight: () => number;
  actionArrivalAt: () => number | null;
  proxyMediaActivity: () => { images: number; videos: number };
  proxyMediaActivityAtAction: () => { images: number; videos: number };
  releaseImageReads: () => void;
  baseUrl: string;
  appUrl: string;
  appRootUrl: string;
  consoleDataOutputDir: string;
  reviewCommentCalls: ConsoleE2eReviewCommentCall[];
  requestChangesCalls: ConsoleE2eRequestChangesCall[];
  createIssueCalls: ConsoleE2eCreateIssueCall[];
  commentCalls: ConsoleE2eCommentCall[];
  githubWriteOrder: ConsoleE2eGithubWrite[];
  setGithubWriteError: (error: Error | undefined) => void;
  addServerComment: (body: string) => void;
  reorderStoryCalls: ConsoleE2eReorderStoryCall[];
  reorderStoryWritesStarted: number;
  reorderStoryWritesCompleted: number;
  waitForReorderStoryWriteStart: () => Promise<void>;
  waitForReorderStoryWritesCompleted: (
    minimumCompleted?: number,
  ) => Promise<void>;
  waitForReorderStoryOrder: (expectedStoryOptionIds: string[]) => Promise<void>;
  releaseHeldReorderStoryWrites: () => void;
  addStoryCalls: ConsoleE2eAddStoryCall[];
  deleteStoryCalls: ConsoleE2eDeleteStoryCall[];
  renameStoryCalls: ConsoleE2eRenameStoryCall[];
  setStoryCalls: ConsoleE2eSetStoryCall[];
  setAgentCalls: ConsoleE2eSetAgentCall[];
  uploadAttachmentCalls: ConsoleE2eUploadAttachmentCall[];
  uploadAttachmentRequestCalls: ConsoleE2eUploadAttachmentRequest[];
  attachmentRetryWriteBodies: Record<string, unknown>[];
  runAttachmentRetryPass: (offsetMs?: number) => Promise<void>;
  closeIssueCalls: string[];
  storyColorCalls: ConsoleE2eStoryColorCall[];
  deleteAllCommentsCalls: ConsoleE2eDeleteAllCommentsCall[];
  renameIssueCalls: ConsoleE2eRenameIssueCall[];
  updateIssueBodyCalls: ConsoleE2eUpdateIssueBodyCall[];
  updateIssueCommentBodyCalls: ConsoleE2eUpdateIssueCommentBodyCall[];
  droppedRequests: { method: string; url: string }[];
  cutNetwork: () => void;
  restoreNetwork: () => void;
  setHoldAllResponses: (hold: boolean) => void;
  liftSlowLink: () => void;
  setMediaResponseDelayMs: (mediaResponseDelayMs: number) => void;
  setOpenedItemBodyDelayMs: (bodyDelayMs: number) => void;
  restart: (options: { downMs: number }) => Promise<number>;
  setProjectTimer: (durationSeconds: number) => void;
  expireProjectTimer: () => void;
  clearProjectTimer: () => void;
  releaseUploadAttachment: () => void;
  releaseHeldCommentPosts: () => void;
  blockSyncWrites: (gate: ConsoleE2eSyncWriteGate) => void;
  stop: () => Promise<void>;
};

export type ConsoleE2eSyncWriteGate = {
  startedMarkerPath: string;
  endedMarkerPath: string;
  releaseMarkerPath: string;
  maxBlockMs: number;
};

const installGatedSyncWrites = (
  gate: ConsoleE2eSyncWriteGate,
): (() => void) => {
  const originalFsyncSync = realFs.fsyncSync;
  const originalRenameSync = realFs.renameSync;
  let armed = true;
  const blockUntilReleasedOnce = (): void => {
    if (!armed) return;
    armed = false;
    realFs.writeFileSync(gate.startedMarkerPath, '');
    const wakeSignal = new Int32Array(new SharedArrayBuffer(4));
    const deadline = Date.now() + gate.maxBlockMs;
    while (
      !realFs.existsSync(gate.releaseMarkerPath) &&
      Date.now() < deadline
    ) {
      Atomics.wait(wakeSignal, 0, 0, 10);
    }
    realFs.writeFileSync(gate.endedMarkerPath, '');
  };
  realFs.fsyncSync = ((...args: Parameters<typeof originalFsyncSync>) => {
    blockUntilReleasedOnce();
    return originalFsyncSync(...args);
  }) as typeof originalFsyncSync;
  realFs.renameSync = ((...args: Parameters<typeof originalRenameSync>) => {
    blockUntilReleasedOnce();
    return originalRenameSync(...args);
  }) as typeof originalRenameSync;
  return (): void => {
    realFs.fsyncSync = originalFsyncSync;
    realFs.renameSync = originalRenameSync;
  };
};

/** Board updatedAt of the comment-sync item before any comment is added; the real board always sets one. */
const E2E_INITIAL_UPDATED_AT = new Date('2026-06-17T06:12:40.000Z');

export const startConsoleE2eHarness = async (options?: {
  https?: boolean;
  itemBody?: string;
  commentBody?: string;
  mediaResponse?: { body: Buffer; contentType: string };
  mediaResponseDelayMs?: number;
  mediaTcpProxy?: { bytesPerSecond: number };
  holdAllResponses?: boolean;
  holdCommentPosts?: boolean;
  fleetTaskCreateUrl?: string | null;
  mergePullRequest?: () => Promise<void>;
  getIssueOrPullRequestComments?: (url?: string) => Promise<IssueComment[]>;
  openedItemPriorityLoad?: {
    itemCount: number;
    commentDelayMs: number;
    bodyDelayMs: number;
    imagesPerItem: number;
    videosPerItem?: number;
    imageDelayMs?: number;
    imageBytes?: number;
    compactBody?: boolean;
    backgroundTabItemCount?: number;
    commentsPerItem?: number;
    slowCommentsIssueNumber?: number;
    slowCommentsDelayMs?: number;
    slowCommentsCount?: number;
  };
  createNewIssueError?: Error;
  githubWriteDelayMs?: number;
  githubWriteDelayMsByMethod?: Record<string, number>;
  githubWriteError?: Error;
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
  offlineNeverOpenedTaskDetail?: ConsoleE2eOfflineNeverOpenedTaskDetailOptions;
  productionScaleTaskDetail?: ConsoleE2eProductionScaleTaskDetailOptions;
  holdReorderStoryWrites?: boolean;
  reorderStoryDelayMs?: number;
  relatedPullRequestBodyImage?: boolean;
  offlineFirstListLayout?: boolean;
  offlineFirstListExecutiveSummaryLength?: number;
  consoleWebPush?: ConsoleWebPushOptions;
  consoleCachedFirstNavigationEnabled?: boolean;
  commentSync?: ConsoleE2eCommentSyncOptions;
  extraGithubIssues?: readonly Issue[];
}): Promise<ConsoleE2eHarness> => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'console-e2e-'));
  const consoleDataOutputDir = path.join(tmpRoot, 'data');
  writeFixtureData(
    consoleDataOutputDir,
    options?.offlineNeverOpenedTaskDetail,
    options?.productionScaleTaskDetail,
    options?.relatedPullRequestBodyImage === true,
    options?.offlineFirstListLayout === true,
  );
  const productionScale = options?.productionScaleTaskDetail;
  const projectStoryOptions =
    productionScale === undefined
      ? STORY_OPTIONS
      : Array.from({ length: productionScale.storyCount }, (_, index) => ({
          id: `prodscale${String(index).padStart(3, '0')}`,
          name: productionScaleStoryName(index),
          color: 'BLUE',
        }));
  const openedItemPriorityLoad =
    options?.openedItemPriorityLoad ??
    (productionScale === undefined
      ? undefined
      : {
          itemCount: 0,
          bodyDelayMs: productionScale.bodyDelayMs,
          commentDelayMs: productionScale.commentDelayMs,
          imagesPerItem: productionScale.imagesPerItem,
          imageDelayMs: productionScale.imageDelayMs,
          imageBytes: productionScale.imageBytes,
          compactBody: productionScale.bodyBytes === undefined,
          bodyBytes: productionScale.bodyBytes,
          commentBytes: productionScale.commentBytes,
          backgroundTabItemCount: undefined,
        });
  const openedItemBodyDelayMs = {
    value: openedItemPriorityLoad?.bodyDelayMs ?? 0,
  };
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
    ).map((item) => {
      const executiveSummary = summarizeLastCommentBodies(
        buildE2eCommentBodies(item.number, openedItemPriorityLoad).slice(
          -RECENT_COMMENT_BODIES_COUNT,
        ),
      );
      return {
        ...item,
        executiveSummary:
          executiveSummary === null ||
          options?.offlineFirstListExecutiveSummaryLength === undefined
            ? executiveSummary
            : executiveSummary.padEnd(
                options.offlineFirstListExecutiveSummaryLength,
                ' production-scale summary',
              ),
      };
    });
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

  const serveImages =
    openedItemPriorityLoad !== undefined ||
    options?.relatedPullRequestBodyImage === true;
  const uiDistDir = path.resolve(__dirname, '..', '..', 'ui-dist');

  const project = buildE2eProject(projectStoryOptions);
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
  const githubWriteOrder: ConsoleE2eGithubWrite[] = [];
  const githubWriteControl = {
    delayMs: options?.githubWriteDelayMs ?? 0,
    delayMsByMethod: options?.githubWriteDelayMsByMethod,
    error: options?.githubWriteError,
    order: githubWriteOrder,
  };
  const commentSync =
    options?.commentSync === undefined
      ? undefined
      : {
          itemUrl: options.commentSync.itemUrl,
          comments: [...(options.commentSync.initialComments ?? [])],
          latestUpdatedAt: null as Date | null,
        };
  const reorderStoryCalls: ConsoleE2eReorderStoryCall[] = [];
  let reorderStoryWritesStarted = 0;
  let reorderStoryWritesCompleted = 0;
  let reorderStoryWritesReleased = options?.holdReorderStoryWrites !== true;
  const heldReorderStoryWrites = new Set<() => void>();
  const releaseHeldReorderStoryWrites = (): void => {
    reorderStoryWritesReleased = true;
    for (const release of heldReorderStoryWrites) release();
    heldReorderStoryWrites.clear();
  };
  const reorderStateWaiters = new Set<() => void>();
  const notifyReorderStateWaiters = (): void => {
    for (const waiter of [...reorderStateWaiters]) waiter();
  };
  const waitForReorderState = (predicate: () => boolean): Promise<void> => {
    if (predicate()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const check = (): void => {
        if (!predicate()) return;
        reorderStateWaiters.delete(check);
        resolve();
      };
      reorderStateWaiters.add(check);
    });
  };
  const waitForReorderStoryWriteStart = (): Promise<void> =>
    waitForReorderState(() => reorderStoryWritesStarted >= 1);
  const waitForReorderStoryWritesCompleted = (
    minimumCompleted = 1,
  ): Promise<void> =>
    waitForReorderState(
      () =>
        reorderStoryWritesCompleted >= minimumCompleted &&
        reorderStoryWritesCompleted === reorderStoryWritesStarted,
    );
  const waitForReorderStoryOrder = (
    expectedStoryOptionIds: string[],
  ): Promise<void> =>
    waitForReorderState(() => {
      const lastCall = reorderStoryCalls.at(-1);
      return (
        lastCall !== undefined &&
        lastCall.storyOptionIds.length === expectedStoryOptionIds.length &&
        lastCall.storyOptionIds.every(
          (id, index) => id === expectedStoryOptionIds[index],
        )
      );
    });
  let storyListWriteQueue: Promise<void> = Promise.resolve();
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
  const attachmentRetryWriteBodies: Record<string, unknown>[] = [];
  const uploadAttachmentFailureAttempts = new Map<string, number>();
  let releaseUploadAttachment: () => void = () => undefined;
  const uploadAttachmentRelease = options?.holdUploadAttachment
    ? new Promise<void>((resolve) => {
        releaseUploadAttachment = resolve;
      })
    : null;
  const uploadAttachment: IssueAttachmentRepository['uploadAttachment'] =
    async (request): Promise<string | IssueAttachmentUploadResult[]> => {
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
        const configuredFailure = configuredFailures.find(
          (configured) => configured.fileName === file.fileName,
        );
        const failureAttempt =
          uploadAttachmentFailureAttempts.get(file.fileName) ?? 0;
        uploadAttachmentFailureAttempts.set(file.fileName, failureAttempt + 1);
        const failure =
          configuredFailure !== undefined &&
          (configuredFailure.permanent === true || failureAttempt === 0)
            ? configuredFailure
            : undefined;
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
    };
  let outboxOffsetMs = 0;
  const attachmentOutbox = new ConsoleAttachmentOutbox({
    directory: path.join(consoleDataOutputDir, 'attachment-outbox'),
    now: () => Date.now() + outboxOffsetMs,
  });
  let mediaResponseDelayMs = options?.mediaResponseDelayMs ?? 0;
  const imageResponseDelayMs = {
    value: openedItemPriorityLoad?.imageDelayMs ?? 800,
  };

  const load = createConsoleE2eLoadCounter();
  let imageReadsInFlight = 0;
  let actionArrivalAt: number | null = null;
  let releaseImageReads = (): void => {};
  const imageReadsGate = new Promise<void>((resolve) => {
    releaseImageReads = resolve;
  });
  let networkCut = false;
  const droppedRequests: { method: string; url: string }[] = [];
  let certificatePem: string | null = null;
  let httpsPort: number | undefined;
  const originalConsoleInfo = console.info;
  if (options?.https === true) {
    const certificateDirectory = path.join(tmpRoot, 'acme', 'certificates');
    fs.mkdirSync(certificateDirectory, { recursive: true });
    const key = path.join(certificateDirectory, '127.0.0.1.key');
    const certificate = path.join(certificateDirectory, '127.0.0.1.crt');
    execFileSync('openssl', [
      'ecparam',
      '-genkey',
      '-name',
      'prime256v1',
      '-out',
      key,
    ]);
    execFileSync('openssl', [
      'req',
      '-new',
      '-x509',
      '-key',
      key,
      '-out',
      certificate,
      '-days',
      '1',
      '-subj',
      '/CN=127.0.0.1',
      '-addext',
      'subjectAltName=DNS:localhost,IP:127.0.0.1',
    ]);
    certificatePem = fs.readFileSync(certificate, 'utf8');
    const probe = createTcpServer();
    await new Promise<void>((resolve, reject) => {
      probe.once('error', reject);
      probe.listen(0, '127.0.0.1', resolve);
    });
    const probeAddress = probe.address();
    if (probeAddress === null || typeof probeAddress === 'string')
      throw new Error('Port reservation failed');
    httpsPort = probeAddress.port;
    await new Promise<void>((resolve, reject) =>
      probe.close((error) => (error ? reject(error) : resolve())),
    );
  }
  console.info = (...args: Parameters<typeof console.info>): void => {
    originalConsoleInfo(...args);
    const message = args[0];
    if (
      actionArrivalAt === null &&
      typeof message === 'string' &&
      /consoleRequest: method=POST path=\/api\/triage(?: |\?)/.test(message)
    ) {
      actionArrivalAt = Date.parse(message.split(' ')[0]);
    }
  };

  let server: Awaited<ReturnType<typeof startWebServer>>;
  try {
    server = await startWebServer({
      ...(httpsPort === undefined
        ? {}
        : {
            httpsPort,
            acmeIpAddress: '127.0.0.1',
            acmeDataDirectory: path.join(tmpRoot, 'acme'),
            runLegoCommand: async () => ({ exitCode: 0, output: '' }),
          }),
      accessToken: CONSOLE_E2E_TOKEN,
      ...(options?.consoleWebPush === undefined
        ? {}
        : { consoleWebPush: options.consoleWebPush }),
      ...(options?.consoleCachedFirstNavigationEnabled === undefined
        ? {}
        : {
            consoleCachedFirstNavigationEnabled:
              options.consoleCachedFirstNavigationEnabled,
          }),
      isRepositoryConfigured: () => true,
      createdIssueListingDelaysMs: [],
      uiDistDir,
      consoleDataOutputDir,
      attachmentOutbox,
      dashboardProjectConfigDirectory: consoleProjectConfigDirectory,
      writesConsoleListsFromStatusSync: false,
      issueAttachmentRepository: {
        uploadAttachment,
      },
      imageFetcher: serveImages
        ? async (_url: string, _headers: Record<string, string>) => {
            const endImageFetch = load.beginImageFetch();
            try {
              imageReadsInFlight += 1;
              if (options?.https === true) await imageReadsGate;
              else
                await new Promise<void>((resolve) =>
                  setTimeout(resolve, imageResponseDelayMs.value),
                );
              return {
                status: 200,
                contentType: 'image/png',
                body: Buffer.concat([
                  ONE_PIXEL_PNG,
                  Buffer.alloc(
                    (openedItemPriorityLoad?.imageBytes ?? 200 * 1024) -
                      ONE_PIXEL_PNG.length,
                  ),
                ]),
              };
            } finally {
              imageReadsInFlight -= 1;
              endImageFetch();
            }
          }
        : undefined,
      attachmentMediaFetcher: serveImages
        ? async (_url: string, _headers: Record<string, string>) => {
            const endImageFetch = load.beginImageFetch();
            try {
              if (options?.mediaResponse !== undefined) {
                await new Promise<void>((resolve) =>
                  setTimeout(resolve, mediaResponseDelayMs),
                );
                return {
                  status: 200,
                  contentType: options.mediaResponse.contentType,
                  headers: {
                    'content-length': String(options.mediaResponse.body.length),
                  },
                  body: Readable.from(options.mediaResponse.body),
                };
              }
              await new Promise<void>((resolve) =>
                setTimeout(resolve, imageResponseDelayMs.value),
              );
              return {
                status: 200,
                contentType: 'image/png',
                headers: {
                  'content-length': String(
                    openedItemPriorityLoad?.imageBytes ?? 200 * 1024,
                  ),
                },
                body: Readable.from(
                  Buffer.concat([
                    ONE_PIXEL_PNG,
                    Buffer.alloc(
                      (openedItemPriorityLoad?.imageBytes ?? 200 * 1024) -
                        ONE_PIXEL_PNG.length,
                    ),
                  ]),
                ),
              };
            } finally {
              endImageFetch();
            }
          }
        : undefined,
      resolveGithubToken: serveImages ? () => 'e2e-token' : undefined,
      issueRepository: observeGithubRepositoryCalls(load.observeGithubCall, {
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
          openedItemBodyDelayMs,
          options?.itemBody,
          options?.commentBody,
          openedItemPriorityLoad,
          options?.offlineNeverOpenedTaskDetail,
          options?.relatedPullRequestBodyImage === true,
          commentSync,
          githubWriteControl,
          options?.reorderStoryDelayMs ?? 0,
          options?.extraGithubIssues,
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
      }),
      resolveProjectRepository: (_projectUrl) => ({
        getProject: async (_projectId) => project,
        updateStoryList: (_updatedProject, stories) => {
          const write = storyListWriteQueue.then(async () => {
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
                reorderStoryWritesStarted += 1;
                notifyReorderStateWaiters();
                if (!reorderStoryWritesReleased) {
                  await new Promise<void>((resolve) => {
                    heldReorderStoryWrites.add(resolve);
                  });
                } else {
                  await new Promise<void>((resolve) =>
                    setTimeout(resolve, options?.reorderStoryDelayMs ?? 0),
                  );
                }
                reorderStoryWritesCompleted += 1;
                notifyReorderStateWaiters();
                reorderStoryCalls.push({
                  storyOptionIds: stories
                    .map((s) => s.id)
                    .filter((id): id is string => id !== null),
                });
                notifyReorderStateWaiters();
              }
            }
            const result = stories as FieldOption[];
            if (project.story !== null) {
              project.story.stories = result;
            }
            return result;
          });
          storyListWriteQueue = write.then(
            () => undefined,
            () => undefined,
          );
          return write;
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
  } catch (error) {
    console.info = originalConsoleInfo;
    throw error;
  }
  server.on('request', load.observeRequest);
  const requestListeners = server.listeners('request');
  server.removeAllListeners('request');
  server.on('request', (request, response) => {
    if (networkCut) {
      droppedRequests.push({
        method: request.method ?? '',
        url: request.url ?? '/',
      });
      request.socket.destroy();
      return;
    }
    for (const listener of requestListeners) {
      listener(request, response);
    }
  });

  await Promise.all(
    ['/mermaid-frame.html', '/assets/mermaid-frame.js'].map(
      async (requestPath) => {
        const filePath = path.join(uiDistDir, requestPath.slice(1));
        await prepareStaticAssetCompression({
          filePath,
          content: fs.readFileSync(filePath),
        });
      },
    ),
  );

  const address = server.address();
  if (address === null || typeof address === 'string') {
    await stopWebServer(server);
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    throw new Error('console E2E server is not listening on a TCP port');
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  let proxyServer: ReturnType<typeof createServer> | null = null;
  const proxySockets = new Set<Duplex>();
  let restoreBlockedSyncWrites: (() => void) | null = null;
  let mediaTcpProxyBytesPerSecond = options?.mediaTcpProxy?.bytesPerSecond;
  let holdAllResponses = false;
  let appBaseUrl =
    httpsPort === undefined ? baseUrl : `https://127.0.0.1:${httpsPort}`;
  let proxyInFlightRequests = 0;
  let proxyInFlightMediaRequests = 0;
  let proxyInFlightImages = 0;
  let proxyInFlightVideos = 0;
  let proxyImagesAtAction = 0;
  let proxyVideosAtAction = 0;
  let proxyConnectionsAtLastCommentPost = 0;
  let proxyMediaRequestsAtLastCommentPost = 0;
  const heldCommentPosts: {
    request: IncomingMessage;
    response: ServerResponse;
    body: Buffer;
  }[] = [];
  const heldAllResponses: {
    request: IncomingMessage;
    response: ServerResponse;
    body: Buffer;
  }[] = [];
  if (
    options?.mediaTcpProxy !== undefined ||
    options?.holdAllResponses === true
  ) {
    const forwardProxyRequest = (
      request: IncomingMessage,
      response: ServerResponse,
      body?: Buffer,
    ): void => {
      proxyInFlightRequests += 1;
      const isImage = request.url?.startsWith('/api/img') === true;
      const isVideo = request.url?.startsWith('/api/media') === true;
      const isMedia = isImage || isVideo;
      if (isImage) proxyInFlightImages += 1;
      if (isVideo) proxyInFlightVideos += 1;
      if (isMedia) proxyInFlightMediaRequests += 1;
      response.once('close', () => {
        proxyInFlightRequests -= 1;
        if (isMedia) proxyInFlightMediaRequests -= 1;
        if (isImage) proxyInFlightImages -= 1;
        if (isVideo) proxyInFlightVideos -= 1;
      });
      const upstream = createHttpRequest(
        {
          hostname: '127.0.0.1',
          port: address.port,
          method: request.method,
          path: request.url,
          headers: request.headers,
        },
        (upstreamResponse) => {
          response.writeHead(
            upstreamResponse.statusCode ?? 502,
            upstreamResponse.headers,
          );
          if (!isMedia) {
            upstreamResponse.pipe(response);
            return;
          }
          upstreamResponse.on('data', (chunk: Buffer) => {
            upstreamResponse.pause();
            response.write(chunk);
            const bytesPerSecond = mediaTcpProxyBytesPerSecond;
            if (bytesPerSecond === undefined) {
              upstreamResponse.resume();
              return;
            }
            const intervalMs = (64 * 1024 * 1000) / bytesPerSecond;
            setTimeout(() => upstreamResponse.resume(), intervalMs);
          });
          upstreamResponse.once('end', () => response.end());
        },
      );
      upstream.once('error', () => response.destroy());
      if (body === undefined) request.pipe(upstream);
      else upstream.end(body);
    };
    proxyServer = createServer((request, response) => {
      if (holdAllResponses) {
        const chunks: Buffer[] = [];
        request.on('data', (chunk: Buffer) => chunks.push(chunk));
        request.on('end', () => {
          heldAllResponses.push({
            request,
            response,
            body: Buffer.concat(chunks),
          });
        });
        return;
      }
      if (
        request.method === 'POST' &&
        /^\/api\/(comment|triage)\b/.test(request.url ?? '')
      ) {
        proxyImagesAtAction = proxyInFlightImages;
        proxyVideosAtAction = proxyInFlightVideos;
        proxyConnectionsAtLastCommentPost = proxyInFlightRequests;
        proxyMediaRequestsAtLastCommentPost = proxyInFlightMediaRequests;
        if (options.holdCommentPosts === true) {
          const chunks: Buffer[] = [];
          request.on('data', (chunk: Buffer) => chunks.push(chunk));
          request.on('end', () => {
            heldCommentPosts.push({
              request,
              response,
              body: Buffer.concat(chunks),
            });
          });
          return;
        }
      }
      forwardProxyRequest(request, response);
    });
    proxyServer.on('upgrade', (request, client, head) => {
      const upstream = connect(address.port, '127.0.0.1');
      proxySockets.add(client);
      proxySockets.add(upstream);
      const destroyBoth = (): void => {
        client.destroy();
        upstream.destroy();
        proxySockets.delete(client);
        proxySockets.delete(upstream);
      };
      client.on('error', destroyBoth);
      upstream.on('error', destroyBoth);
      client.on('close', destroyBoth);
      upstream.on('close', destroyBoth);
      let recorded = false;
      const inspect = (chunk: Buffer): void => {
        if (recorded) return;
        let operation: boolean | undefined;
        if (
          chunk.length >= 6 &&
          (chunk[0] & 0x8f) === 0x81 &&
          (chunk[1] & 0x80) !== 0
        ) {
          let length = chunk[1] & 0x7f;
          let offset = 2;
          if (length === 126 && chunk.length >= 4) {
            length = chunk.readUInt16BE(2);
            offset = 4;
          }
          if (length < 127 && chunk.length >= offset + 4 + length) {
            const mask = chunk.subarray(offset, offset + 4);
            const payload = Buffer.from(
              chunk.subarray(offset + 4, offset + 4 + length),
            );
            for (let i = 0; i < payload.length; i += 1)
              payload[i] ^= mask[i % 4];
            try {
              const envelope: unknown = JSON.parse(payload.toString('utf8'));
              operation =
                typeof envelope === 'object' &&
                envelope !== null &&
                'apiPath' in envelope &&
                (envelope.apiPath === '/api/triage' ||
                  envelope.apiPath === '/api/comment');
            } catch {
              operation = undefined;
            }
          }
        }
        if (operation !== false) {
          recorded = true;
          proxyImagesAtAction = proxyInFlightImages;
          proxyVideosAtAction = proxyInFlightVideos;
          proxyConnectionsAtLastCommentPost = proxyInFlightRequests;
          proxyMediaRequestsAtLastCommentPost = proxyInFlightMediaRequests;
        }
      };
      upstream.write(
        `${request.method} ${request.url} HTTP/${request.httpVersion}\r\n`,
      );
      for (let i = 0; i < request.rawHeaders.length; i += 2) {
        upstream.write(
          `${request.rawHeaders[i]}: ${request.rawHeaders[i + 1]}\r\n`,
        );
      }
      upstream.write('\r\n');
      if (head.length > 0) {
        inspect(head);
        upstream.write(head);
      }
      client.on('data', inspect);
      client.pipe(upstream);
      upstream.pipe(client);
    });
    const releaseHeldCommentPosts = (): void => {
      while (heldCommentPosts.length > 0) {
        const held = heldCommentPosts.shift();
        if (held !== undefined) {
          forwardProxyRequest(held.request, held.response, held.body);
        }
      }
    };
    const releaseHeldAllResponses = (): void => {
      while (heldAllResponses.length > 0) {
        const held = heldAllResponses.shift();
        if (held !== undefined) {
          forwardProxyRequest(held.request, held.response, held.body);
        }
      }
    };
    await new Promise<void>((resolve, reject) => {
      proxyServer?.once('error', reject);
      proxyServer?.listen(0, '127.0.0.1', () => resolve());
    });
    const proxyAddress = proxyServer.address();
    if (proxyAddress === null || typeof proxyAddress === 'string') {
      await stopWebServer(server);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
      throw new Error('console E2E media proxy is not listening on a TCP port');
    }
    appBaseUrl = `http://127.0.0.1:${proxyAddress.port}`;
    (
      proxyServer as ReturnType<typeof createServer> & {
        releaseHeldCommentPosts?: () => void;
      }
    ).releaseHeldCommentPosts = releaseHeldCommentPosts;
    (
      proxyServer as ReturnType<typeof createServer> & {
        releaseHeldAllResponses?: () => void;
      }
    ).releaseHeldAllResponses = releaseHeldAllResponses;
  }
  const appUrl = `${appBaseUrl}/projects/${CONSOLE_E2E_PJCODE}/prs?k=${CONSOLE_E2E_TOKEN}`;
  const appRootUrl = `${appBaseUrl}/projects/${CONSOLE_E2E_PJCODE}?k=${CONSOLE_E2E_TOKEN}`;

  return {
    baseUrl,
    certificatePem,
    imageReadsInFlight: () => imageReadsInFlight,
    actionArrivalAt: () => actionArrivalAt,
    proxyMediaActivity: () => ({
      images: proxyInFlightImages,
      videos: proxyInFlightVideos,
    }),
    proxyMediaActivityAtAction: () => ({
      images: proxyImagesAtAction,
      videos: proxyVideosAtAction,
    }),
    releaseImageReads,
    appUrl,
    appRootUrl,
    consoleDataOutputDir,
    reviewCommentCalls,
    requestChangesCalls,
    createIssueCalls,
    commentCalls,
    githubWriteOrder,
    setGithubWriteError: (error: Error | undefined): void => {
      githubWriteControl.error = error;
    },
    addServerComment: (body: string): void => {
      if (commentSync === undefined) {
        throw new Error('Comment sync is not configured');
      }
      commentSync.comments.push({
        id: commentSync.comments.length + 1,
        author: 'developer',
        body,
        createdAt: new Date(),
      });
      const nextUpdatedAt = new Date();
      if (
        commentSync.latestUpdatedAt !== null &&
        nextUpdatedAt <= commentSync.latestUpdatedAt
      ) {
        nextUpdatedAt.setTime(commentSync.latestUpdatedAt.getTime() + 1);
      }
      commentSync.latestUpdatedAt = nextUpdatedAt;
      for (const tab of Object.keys(CONSOLE_E2E_TAB_ITEMS)) {
        const listPath = path.join(
          consoleDataOutputDir,
          CONSOLE_E2E_PJCODE,
          tab,
          'list.json',
        );
        if (!fs.existsSync(listPath)) continue;
        const snapshot = JSON.parse(
          fs.readFileSync(listPath, 'utf8'),
        ) as ConsoleFixtureSnapshot;
        let changed = false;
        for (const item of snapshot.items) {
          if (item.url !== commentSync.itemUrl) continue;
          item.updatedAt = nextUpdatedAt.toISOString();
          changed = true;
        }
        if (changed) {
          fs.writeFileSync(listPath, JSON.stringify(snapshot));
        }
      }
    },
    reorderStoryCalls,
    get reorderStoryWritesStarted(): number {
      return reorderStoryWritesStarted;
    },
    get reorderStoryWritesCompleted(): number {
      return reorderStoryWritesCompleted;
    },
    waitForReorderStoryWriteStart,
    waitForReorderStoryWritesCompleted,
    waitForReorderStoryOrder,
    releaseHeldReorderStoryWrites,
    addStoryCalls,
    deleteStoryCalls,
    renameStoryCalls,
    setStoryCalls,
    setAgentCalls,
    uploadAttachmentCalls,
    uploadAttachmentRequestCalls,
    attachmentRetryWriteBodies,
    runAttachmentRetryPass: async (offsetMs = 3_600_000): Promise<void> => {
      outboxOffsetMs += offsetMs;
      await attachmentOutbox.processDue({
        uploadAttachment,
        executeWrite: async (_path, body) => {
          attachmentRetryWriteBodies.push(body);
          throw new Error(
            'no deferred write is due while the upload keeps failing',
          );
        },
      });
    },
    closeIssueCalls,
    storyColorCalls,
    deleteAllCommentsCalls,
    renameIssueCalls,
    updateIssueBodyCalls,
    updateIssueCommentBodyCalls,
    droppedRequests,
    cutNetwork: (): void => {
      networkCut = true;
    },
    restoreNetwork: (): void => {
      networkCut = false;
    },
    setHoldAllResponses: (hold: boolean): void => {
      holdAllResponses = hold;
      if (!hold) {
        (
          proxyServer as
            | (ReturnType<typeof createServer> & {
                releaseHeldAllResponses?: () => void;
              })
            | null
        )?.releaseHeldAllResponses?.();
      }
    },
    liftSlowLink: (): void => {
      imageResponseDelayMs.value = 0;
      mediaTcpProxyBytesPerSecond = undefined;
    },
    setMediaResponseDelayMs: (delayMs: number): void => {
      mediaResponseDelayMs = delayMs;
    },
    setOpenedItemBodyDelayMs: (delayMs: number): void => {
      openedItemBodyDelayMs.value = delayMs;
    },
    restart: async ({ downMs }): Promise<number> => {
      const currentAddress = server.address();
      if (currentAddress === null || typeof currentAddress === 'string') {
        throw new Error('console E2E server is not listening on a TCP port');
      }
      await stopWebServer(server);
      await new Promise<void>((resolve) => setTimeout(resolve, downMs));
      return await new Promise<number>((resolve, reject) => {
        server.once('error', reject);
        server.listen(currentAddress.port, '127.0.0.1', () => {
          server.removeListener('error', reject);
          resolve(Date.now());
        });
      });
    },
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
    loadStats: (): ConsoleE2eLoadStats => ({
      ...load.snapshot(),
      consoleProxyConnectionsAtLastCommentPost:
        proxyConnectionsAtLastCommentPost,
      consoleProxyMediaRequestsAtLastCommentPost:
        proxyMediaRequestsAtLastCommentPost,
    }),
    blockSyncWrites: (gate: ConsoleE2eSyncWriteGate): void => {
      restoreBlockedSyncWrites?.();
      restoreBlockedSyncWrites = installGatedSyncWrites(gate);
    },
    releaseHeldCommentPosts: (): void => {
      (
        proxyServer as
          | (ReturnType<typeof createServer> & {
              releaseHeldCommentPosts?: () => void;
            })
          | null
      )?.releaseHeldCommentPosts?.();
    },
    stop: async (): Promise<void> => {
      console.info = originalConsoleInfo;
      restoreBlockedSyncWrites?.();
      if (proxyServer !== null) {
        for (const socket of proxySockets) socket.destroy();
        proxyServer.closeAllConnections();
        await new Promise<void>((resolve) =>
          proxyServer?.close(() => resolve()),
        );
      }
      await stopWebServer(server);
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    },
  };
};
